# 搜索优先与精准读取设计

日期：2026-11-30

> **状态：已归档。** 终局设计见 [Agent 上下文与工具总体设计](../2026-11-30-agent-context-and-tooling-master-design.md)。这是对 `read_file` / `keyword_search` / 定位工具 / 读取护栏的增量设计历史稿，不替换 token 上下文引擎。现行行为以 [架构与运行机制](../../../architecture.md#上下文怎么装) 和代码为准。
>
> **终局修正：** `Read` 硬上限改为 **25,000 token**（参照 Claude Code），本文的 5,000 和 20,000 range budget 是旧 draft，不再作为最终值；新设计会重设 range 预算。
>
> **终局设计研究中：** 新的总体设计见 [Agent 上下文与工具总体设计](../2026-11-30-agent-context-and-tooling-master-design.md)；本文只保留为研究素材，不作为最终规范。

## 目录

- **Part A：工作流与提示**
- **Part B：搜索与定位工具**
- **Part C：读取上限与护栏**
- **Part D：测试、迁移与实施**

## 0. 文档关系

- 依赖 [Token 上下文引擎设计](2026-11-30-token-context-engine-design.md) Part B 的读取护栏、`toolResultKeepTokens` 和 `estimateTextTokens`。
- 本文件是搜索优先工作流、`keyword_search` 升级、`find_files`、`read_file` token 上限和护栏调整的规范性实现规格。
- 本文件**不**调整 token 预算、校准系数、默认轮上限；这些属于独立改动。`maxToolOutputChars` / `MAX_WRITE_CHARS` 保持不变。
- 工具清单和权限说明同步到 [工具与权限](../../../tools-and-permissions.md)；上下文说明同步到 [架构与运行机制](../../../architecture.md#上下文怎么装)。
- 本文件可提交到 GitHub；`docs/context-and-tool-limits.md` 继续留在本地，不随本文件提交。

## 1. 问题

### 1.1 默认工作流是「整读或 explore」，缺了「先搜后读」

当前系统提示对父代理写的是：

- 用户点名文件 → `read_file` 作为第一个动作；
- 父代理自己只读「很短」的文件；
- 长文件、多文件调查 → 派 explore；
- 结果被省略后，不要再对同一路径 `read_file` **或 `keyword_search`**，派 explore。

这导致模型只有两条路：**整文件读**，或 **explore**。中间那条最省上下文的路径——`keyword_search` 找到 `path:line`，再 `read_file offset/limit` 精准读小区间——没有成为默认动作。

`SEARCH_RULES` 目前只讲「一次搜索带多个词、传最窄路径、同一个路径不要为另一个词再搜」，没有讲「先定位、再读区间、不要为找一个符号整读」。

### 1.2 `keyword_search` 能力不足

现有实现（`packages/core/src/tools/search.ts`）：

- 纯字面量 `line.includes(term)`：没有 regex、没有大小写开关；
- 只能搜内容，不能按文件名/扩展名过滤（没有 include/exclude glob）；
- 命中上限固定为 `maxSearchResults`（默认 50），没有 offset/分页；
- 只跳过 `node_modules` / `.git` / `.agent`，不跳过 `dist` / `build` / `target` / `coverage` 等生成目录；
- JS 递归遍历并整读每个文件，大仓库慢；没有 ripgrep 加速；
- 没有上下行上下文（context lines）；
- 没有独立的文件定位工具：`list_dir` 只列一层，没有 glob/find。

结果是：搜索经常「搜不准、搜不全、搜得慢」，模型自然退回整文件读或派 explore。

### 1.3 第一次读取没有 token 上限

`maxReadChars = 50,000` 是字符：英文/代码约 12,500 token，中文约 50,000 token。第一次整文件读取永远放行，读取护栏只是把它标成 `summarized`，不会阻止这次结果进入上下文。单个文件就可能吃掉 32k 软目标的 40%–150%。

## 2. 目标

1. **默认工作流改为「定位 → 区间读 → 编辑」**：短文件才整读；长文件/未知符号先搜后读；多文件/大范围调查才派 explore。
2. **`keyword_search` 能精准定位**：include/exclude glob、大小写、regex、context lines、`max_results`/`offset`、确定性排序、默认忽略生成目录、可选 ripgrep 加速。
3. **新增 `find_files`**：按文件名/glob 定位文件，补上 `list_dir` 只列一层的缺口。
4. **`read_file` 单次结果按 token 封顶**：`READ_RESULT_TOKEN_CAP = 5,000`，在行边界截断并写明如何继续；`maxReadChars` 继续作为字符/IO 保护。
5. **读取护栏与搜索对齐**：区间读取增加 token 预算；拒绝/提示文案明确指向 `keyword_search` / `find_files`；台账记录 `rangeTokens`。
6. **可测试、可回退**：所有新参数可选；没有 ripgrep 时回退 JS；现有工具调用和结果格式保持兼容。
7. **不引入新引擎**：继续使用 token 上下文引擎和现有读取护栏，只改工具载荷与提示。

## 3. 非目标

- 不做语义搜索 / 向量索引 / RAG；只做字面量、regex、glob、文件名定位。
- 不把文件读取改成 shell-only；shell 继续用于构建、测试、git 和其它命令。
- 不把 ripgrep 作为必需依赖；有 `rg` 就用，没有就回退 JS。
- 不改变 token 预算、`contextTargetTokens`、`turnTokenLimit`、校准系数；这些是独立改动。
- 不改变 `maxToolOutputChars` / `MAX_WRITE_CHARS`；`maxReadChars` 保留为字符/IO 保护。
- 不改变「第一次整文件读取永远放行」的护栏规则；第一次读取的大小由 `read_file` 的 token 上限控制。
- 不改变子代理的轮数、类型或 explore 策略；只调整提示里的搜索/定位用法。
- 不新增搜索结果 UI；结果仍是工具文本。
- 不保证模型一定按提示执行；通过提示、工具设计和测试降低整读概率。

## 4. 设计原则

| 原则 | 决定 |
| --- | --- |
| 定位先于读取 | 长文件/未知符号先 `keyword_search`，用 `path:line` 选区间 |
| 区间先于全文 | 只读命中附近的小范围；全文只用于短文件或整文件交付 |
| 搜索是位置不是内容 | 命中结果给行号，不替代读取 |
| 工具按用途分工 | `find_files` 定位文件名，`keyword_search` 定位内容，`read_file` 读内容 |
| explore 只用于大范围 | 单文件已知符号不派 explore；多文件/未知位置/大量上下文才派 |
| 可选加速 | `rg` 存在时使用；缺失时 JS 回退，行为一致 |
| 确定性 | 结果按路径、行号排序，分页稳定 |
| 路径安全 | 复用 `locateToolPath` / realpath 边界，不越出工作区或技能目录 |
| 无 shell 注入 | `rg` 用 `execFile` 参数数组，不拼 shell 字符串 |
| 兼容 | 新参数全部可选；默认输出仍是 `path:line:text` |

## Part A：工作流与提示

### 5. 目标工作流

```text
用户请求
├─ 已知短文件（几百行以内）
│  └─ read_file 全文
├─ 已知长文件 + 已知符号/段落
│  └─ keyword_search(path=file, queries=[...])
│     → read_file(offset/limit 命中附近)
│     → str_replace
├─ 未知文件 / 多文件
│  ├─ find_files / list_dir 缩小文件范围
│  └─ keyword_search(path=目录) → 命中文件 → 区间读
├─ 大范围调查 / 装不下
│  └─ explore → 回执带 file:line → 父代理精准编辑
└─ 整文件交付 / 短文件
   └─ read_file 全文
```

### 6. 系统提示修改

`agentRuntime.ts` 的 `buildDefaultSystemPrompt`（Windows 和 POSIX 两段）做同样的修改。

#### 6.1 替换「点名文件 → 先整读」

删除：

```text
- When the user names a file and you know its path, make read_file on that path your first action. Do not list_dir to look for it.
```

替换为：

```text
- When the user names a file and you know its path, do not list_dir to look for it.
- If the file is short (a few hundred lines or a few KB), read it whole.
- If the file is long, or you need one symbol or section, call keyword_search on that file first.
  Use the returned path:line as offset/limit, and read only a small range.
  Do not full-read a long file just to find one thing.
```

#### 6.2 新增「Locate, read, edit」

在 File edits 段加入：

```text
- Locate before you read: for an unfamiliar or long file, use find_files/list_dir for the file name,
  then keyword_search for the symbol, then read_file with offset/limit around the hit.
- A search hit is a location, not content. Read a small range around it.
- Full reads are for short files, or when the whole file is the deliverable.
- explore is for multi-file surveys, unknown locations, or when the needed context cannot fit
  in a few ranges. A single known file's specific symbol is not an explore task.
```

#### 6.3 `SEARCH_RULES` 替换

```text
Search:
- Locate before reading: keyword_search returns path:line:text. Use those line numbers to read a
  small range with offset/limit; do not full-read a file to find one symbol.
- Put every term you already know for one path in queries. If a term was wrong, search again with
  a corrected term; do not give up and full-read the file.
- Pass the narrowest file or directory. Use include/exclude for file types, ignore_case for
  case-insensitive text, context_lines for surrounding code, and max_results/offset to page.
  include/exclude are relative to the search path; returned paths are workspace/skill-relative
  and can be passed directly to read_file.
- If a search is truncated, narrow path/include or page with offset.
- find_files locates file names; keyword_search locates content. Use list_dir only for one level.
```

#### 6.4 `SUBAGENT_RULES` 放宽

把 `agentRuntime.ts:186` 的：

```text
- When an elided tool result leaves a short extract, treat that extract as what you know.
  If you need more, assign explore; do not read_file or keyword_search the same path again yourself.
```

改为：

```text
- When an elided tool result leaves a short extract, treat that extract as what you know.
  For a broad survey, assign explore. For one known path and a new term or range, a narrow
  keyword_search + range read is allowed; do not full-read the path again.
```

同一段 `SUBAGENT_RULES` 里「Investigating a repository ... must go to explore. You do not read
those files yourself.」保留，但补一句：

```text
A single known file's specific symbol is not a repository investigation:
keyword_search that file, then read a small range.
```

#### 6.5 短读规则

保留并明确：

```text
- You may call read_file yourself for a short whole file (a few hundred lines or a few KB),
  or for a small range after keyword_search. A whole read returns at most about 50,000
  characters and about 5,000 tokens; the rest is dropped with a note. Do not load install or
  deploy scripts, or survey several source files, into this conversation: assign explore and
  work from its receipt.
```

### 7. 工具描述修改

#### 7.1 `read_file`

- 说明「整读返回 `min(maxReadChars, READ_RESULT_TOKEN_CAP)`」；
- 说明长文件先用 `keyword_search`，再用 `offset`/`limit`；
- 保留「不要在 shell 里用 Get-Content / sed / head 读」；
- 说明截断提示用绝对行号，继续方式为 `offset=Y+1`（整读）或收窄区间（区间读）。

#### 7.2 `keyword_search`

- 参数逐项说明（见 Part B）；
- 输出格式 `path:line:text`；
- 说明 `path` 是搜索根；`include`/`exclude` 相对搜索根；返回路径相对工作区/技能根，可直接给 `read_file`（技能结果需带 `skill`）；
- 说明 `include`/`exclude`、`ignore_case`、`regex`、`context_lines`、`max_results`/`offset`；
- 说明默认忽略 `node_modules` / `.git` / `.agent` / `dist` / `build` / `target` / `coverage` / `.next`；
- 说明结果按路径、行号排序，可分页。

#### 7.3 `find_files`

- 按 glob 找文件名，返回相对工作区/技能根的路径；
- 说明无斜杠 pattern 按 basename 递归匹配（`*.ts` 匹配任意层级），含斜杠 pattern 按相对路径匹配（`src/*.ts` 只匹配直接子文件）；
- `path` 默认工作区根；`skill` 限定技能；`path` 是文件时只检查该文件；
- `max_results` / `offset`；默认忽略同一组目录。

### 8. 子代理提示

- explore：先 `find_files` / `list_dir` 缩小文件，再 `keyword_search` 一次带全 terms，再区间读；回执必须给 `path:line`，不贴全文。
- worker：只读任务点名的路径；先搜后读；除非文件很短，不整读。

### 9. 提示测试

- 断言系统提示包含「Locate before you read」「find_files」「do not full-read a long file」等关键句；
- 断言不再包含「make read_file on that path your first action」；
- 断言 explore/worker 提示包含 `find_files` / `keyword_search` / `path:line`。

## Part B：搜索与定位工具

### 10. `keyword_search`

#### 10.0 路径语义

- `path` 是搜索根：目录 → 搜索该目录；文件 → 搜索根是其父目录，但只搜索这个文件。
- 输出路径统一相对 `displayRoot`（工作区根或技能根），可直接交给 `read_file`；技能结果仍需带 `skill`。
- `include` / `exclude` 匹配的是相对**搜索根**的路径，不是相对 `displayRoot`。
- `rg` 的 `cwd` 设为搜索根；搜索目标目录用 `.`，文件用文件名；解析出的相对路径先去掉 `./` 前缀，再拼上搜索根相对 `displayRoot` 的前缀。
- JS 回退走同一规则。

#### 10.1 参数

```ts
export interface KeywordSearchArgs {
  path?: string;
  skill?: string;
  query?: string;
  queries?: string[];
  include?: string | string[];
  exclude?: string | string[];
  ignore_case?: boolean;   // default false
  regex?: boolean;         // default false (literal)
  context_lines?: number;  // default 0, max 5
  max_results?: number;    // default ctx.maxSearchResults (50), max 200
  offset?: number;         // default 0
}
```

- `query` / `queries` 至少一个；多个 term 一次搜索。
- `include` / `exclude` 是相对搜索根的路径 glob（`*.ts`、`src/**/*.ts`、`dist/**`），匹配规则统一见 11.2。`include` 为空表示所有文件；`exclude` 叠加在默认忽略列表上。
- 例：`path=src/app.ts` 时搜索根是 `src`，`include="*.ts"` 匹配 `app.ts`；`include="src/**"` 不匹配（相对搜索根的路径是 `app.ts`）。要按工作区路径过滤，先设 `path=src`，再写相对 `src` 的 pattern。
- `include` / `exclude` 的值不带 `!`；工具在 rg 参数里统一加 `!`。
- `regex=true` 时每个 term 作为正则；`ignore_case` 加 `i`。正则长度上限 `SEARCH_REGEX_MAX_LENGTH = 200`；编译失败返回 `is_error: true`，内容列出坏 term。
- `context_lines` 0–5；超出钳到 5。
- `max_results` 钳到 1–200；默认取 `ctx.maxSearchResults`。
- `offset` 跳过前 N 条命中；与 `max_results` 一起分页。

#### 10.2 匹配与输出

- 默认字面量，大小写敏感；`ignore_case` 用大小写不敏感匹配。
- 同一文件同一行只算一条命中，即使多个 term 都匹配。
- `matched-term` 取 `queries` 数组中第一个匹配该行的 term，不是 `rg` 输出顺序。
- `rg` 多 `-e` 可能对同一行输出多条；解析后按 `path:line` 去重，再用 `queries` 顺序确定 `matched-term`，最后排序/分页。JS 回退逐行天然只有一条，两种模式结果一致。
- 输出格式保持与现有一致：
  - 单 term：`<relative-path>:<line>:<text>`
  - 多 term：`<relative-path>:<line>:<matched-term>:<text>`
- `context_lines > 0` 时：
  - 每个命中展开为 `[line-N, line+N]`，钳到文件边界；
  - 同一文件内重叠或相接的上下文区间合并成一个 block，block 之间用 `--` 分隔；上下文行格式同样是 `path:line:text`；
  - `shown_hits` 只统计「命中行及其完整上下文 block 都已显示」的命中；
  - 如果第一个 block 本身就超过 `maxToolOutputChars`，降级为只显示该 block 的第一个命中行、不带上下文，并注明 `context omitted`；如果这一行本身也超过上限，按字符截断该行并注明 `line truncated`，保证分页能前进；
  - 已计入 `shown_hits` 的命中不会在下一页重复；未选中的命中可能作为上下文行提前出现，下一页仍会作为命中返回；上下文行也允许重叠。
- 结果按路径、行号排序，保证 `offset` 分页稳定。
- 分页单位是「命中」，不是字符：
  - 先按 `offset..offset+max_results` 选出候选命中，再按上面的 block 规则渲染；
  - 按 block 依次渲染；只输出能完整放入 `maxToolOutputChars` 的 block，放不下的 block 不输出（第一个 block 用上面的降级规则）；
  - `shown_hits` 是已输出 block 内的命中数；
  - `next_offset = offset + shown_hits`；
  - 末尾注明 `Showing hits ${offset + 1}-${next_offset}; pass offset=${next_offset} to continue.`；
  - 还有更多命中时说明 `more matches exist`。
- `max_results` 的有效值：
  - `min(requested ?? ctx.maxSearchResults, ctx.maxSearchResults, SEARCH_MAX_RESULTS_CAP)`；
  - 用户的 `maxSearchResults` 是硬上限，模型只能调小或用 `offset` 分页；想要更多由用户在配置里调大。
- JS 回退收集命中时最多保留 `SEARCH_COLLECT_CAP` 条；超过时停止收集并注明
  `hit collection stopped at N; narrow the query`。排序和分页基于已收集的命中。
- 命中为 0：`No matches`。
- 没有给 `path`：扫描整个工作区/技能，并附一句「Pass path next time」。

#### 10.3 默认忽略

```ts
export const SEARCH_SKIP_DIRS = [
  "node_modules", ".git", ".agent",
  "dist", "build", "out", "target", "coverage", ".next",
  "vendor", "__pycache__", ".venv", "venv",
];
```

- 默认忽略对**搜索根之下**的目录段生效；如果 `path` 本身就在某个忽略目录里（例如显式 `path=dist`），仍然搜索它（用户显式指定）。
- `include` 不能把忽略目录重新包含；`exclude` 可以追加。
- `rg` 模式的参数顺序是 include globs → 默认排除 globs → 用户 `exclude` globs，排除项在后、覆盖 include；解析结果后再按相对搜索根的路径段过滤一次，任一段在 `SEARCH_SKIP_DIRS` 中就丢弃。
- JS 回退在遍历时直接跳过这些目录；`include` 不能重新包含。
- JS 回退额外跳过二进制文件（首 8KB 含 NUL）和 >1MB 文件。
- `rg` 模式默认尊重 `.gitignore`；JS 回退只使用上面的固定忽略列表。

#### 10.4 `rg` 加速

- 启动时检测一次 `rg --version`，缓存结果；不新增依赖。
- 有 `rg` 时：
  - `--line-number --no-heading --color never --max-filesize 1M`
  - `include` → `--glob <pattern>`；默认忽略目录 → `--glob !<dir>/**`；用户 `exclude` → `--glob !<pattern>`；按这个顺序追加，排除项在后、覆盖 include
  - `ignore_case` → `--ignore-case`
  - 字面量 → `--fixed-strings`；regex → 不加
  - 每个 term 一个 `-e <term>`
  - `context_lines` → `--context N`
  - 用 `execFile("rg", args, { cwd })`，不拼 shell：
    - `cwd` 设为搜索根（`path` 是目录时就是该目录；是文件时用其父目录）；
    - 传给 rg 的搜索目标用 `.` 或文件名，保证输出路径相对搜索根；
    - 输出路径先去掉 `./` 前缀，再与搜索根相对 `displayRoot` 的路径拼接，统一 `/`。
- 解析 `rg` 输出：`path:line:text`（命中）和 `path-line-text`（上下文）；多 `-e` 的重复行按 `path:line` 去重；过滤工作区/技能边界；按 10.3 的路径段过滤默认忽略目录；排序、分页。
- `rg` 默认不跟随符号链接；JS 回退也只接受 realpath 后仍在边界内的路径。两种模式在符号链接上的差异记录在开放问题。
- `rg` 退出码 1（无命中）返回 `No matches`；退出码 2 或启动失败回退 JS，不把 rg 错误直接抛给模型。
- `rg` 输出同样受 `max_results` 和 `maxToolOutputChars` 限制。

#### 10.5 JS 回退

- 现有递归遍历保留；增加：
  - 排序文件系统条目，保证顺序；
  - 跳过 `SEARCH_SKIP_DIRS`；
  - 二进制 sniff（首 8KB 含 NUL 跳过）；
  - 单文件 >1MB 跳过；
  - include/exclude glob 过滤；
  - context lines；
  - 收集命中后排序，再按 `offset` / `max_results` 切片；
  - 收集命中上限 `SEARCH_COLLECT_CAP = 5_000`，超过时停止并在末尾说明；
  - 扫描文件数上限 `SEARCH_MAX_FILES = 50_000`，超过时停止并在末尾说明。
- 路径安全：继续用 `locateToolPath`、`realpath`、`isPathInside`。
- 技能：`path` 相对技能，`skill` 名称；`include`/`exclude` 相对搜索根（默认技能根）。
- `path` 指向文件时，JS 只读该文件；指向目录时递归。

#### 10.6 错误

- 缺少 query/queries：`Missing query. Pass query or queries.`
- 非法 regex：`Invalid regex: <term>: <message>`
- 路径越界 / 技能越界：现有文案。
- 搜索被取消：`Search cancelled`。

### 11. `find_files`

#### 11.1 参数与输出

```ts
export interface FindFilesArgs {
  path?: string;          // default "."
  skill?: string;
  pattern: string;        // required glob
  max_results?: number;   // default 100, max 500
  offset?: number;        // default 0
  include_dirs?: boolean; // default false
}
```

- `path` 是搜索根（默认 `.`）；目录 → 递归查找；文件 → 搜索根为其父目录，只检查这个文件。
- 返回相对 `displayRoot` 的路径，每行一个，按路径排序；`include_dirs=true` 时目录以 `/` 结尾。
- 0 个结果：`No files`。
- 超过 `max_results`：提示 `Showing files X-Y; pass offset=Y to continue.`
- 默认忽略目录与 `SEARCH_SKIP_DIRS` 相同。

#### 11.2 Glob 语法

- `pattern` 匹配相对搜索根的路径（`path` 是文件时相对其父目录），统一 `/`，大小写敏感。
- 不含 `/` 的 pattern 按 basename 匹配任意层级：`*.ts` 匹配 `a.ts`、`src/a.ts`、`src/lib/a.ts`。这与 `rg -g '*.ts'` 的默认语义一致。
- 含 `/` 的 pattern 按相对路径匹配：`*` 不跨 `/`，`**` 跨任意层，`?` 单个字符；`src/*.ts` 只匹配 `src` 的直接子文件，`src/**/*.ts` 匹配任意深度。
- 例：`path=src` + `pattern="*.ts"` 匹配 `src` 下任意层级；`path=.` + `pattern="src/*.ts"` 只匹配 `src` 的直接子文件。
- 简单 brace 展开 `{a,b}` 支持（`*.{ts,tsx}`、`src/**/*.{ts,tsx}`）；展开后再匹配；不支持 character class `[]`（v1 简化）。
- 需要更复杂的选择时传多个 pattern（v1 的 `pattern` 是单数，见开放问题）。
- `include_dirs=true` 时目录按同一套 pattern 语义匹配。

#### 11.3 实现

- 有 `rg`：`rg --files -g <pattern>`；无斜杠 pattern 在 rg 里天然按 basename 任意层级匹配，与 11.2 一致；含斜杠 pattern 按相对 cwd 匹配。尊重 `.gitignore`。
- `rg` 的 `cwd` 设为搜索根；输出路径去掉 `./` 前缀，再拼搜索根相对 `displayRoot` 的前缀。
- 默认忽略目录用 `--glob !<dir>/**`；解析后再按相对搜索根的路径段过滤一次（同 10.3/10.4）。`path` 本身在忽略目录内时仍然搜索。
- 无 `rg`：JS 递归遍历 + 同一套 glob 匹配；跳过忽略目录；限制扫描文件数。
- 路径安全同 `keyword_search`。

#### 11.4 工具集成

- 加入 `createBuiltinTools()`；父代理通过 ToolHost 自动获得，不需要单独白名单。
- 加入 `SUBAGENT_TOOL_CEILING`，explore/worker 可用；不删除其它工具。
- `read_file` 的 `offset`/`limit` 已在 ceiling 内，explore/worker 本来就能区间读，不需要新增工具。
- 提示测试断言：父系统提示出现 `find_files`；explore/worker 提示出现 `find_files` / `keyword_search` / `offset` / `limit`；ceiling 列表包含 `find_files`。
- `isParallelReadCall` 视为只读，可并发。
- `isBulkResult` 加入 `find_files`，过期后可摘要。
- 更新 `docs/tools-and-permissions.md` 的工具清单。

## Part C：读取上限与护栏

### 12. `read_file` token 上限

#### 12.1 常量与算法

```ts
export const READ_RESULT_TOKEN_CAP = 5_000;
const READ_CAP_NOTE_RESERVE = 120; // tokens reserved for the truncation note
```

- 先执行现有 `maxReadChars` 截断，再执行 token 上限。
- 工具已知：文件总行数 `M`、本次请求起始行 `A`（`offset`，默认 1）、请求结束行 `B`（有 `limit` 时 `min(M, A-1+limit)`，否则 `M`）。
- `estimateTextTokens(content) <= READ_RESULT_TOKEN_CAP`：原样返回，不追加提示。
- 否则按行累加，保留「加上下一行不超过 cap − note reserve」的行，得到最后返回行 `Y`；如果第一行本身就超限，按字符切到上限内。
- 截断说明由 `startLine` / `requestedEndLine` / `totalLines` / 最终 `Y` 生成（见 12.2）；说明本身计入最终内容；最终估算允许略高于 cap（note reserve 已预留）。
- 整文件读取和区间读取都适用。
- `maxReadChars` 仍是字符/IO 上限；两者取更小者。
- 实现签名：`capReadResult(content, { startLine, totalLines, requestedEndLine })` 返回 `{ content, returnedEndLine, truncated }`。

#### 12.2 截断提示的行号口径

- 整读被截断：
  `...[cut at about 5,000 tokens: returned absolute lines 1..Y of M lines; continue with offset=Y+1. Use keyword_search to narrow, or assign explore.]`
- 区间读被截断：
  `...[cut at about 5,000 tokens: returned absolute lines A..Y of requested range A..B (file has M lines); continue with offset=Y+1, or narrow the range. Use keyword_search to narrow, or assign explore.]`
- 「整读」指未传 `offset` 和 `limit`（A=1, B=M）；传了任一参数就按区间读文案（即使 A=1）。
- `Y` 是最终实际返回的最后一行；`offset` 始终是绝对行号，与 `read_file` 的 `offset` 参数一致，不是相对本次调用的偏移。
- 如果 `maxReadChars` 先截断，仍用同一口径；最终提示以 token 截断后的 `Y` 为准。
- 如果第一行本身超限、被按字符截断：提示 `line X is longer than the read token cap; offset/limit cannot return the rest of this line. Use keyword_search or split the file.`；下一次 `offset` 至少 `X+1`。
- 短文件/未截断不追加提示。

#### 12.3 与读取护栏

- `afterResult` 的 `estimatedTokens` 使用截断后的内容；截断后通常 ≤ `toolResultKeepTokens`，台账为 `full`（返回的部分在上下文里）。
- 截断提示负责告诉模型「文件还有更多、用搜索/区间/explore」。
- 不因为截断自动拒绝后续读取；`fullReads` / `rangeReads` / thrash 规则照旧。
- 如果需要把「截断」与「完整」分开，后续可在 `ToolResult` 增加 `truncated` 标记；v1 用提示文本。

### 13. 读取护栏调整

#### 13.1 台账增加 `rangeTokens`

```ts
export interface PathReadStats {
  fullReads: number;
  rangeReads: number;
  rangeChars: number;
  rangeTokens: number;   // new
  firstReadStep: number | null;
}

onRangeRead(key, callId, chars, tokens, step): void;
```

- `rangeTokens` 使用 `estimateTextTokens(result.content)` 累加。
- `onDropped` / `onModified` 清零。
- `read_guard` trace 增加 `range_tokens`。

#### 13.2 新区间预算

```ts
export const MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN = 20_000;
```

- `beforeRead` 拒绝区间读取的条件增加：
  - `rangeReads >= MAX_RANGE_READS_PER_PATH_PER_TURN`，或
  - `rangeChars >= MAX_RANGE_READ_CHARS_PER_PATH_PER_TURN`，或
  - `rangeTokens >= MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN`。
- 三个条件是 OR；任一超限即拒绝。
- 预算检查是「事后记账、下次拦截」：`beforeRead` 只看已累计的 `rangeTokens`；本次读取大小由 `READ_RESULT_TOKEN_CAP` 限制，所以单次最多把累计推过 20k 约 5k，不会预先 stat/估算当前读取。
- 因此下一次被拒可能来自次数已到 4，也可能来自之前累计已 ≥20k；两种情况都是**下一次**读取被拒，触发跨线的那一次允许完成。
- 测试断言：达到 4 次或累计 ≥20k 后的下一次区间读被拒，而不是触发跨线的那一次被拒。

#### 13.3 文案

整文件拒绝（`summarized` / `offloaded` / `full_read_limit`）：

```text
这个路径的正文已不在上下文里。再读一次也不会留住。
先用 keyword_search 或 find_files 找到行号，再只读小区间并把结论写进笔记；
或者派 explore/worker。
```

区间预算拒绝：

```text
这个路径的区间读取次数/字符数/token 数已到本轮上限。
先用 keyword_search 缩小范围，或把已读内容写成笔记后再继续；
也可以派 explore/worker。
```

大文件第一次整读的末尾提示：

```text
这次全文只在本次响应里可见（且已按 token 上限截断）。
后续先用 keyword_search 定位，再读小区间；需要整文件结构时派 explore。
```

#### 13.4 护栏与搜索的边界

- 护栏只管 `read_file`；`keyword_search` / `find_files` 不改变 ledger 状态。
- `read_skill` 仍不纳入护栏。
- 子代理、解释侧栏不接 `RetentionSink`；它们有自己的短循环。

## Part D：测试、迁移与实施

### 14. 性能与安全

- `rg` 只从 PATH 检测，不安装、不联网；缺失时 JS 回退。
- `rg` 用 `execFile` 参数数组；term 不经过 shell；路径来自 `locateToolPath`。
- 正则长度上限 200；JS 回退的正则只用于已校验的 pattern；超大结果受 `max_results` 和 `maxToolOutputChars` 限制。
- JS 回退限制单文件 1MB、扫描文件数 50,000；超限在结果末尾说明。
- 所有结果必须通过 `isPathInside` 边界检查。

### 15. 常量

| 常量 | 默认 | 含义 |
| --- | --- | --- |
| `READ_RESULT_TOKEN_CAP` | `5_000` | 单次 read_file 结果的 token 上限 |
| `READ_CAP_NOTE_RESERVE` | `120` | 截断说明预留 token |
| `MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN` | `20_000` | 区间读取 token 预算 |
| `SEARCH_CONTEXT_LINES_MAX` | `5` | context lines 上限 |
| `SEARCH_MAX_RESULTS_CAP` | `200` | max_results 上限 |
| `SEARCH_REGEX_MAX_LENGTH` | `200` | regex 长度上限 |
| `SEARCH_MAX_FILE_BYTES` | `1_000_000` | JS 回退单文件读取上限 |
| `SEARCH_MAX_FILES` | `50_000` | JS 回退扫描文件数上限 |
| `SEARCH_COLLECT_CAP` | `5_000` | JS 回退收集命中上限 |
| `FIND_FILES_DEFAULT_MAX` | `100` | find_files 默认结果数 |
| `FIND_FILES_MAX_RESULTS_CAP` | `500` | find_files 结果数上限 |
| `SEARCH_SKIP_DIRS` | 见 10.3 | 默认忽略目录 |

### 16. 改动清单

| 文件 | 改动 |
| --- | --- |
| `packages/core/src/runtime/agentRuntime.ts` | 系统提示：短读、先搜后读、explore 边界、`SEARCH_RULES`、`SUBAGENT_RULES` |
| `packages/core/src/tools/search.ts` | 路径语义、include/exclude、ignore_case、regex、context_lines、max_results/offset、多 term 去重、context block、排序、默认忽略、rg、JS 回退 |
| `packages/core/src/tools/findFiles.ts` | 新增：glob 文件定位、无斜杠 basename 递归、含斜杠路径匹配、path 文件 |
| `packages/core/src/tools/glob.ts` | 新增：`*` / `**` / `?` 匹配、无斜杠按 basename，search/find_files 共用 |
| `packages/core/src/tools/readFile.ts` | `READ_RESULT_TOKEN_CAP`、行边界截断、绝对行号说明、`capReadResult`、工具描述 |
| `packages/core/src/tools/host.ts` | 注册 `find_files` |
| `packages/core/src/tools/policy.ts` | `find_files` 加入只读并行集合 |
| `packages/core/src/tools/agentTool.ts` | `SUBAGENT_TOOL_CEILING`、explore/worker 提示 |
| `packages/core/src/context/assemble.ts` | `isBulkResult` 加入 `find_files` |
| `packages/core/src/context/retentionLedger.ts` | `rangeTokens`、`onRangeRead` 签名 |
| `packages/core/src/runtime/readGuard.ts` | token 预算、`afterResult`、拒绝/提示文案 |
| `packages/core/src/runtime/agentRuntime.ts` | 传递 `rangeTokens`、trace 字段 |
| `docs/tools-and-permissions.md` | `find_files`、`keyword_search` 新参数、`read_file` token 上限 |
| `docs/architecture.md` | 上下文章节：先搜后读、5k token 上限、区间 token 预算 |
| `docs/system-review-questions.md` | 上下文题单增加搜索/定位 |
| `README.md` | 工具/上下文说明（如涉及） |
| tests | 见 17 |

### 17. 测试与验收

#### 17.1 单元测试

| 文件 | 覆盖 |
| --- | --- |
| `packages/core/tests/searchFilters.test.ts` | path 文件/目录、include 相对搜索根、输出相对 displayRoot、include/exclude、brace、ignore_case、regex、context_lines、多 term 同行去重与 matched-term 顺序、context block 合并/分页、max_results/offset、排序、输出截断后的 next offset、配置上限、忽略目录（含 rg include 兜底）、二进制/大文件跳过、非法 regex、路径/技能边界、分页提示、rg 路径归一化 |
| `packages/core/tests/findFiles.test.ts` | `*` / `**` / `?`、无斜杠 pattern 递归、含斜杠 pattern 不跨层、path 文件/目录、max_results/offset、目录/文件、忽略目录、路径/技能边界 |
| `packages/core/tests/readTokenCap.test.ts` | ASCII/CJK 截断、行边界、整读/区间读绝对行号说明、首行超限、`maxReadChars` 组合、小区间、短文件不变 |
| `packages/core/tests/readGuardRangeToken.test.ts` | `rangeTokens` 台账、20k 预算、事后记账（第 5 次或累计后下一次被拒）、拒绝文案、写/丢弃清零 |
| `packages/core/tests/systemPromptSearch.test.ts` | 父提示包含先搜后读、`find_files`、不再包含「read_file first」；explore/worker 提示包含 `find_files` / `keyword_search` / `offset` / `limit`；ceiling 包含 `find_files` |
| `packages/core/tests/docs.test.ts` | `find_files` 出现在工具文档；链接/配置检查 |

#### 17.2 集成测试

| 场景 | 期望 |
| --- | --- |
| fake provider 调 `find_files` → `keyword_search` → `read_file offset/limit` | 工具结果正确；trace 记录工具名与参数 |
| `keyword_search` 多 term 同一行 | 只出现一条；`matched-term` 是 `queries` 中第一个匹配的 term |
| `find_files pattern=*.ts` | 找到嵌套 `.ts`；`src/*.ts` 不含 `src/sub/a.ts` |
| `include=dist/**` + rg | 默认忽略优先，`dist` 不返回（除非 `path` 显式指向 `dist`） |
| 父/子工具清单 | 父有 `find_files`；explore/worker 有 `find_files` / `keyword_search` / `read_file offset/limit` |
| 长文件先整读再整读 | 第二次被护栏拒绝；提示指向 keyword_search/explore |
| 区间读取 4 次 / 20k token | 达到 4 次或累计 ≥20k 后，下一次区间读被拒绝；trace 有 `range_tokens` |
| 搜索结果分页 | 第一页末尾给出 offset；第二页不重复计数已显示的命中；上下文行允许重叠 |
| rg 缺失 | JS 回退结果与 rg 模式一致（至少在同一 fixture 上） |

#### 17.3 验收

- 系统提示不再要求「点名文件就整读」；长文件默认先搜后读。
- `keyword_search` 支持 include/exclude、ignore_case、regex、context_lines、max_results/offset，结果确定性排序。
- `find_files` 可用，默认忽略生成目录。
- `read_file` 单次结果 ≤ 约 5,000 token（短文件除外），截断提示可操作。
- 区间读取有 token 预算；拒绝文案指向搜索/explore。
- `npm test -w @agent/core` 全过；`docs.test` 全过；`npm run build` 全过。

### 18. 实施顺序

1. 系统提示与工具描述（Part A）+ 提示测试。
2. 共享 glob、`keyword_search` 参数/JS 回退 + 测试。
3. `find_files` + 工具注册/并行/摘要/文档。
4. `rg` 加速 + 测试（无 rg 时回退）。
5. `read_file` token 上限 + 测试。
6. 读取护栏 `rangeTokens` / 20k 预算 / 文案 + 测试。
7. 集成测试、文档同步、最终构建。

### 19. 已定的实现调用

- `READ_RESULT_TOKEN_CAP = 5,000`；v1 不做成模型配置项。
- `max_results` 受 `ctx.maxSearchResults` 硬上限；用 `offset` 分页；要更多由用户调大配置。
- `context_lines` 0–5；输出仍是 `path:line:text`，命中之间 `--`。
- `find_files` 与 `list_dir` 共存；`find_files` 负责 glob。
- glob 支持 `*`、`**`、`?`、简单 `{a,b}`；不支持 `[]`。
- 区间预算在次数/字符之外增加 20,000 token。
- `maxReadChars` 保持 50,000；token 上限单独控制。
- 截断读取 v1 台账为 `full` + 提示；不新增 `truncated` 标记。
- 路径语义：`path` 是搜索根；`include` / `exclude` 相对搜索根；输出相对 `displayRoot`。
- 同一 `path:line` 只算一条命中；`matched-term` 按 `queries` 顺序；rg 重复行去重后与 JS 一致。
- `context_lines` 的上下文块按文件合并；分页只统计完整显示的命中；第一个块过大时只显示命中行并标 `context omitted`。
- `read_file` 截断提示用绝对行号（整读 `1..Y`，区间 `A..Y`）；`offset` 始终绝对。
- 读取护栏预算是事后记账、下次拦截；单次由 5k cap 限幅。
- `find_files` 无斜杠 pattern 按 basename 任意层级匹配；含斜杠才按路径匹配。
- rg 模式默认忽略优先于 include，并在解析后做路径段兜底。
- `find_files` 是内置工具，父代理自动获得，同时加入 `SUBAGENT_TOOL_CEILING`。

### 20. 开放问题

1. `READ_RESULT_TOKEN_CAP` 是否后续做成模型配置项。
2. `regex` 的 JS 回退 ReDoS 风险；是否只在 `rg` 模式开放 regex。
3. `rg` 只从 PATH 检测是否足够；是否需要在打包时附带 rg。
4. JS 回退是否解析 `.gitignore`；v1 只用固定忽略列表。
5. 截断读取是否应在台账里区分 `partial`/`summarized`，或增加 `truncated` 标记。
6. 区间 token 预算 20,000 是否合适；是否应改为 `2 × toolResultKeepTokens`。
7. `SEARCH_SKIP_DIRS` 的默认列表是否需要按仓库类型调整。
8. 符号链接：`rg` 不跟随、JS 边界检查的差异是否可接受。
9. 提示改动对模型行为的实际影响；需要真实任务抽样统计整读/搜索比例。
10. `find_files` 是否需要根层-only（`*.ts` 不递归）或 `max_depth`；v1 选择无斜杠递归。
11. `pattern` 是否改为数组，一次传多个 glob；v1 保持单数。
