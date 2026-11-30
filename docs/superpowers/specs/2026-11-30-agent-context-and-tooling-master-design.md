# Agent 上下文与工具总体设计

日期：2026-11-30

> **状态：draft，整体设计，等待审批。** 本文件把工具层、路径/权限、Skill、Shell、读取策略、上下文压缩和分期实施放在同一份设计里；批准后取代 2026-11-30 的三份旧 spec，旧文件归档。未批准前不进入实施。

## 0. 范围与取代关系

### 0.1 本文件取代什么

批准后，以下三份文件全部归档为历史参考，不再作为实现依据：

| 旧文件 | 本文件吸收的内容 |
| --- | --- |
| `archive/2026-11-30-token-context-engine-design.md` | token 估算、校准、`max_tokens`、usage、硬闸门、轮上限、外置、trace |
| `archive/2026-11-30-search-first-precision-reading-design.md` | `keyword_search`、`find_files`、`read_file` token 上限、读取护栏、提示词 |
| `archive/2026-11-30-context-lifecycle-v2-design.md` | 生命周期阈值、microcompact、digest、LLM 摘要、摘要注入、rehydration、分期 |

- 旧文件已移动到 `docs/superpowers/specs/archive/`，并加归档横幅；产品文档以现行实现和本文件为准，见 `docs/architecture.md`、`README.md`、`docs/tools-and-permissions.md`。
- 本文件是唯一规范；旧文件只在追溯设计历史时阅读。
- 外部背景仍参考 `docs/architecture.md`、`docs/data-model.md`、`docs/tools-and-permissions.md`，但它们描述现状，不定义本设计的目标行为。

### 0.2 总体判断

让 agent 好用、token 不爆炸，需要同时做两件事：

1. **少进来**：工具使用从“整文件读”改为“搜索定位、区间读取、精准摘取”；大结果不进入父上下文，必要时派 explore。
2. **会管理**：历史满了不再整轮删，而是分层清理、结构化压缩、摘要注入，并保留最近工作集。

这两件事必须一起设计：只优化读取，旧对话仍会被整轮删；只优化压缩，工具结果仍会把窗口撑爆。

## 1. 问题

### 1.1 读得粗

- 用户点名文件时，父代理倾向 `read_file` 整读；长文件一次 5 万字符，中文约 5 万 token。
- `keyword_search` / `find_files` 能力不足或不是默认动作；模型缺少“定位 → 区间读”的路径。
- 旧工具结果被无条件换成 600 字摘要，上下文宽松时也过度省略，模型只能再读或派 explore。
- 读取护栏与搜索工具没有形成闭环：拒绝整读后，没有足够明确的 `path:line` 和区间读指引。

### 1.2 压得粗

- `contextTargetTokens` 默认 25% 窗口；128k 窗口约 32k 就开始压，远早于 Claude Code 的 85% 警告/95% 强制压缩。
- `compressMessages` 只做预算裁剪：先整对删最旧 tool 往返，再逐条删；只保护第一条 user 消息和最新一批结果；不生成摘要。
- 70% 主动外置会把旧历史搬到文件，抢在摘要之前；25% / 70% / 85% 三套阈值互相打架。
- 结果是旧 user 修正、验收标准、已确认决策、错误修复过程被删；模型重新问、重新读，token 反而更多。

### 1.3 生命周期不统一

token 估算、读取护栏、外置、压缩、轮上限各自有阈值，没有一个统一的状态机。任何一个局部改动都会被另一个机制抢先。

## 2. 目标、原则与非目标

### 目标

1. **token 增长可控**：正常请求在压缩触发线以下；工具结果和旧历史都有明确预算。
2. **长任务连续**：压缩后仍保留用户意图、关键决策、文件/命令/错误、当前工作和下一步。
3. **读取精准**：默认先搜索定位，再按行区间读取；不整读长文档。
4. **压缩语义化**：先清工具结果，再结构化 digest，最后才用模型摘要；不是整轮删。
5. **可观测、可回退**：每次压缩有 trace、来源和 fallback；失败不阻塞主请求。
6. **可分期**：读取、压缩、审计/UI 可以独立交付，每期都有测试和回滚点。

### 原则

- **一条生命周期**：microcompact → digest → 摘要 → 外置/硬闸门，按顺序发生，不互相抢跑。
- **保留意图**：user 消息、assistant 结论、工具调用/结果配对、最新工具批次优先保留。
- **确定性优先**：能用清理/结构化 digest 解决，就不调用模型。
- **搜索优先**：摘要保留 `path:line`，后续用区间读；不把整文件重新塞回上下文。
- **迟到早退**：压缩尽量晚触发；压缩后降到 30% 左右，留出增长空间。
- **失败可见**：摘要失败、压缩抖动、读取抖动都有明确 trace 和用户提示。

### 非目标

- 不引入精确 tokenizer；估算继续按字符类别和校准系数。
- 不做 RAG / 向量索引 / 语义搜索；搜索仍是字面量、regex、glob、文件名。
- 不改变子代理轮数、类型或 explore 策略。
- 不重做 UI；只增加上下文警告、手动压缩和日志可见性。
- 不把会话摘要写进长期 memory；两者生命周期不同。

## 3. 总体架构

```text
ToolHost
  ├─ glob / grep / read / write / edit / list / skill / shell / ...
  ├─ read guard + retention ledger
  └─ tool results
        │
        ▼
ContextLifecycleManager
  ├─ TokenBudget (estimate / limits / calibration)
  ├─ Microcompact (tool results)
  ├─ TurnCompactor (boundary / digest / summary / inject)
  ├─ Rehydration (path:line / small files)
  └─ Fallback (offload / four-layer degradation)
        │
        ▼
assembleContext (pure)
  ├─ system + instructions + memory + skills
  ├─ compacted history
  ├─ current user message
  └─ tools wire
        │
        ▼
provider (max_tokens / usage / warnings)
```

### 3.1 组件职责

| 组件 | 职责 |
| --- | --- |
| `tokenBudget` | 估算、校准、`inputTokenLimit`、生命周期阈值、轮上限 |
| `ContextLifecycleManager` | 按顺序执行 microcompact、turn compaction、rehydration、fallback；异步调用模型摘要 |
| `assembleContext` | 纯函数；接收已压缩历史，组装 system/history/current/tools；不负责删消息 |
| `readGuard` / `retentionLedger` | 记录每个路径的全文/区间/摘要/外置/改写状态；拒绝不当整读 |
| `offload` / `degrade` | 硬闸门兜底：外置、最小请求、无工具、`context_limit_exceeded` |
| `store` / `trace` | `messages.jsonl` 原文、`context.jsonl` 出站、`trace.jsonl` 事件、summary/transcript |

### 3.2 请求生命周期

1. 计算固定部分：system、tools schema、媒体、当前消息。
2. 用 token 估算得到生命周期限制。
3. `ContextLifecycleManager.prepare()`：
   - 正常 → 不压；
   - 超过 microcompact → 清旧工具结果；
   - 超过压缩线 → turn compaction / digest / summary；
   - 注入摘要和最近消息；
   - 失败 → 确定性 fallback。
4. `assembleContext()` 组出出站消息。
5. `prepareOutbound()` 处理图片/视频/工具参数。
6. 第二遍估算；超过 `inputTokenLimit` → 四层降级；仍不行 → `context_limit_exceeded`。
7. 发送；记录 usage、校准、trace。

## 4. Token 预算

### 4.1 估算

沿用现有 `tokenBudget` 口径：

| 内容 | 估算 |
| --- | --- |
| ASCII（U+0000–U+007F） | 4 字符/token |
| CJK（汉字、假名、韩文等） | 1 字符/token |
| 其它非 ASCII | 2 字符/token |
| JSON（tool_calls 参数、工具 schema） | 3 字符/token |
| 每条消息开销 | 4 token |
| 图片 | 2,000 token/张 |
| 视频 | 50,000 token/个 |

- `requestTokenEstimate = rawRequestTokens × calibrationFactor × ESTIMATE_SAFETY_FACTOR(1.1)`。
- `calibrationFactor` 只允许 ≥ 1.0，用 `usage.prompt_tokens` EWMA 校准。
- 只做估算，不引入 tokenizer；估算偏高是保守选择。

### 4.2 限制

```ts
export interface ContextLifecycleLimits {
  contextWindowTokens: number;
  maxOutputTokens: number;
  activeOutputTokens: number;
  windowSafetyTokens: number;
  inputTokenLimit: number;           // 发送硬闸门
  microCompactTriggerTokens: number; // 70% inputLimit
  compactWarnTokens: number;         // 85% inputLimit
  compactTriggerTokens: number;      // 90% inputLimit，可配置 70–95%
  postCompactTargetTokens: number;   // 30% window，压缩后目标
  turnTokenLimit: number;
  normalHistoryLimit: number;
  postCompactHistoryLimit: number;
  toolResultKeepTokens: number;
}
```

```text
maxOutputTokens        = 配置值 ?? min(32,000, max(256, floor(window × 5%)))
activeOutputTokens     = normal ? maxOutputTokens : min(maxOutputTokens, 4,000)
windowSafetyTokens     = max(2,000, floor(window × 5%))
inputTokenLimit        = max(0, window - activeOutput - safety)
microCompactTrigger    = floor(inputTokenLimit × 0.70)
compactWarn            = floor(inputTokenLimit × 0.85)
compactTrigger         = floor(inputTokenLimit × 0.90)
postCompactTarget      = min(contextTargetTokens ?? floor(window × 0.30), inputLimit)
normalHistoryLimit     = max(0, compactTrigger - fixed - current - 100)
postCompactHistoryLimit= max(0, postCompactTarget - fixed - current - 100)
toolResultKeepTokens   = floor(postCompactHistoryLimit × 0.50)
turnTokenLimit         = max(turnTokenLimit配置 ?? 4 × window, compactTrigger)
```

### 4.3 阈值生命周期

| 阶段 | 触发 | 动作 | 目标 |
| --- | --- | --- | --- |
| 正常 | ≤ 70% `inputTokenLimit` | 不压对话；工具结果保留原文 | 保持原文 |
| Microcompact | > 70% | 清旧工具结果，保留最近 5 条 / 最新批次 | 不调模型 |
| 警告 | > 85% | UI 提醒 | 准备压缩 |
| 完整压缩 | > 90% | 结构化摘要 + 最近消息 | 降到 30% 左右 |
| 硬闸门 | > 100% `inputTokenLimit` | 外置 / 最小请求 / 无工具 / 报错 | 不发送 |

- `compactTrigger` 默认 90% 而不是 95%：摘要调用需要输入 + 输出 headroom。
- 压缩后仍 > `compactTrigger` → `compact_thrash` 保护，不立即重复摘要。
- `turnTokenLimit` 75% 提醒、100% 停止保留；只把默认公式改为基于窗口。

### 4.4 配置与迁移

| 字段 | 变化 |
| --- | --- |
| `contextWindowTokens` | 不变 |
| `maxOutputTokens` | 不变 |
| `contextTargetTokens` | 语义改为「压缩后目标」，默认 30% 窗口；旧值保留为压缩后目标 |
| `turnTokenLimit` | 默认 4 × window；低于 `compactTrigger` 时钳高 |
| `TARGET_TOKENS_CAP` | 删除；不再有 250k 绝对上限，由 `contextTargetTokens` 控制 |
| `OFFLOAD_TRIGGER_RATIO` | 不再用于旧对话；70% 改为 microcompact 触发 |
| 新增可选 `compactTriggerTokens` | 覆盖 90% 默认；范围 70–95% |
| 新增 `additionalDirectories` | 显式添加的 workspace root；默认 `[]`；只给文件访问，不自动加载 skills |

- UI 模型页「软目标」改名为「压缩后目标」；增加简短说明「压缩后希望降到多少」。
- 旧配置没有 `contextTargetTokens` 时按 30% 窗口派生；有值时沿用。
- `agentConfigKey` / `readModelEntry` / `cleanModel` / `saveModel` 同步新语义。

## 5. 工具层总体设计

### 5.0 工具集与命名

终局工具集（工作名；实现时一次改名，不做兼容别名）：

| 新工具 | 替代 | 作用 |
| --- | --- | --- |
| `glob` | `find_files` | 文件名/glob 定位 |
| `grep` | `keyword_search` | 内容定位，返回 `path:line` |
| `read` | `read_file` | 文本读取，`offset`/`limit`，25k token 硬上限 |
| `write` | `write_file` | 写文件 |
| `edit` | `str_replace` | 精确替换 |
| `list` | `list_dir` | 只列一层目录 |
| `delete` | `delete_file` | 删除文件（不删目录） |
| `skill` | `read_skill` | 按名字加载 `SKILL.md` / skill root 内文件 |
| `shell` | `bash` + `powershell` | 统一 shell，`kind` 为 powershell 或 bash |
| `subagent` / `task_*` / `ask_user` | 保留 | 编排、任务、提问 |

- 不保留旧名别名；系统提示、工具描述、权限规则、测试一次迁移。
- 工具名只是表层；真正的统一在下面的 PathPolicy 和资源模型。
- **不在本计划替换、继续保留**：`web_search`、`ask_user`、`memory_read`、`run_skill_script`、`subagent`、`task_*`。MCP 工具仍由 MCP host 合并，不在 builtin 列表。
- **已知边界**：本计划的 `grep` / `glob` 只覆盖 workspace/additional roots；skill 支持文件用 `skill(name, path)` 读取。若需要“在 skill 内搜索”，后续给 `grep` / `glob` 增加 `root: "skill:<name>"`，不能偷偷放行 resource root。

### 5.1 PathPolicy 与根目录

所有文件工具共用一套路径模型：

```ts
type RootKind = "workspace" | "additional" | "resource";

interface WorkspaceRoot {
  path: string;
  kind: RootKind;
  read: boolean;
  write: boolean;
}

interface PathPolicy {
  roots: WorkspaceRoot[];
  resolve(input: string, opts: { forWrite: boolean }): ResolvedPath;
}
```

- `workspace`：主工作区，读写。
- `additional`：用户显式添加的目录；每个 root 可配只读/读写。
- `resource`：skills / plugins / app config；只读，只能通过受控工具访问。
- `resolve` 必须：转绝对路径 → `realpath` → 检查落在某个 root → 写时拒绝 symlink 目标 → 打开前重新校验。
- 工作区外只有两种合法方式：`additional` root，或 `resource` root。**没有“某个工具可以绕过 PathPolicy”的例外。**
- `additionalDirectories` 只给文件访问权；是否加载该目录的 skills 是另一个开关，不能混为一谈。
- Windows 上处理 junction/symlink、盘符大小写、UNC；不要用字符串前缀判断。
- `read` / `write` / `edit` / `list` / `glob` / `grep` 全部走 PathPolicy；`skill` 用 resource root。

### 5.2 Skill 资源

- Skill roots：personal / project / plugin / 可选的 added directory；启动时扫描，平时只把名称和描述放进上下文。
- `skill(name, path?)`：
  - `name` 是已注册 skill；
  - `path` 省略时加载 `SKILL.md`；
  - `path` 给相对路径时，只允许落在该 skill 的 resource root；
  - 只读；不能写。
- 不再用 `read_skill` 作为“读工作区外”的授权特例；`skill` 是资源加载器。
- 支持文件可以由 `skill(name, path)` 或 `read` 读取，但只能读 resource root；不自动注入整个 skill 目录。
- `skill` 权限规则按名字；`allowed-tools` 是预授权，不是限制。
- skill 正文加载后留在会话；压缩后按预算重新附加最近的 skill。

### 5.3 Shell

Shell 是独立风险域，不和文件工具共用 PathPolicy 的路径解析：

- `shell(kind, command, cwd?, timeout?)`；`kind` 为 `powershell` 或 `bash`。
- `cwd` 默认 workspace；切换时必须落在可写 root。
- 命令分类：read / write / dangerous；危险命令或工作区外写入需要确认。
- **不在命令字符串里解析 `..`、绝对路径、`cd` 穿透。** 文件读写引导到 `read`/`write`/`edit`；shell 只用于构建、测试、git 等。
- Windows v1：没有 OS sandbox，接受 unsandboxed shell + 权限门；明确 shell 可能访问工作区外。需要强隔离时用 WSL2/容器，不要假装做了路径沙箱。
- macOS/Linux 可选 OS sandbox（Seatbelt/bubblewrap），但不是 v1 必需。
- 如果做重定向路径检查，只对可识别的简单重定向做 PathPolicy 检查；不要把它当成完整 shell 沙箱。

### 5.4 系统提示

父会话默认规则：

- **Locate before you read**：先用 `glob` / `grep` 找到 `path:line`，再 `read offset/limit` 读小区间；不要为了找一个符号整读长文件。
- 短文件（几百行 / 几 KB）可以整读；长文件、未知符号、多文件调查先搜索；大范围调查派 explore。
- 一次搜索带全已知 terms；搜索错了换 term 再搜，不要放弃去整读。
- `include`/`exclude` 相对搜索根；返回路径相对工作区/资源根，可直接给 `read`。
- 搜索被截断时收窄 `path`/`include` 或用 `offset` 分页。
- `glob` 定位文件名；`grep` 定位内容；`list` 只看一层。
- `shell` 只做构建/测试/git；不要用 shell 的 `grep`/`cat`/`find` 代替工具。
- skill 用 `skill` 按名字加载；不要为了读 skill 正文去猜工作区外路径。
- 读结果被截断时按绝对行号继续；不重读整文件。

### 5.5 `glob`

```ts
interface GlobArgs {
  path?: string;            // default "."
  pattern: string;
  max_results?: number;     // default 100, max 500
  offset?: number;          // default 0
  include_dirs?: boolean;   // default false
}
```

- 无 `/` 的 pattern 按 basename 任意层级匹配（`*.ts` 递归）；含 `/` 按相对路径匹配（`src/*.ts` 只匹配直接子文件）。
- 返回相对 workspace/resource root 的路径；目录以 `/` 结尾。
- 默认忽略同一组目录；有 `rg` 用 `rg --files -g <pattern>`，`cwd` = 搜索根；无 `rg` 用 JS 递归和同一套 glob。
- 结果按路径排序；默认 100，超出提示收窄；加入只读并行集合、`isBulkResult`、`SUBAGENT_TOOL_CEILING`。

### 5.6 `grep`

```ts
interface GrepArgs {
  pattern: string;
  path?: string;            // 搜索根；文件则只搜该文件
  include?: string | string[];
  exclude?: string | string[];
  ignore_case?: boolean;    // default false
  regex?: boolean;          // default false；true 时按 regex
  context_lines?: number;   // 0–5
  max_results?: number;     // default ctx.maxSearchResults, max 200
  offset?: number;          // default 0
  output_mode?: "content" | "files_with_matches" | "count"; // default content
}
```

- `path` 是搜索根；`path` 为文件时，搜索根是父目录，但只搜该文件。
- 输出路径相对 `displayRoot`（工作区/资源根）；技能结果给 `read` 时带 skill 资源路径。
- `include`/`exclude` 匹配相对搜索根的路径；无 `/` 的 pattern 按 basename 任意层级匹配，含 `/` 的 pattern 按相对路径匹配（`*` 不跨 `/`，`**` 跨层）。
- 同一 `path:line` 只算一条命中；rg 重复行按 `path:line` 去重。多个词用 regex alternation（`foo|bar`），不额外维护 queries 数组。
- 默认字面量、大小写敏感；`regex` 可选；regex 长度上限 200；非法 regex 返回 `is_error`。
- `context_lines` 0–5；同一文件内重叠/相接的上下文区间合并成 block，block 间 `--`；分页只统计完整显示的命中。
- 结果按路径、行号排序；`max_results` 受 `ctx.maxSearchResults` 硬上限；用 `offset` 分页；结果按 token 截断（默认约 6k token），单行截断到 500 字符。
- 默认忽略 `node_modules`、`.git`、`.agent`、`dist`、`build`、`out`、`target`、`coverage`、`.next`、`vendor`、`__pycache__`、`.venv`、`venv`；`include` 不能重新包含。
- 有 `rg` 时用 `execFile`，参数数组，不拼 shell；`cwd` = 搜索根，目标用 `.` 或文件名；include → `--glob`，默认忽略 → `!dir/**`，用户 exclude 最后；输出路径去掉 `./` 后拼搜索根相对 `displayRoot`；多 `-e` 重复行按 `path:line` 去重。
- 无 `rg` 时 JS 递归回退，走同一套路径/glob 规则，跳过二进制、>1MB 文件，限制扫描文件数/命中数。
- 错误：缺 pattern、非法 regex、路径越界、取消，都返回明确 `is_error` 文本。

### 5.7 `read`

```ts
interface ReadArgs {
  path: string;
  offset?: number;     // 1-based absolute line
  limit?: number;      // max lines
  allow_large?: boolean; // only for explicit user request
}
```

- `READ_MAX_TOKENS = 25_000`；`READ_MAX_BYTES = 262_144`；默认最多 2,000 行；单行超过 2,000 字符截断。
- 不再使用 `maxReadChars` 作为先决条件；字符只用于单行/显示截断。token 和 bytes 是硬上限。
- 按行累加，保留不超过 cap − note reserve 的完整行；第一行本身超限时按字符截断并说明。
- 截断提示用绝对行号：
  - 整读：`returned absolute lines 1..Y of M lines; continue offset=Y+1`；
  - 区间读：`returned absolute lines A..Y of requested range A..B (file has M lines); continue offset=Y+1, or narrow the range`。
- 长文件先搜索再区间读；不要用 shell 的 `Get-Content` / `sed` / `head` 代替。
- 截断后 `retention.afterResult` 用截断内容估算；通常标 `full`/`partial`，允许后续区间读。

### 5.7.1 `write` / `edit` / `list` / `delete`

- `write(path, content)`：PathPolicy 写检查；symlink 目标拒绝；返回写入字节/行数；大写入受 IO 限额（bytes，不是 context budget）。
- `edit(path, old_string, new_string)`：先读后改；`old_string` 必须唯一/精确匹配；写后返回替换位置和行数。
- `list(path?, max_results?)`：只列一层，返回目录/文件；不递归；用于确认结构，不替代 `glob`/`grep`。
- `delete(path)`：只删文件，不删目录；PathPolicy 写检查；symlink 目标拒绝。

### 5.8 读取护栏

- 台账状态：`never` / `full` / `partial` / `summarized` / `offloaded` / `modified`。
- 限制重新推导：`MAX_FULL_READS=2`、`MAX_RANGE_READS=4`、`MAX_RANGE_READ_TOKENS=50_000`；不再用 `MAX_RANGE_READ_CHARS`。
- `summarized` / `offloaded` 后再整读拒绝；区间读允许，受次数/token 预算。
- 同一路径读取尝试 3 次提醒，5 次 `read_thrash` 停止本轮；写成功清零该路径，子代理成功清零抖动计数。
- 摘要/外置后路径标 `summarized` / `offloaded`；摘要里写 `path:line`，后续只读小区间。
- 拒绝文案指向 `grep` / `glob` / explore / 笔记，不指向再次整读。

### 5.9 子代理

- explore：`glob` / `list` 缩小文件，`grep` 一次带全 terms，区间读；回执给 `path:line`，不贴全文。
- worker：只读任务点名的路径；先搜后读；除非文件很短，不整读。
- `SUBAGENT_TOOL_CEILING` 包含 `glob` / `grep` / `read` / `skill`；`read` 的 `offset`/`limit` 可用。
- 子代理、解释侧栏不接父会话的 `ContextLifecycleManager` / 读取护栏；它们有自己的短循环和预算。

### 5.10 工具结果生命周期

- 最新一批工具结果无条件保留。
- 当前 turn 其余结果按 `toolResultKeepTokens` 从新到旧保留；超出才省略。
- 旧工具结果不再无条件摘要；只有达到 `microCompactTrigger` 才清理。
- 清理顺序：旧 `read` / `list` / `grep` / `web_search` / `shell` / `skill` / `memory_read` / `mcp__*` 大结果 → 摘要/清空；原始内容写 transcript。
- `ask_user`、`task_*`、`subagent` 结果不缩短。
- 工具结果清理更新 retention：`summarized`/`offloaded`，不让模型把摘要当全文。

## 6. 历史管理与压缩

### 6.1 Turn 分组与保留集

- 按 `turn_id` 分组，保持首次出现顺序。
- 保留集：
  - 当前 turn 全部；
  - 最近 2 个 user turn；
  - 至少最新 10 条消息（与最近 turn 取并集）；
  - 最新工具批次；
  - 所有 assistant tool_call 与对应 tool 结果配对；
  - 摘要消息本身。
- 不拆散工具往返；边界落在往返中间时，整个往返归入最近集。
- 不压缩当前 turn；不压缩最新工具批次。

### 6.2 压缩流水线

1. 估算 `history + current`。
2. ≤ `microCompactTrigger`：不压，组装发送。
3. > `microCompactTrigger`：microcompact 旧工具结果；重估。
4. ≤ `compactTrigger`：组装发送。
5. > `compactTrigger`：选择压缩边界，保留最近集，压缩旧 turn：
   - 先构造确定性 turn digest；
   - digest 足够（≤ `postCompactTarget`）且策略允许 → 用 digest；
   - 否则调用 LLM 摘要；
   - 摘要失败/空/超长 → digest → 删除/外置。
6. 注入摘要 + 最近消息；重估。
7. 仍 > `compactTrigger` → `compact_thrash` 保护；仍 > `inputTokenLimit` → 四层降级/报错。

`ContextLifecycleManager.prepare()` 是异步步骤；`assembleContext` 保持纯函数，只接收已压缩历史。

### 6.3 Microcompact

- 触发：`> microCompactTriggerTokens`。
- 从旧到新清理大工具结果；保留最近 5 条和最新批次。
- 清理结果可以是 ≤600 字摘要存根或一行路径/字数说明；原始内容写 transcript。
- 不调模型；不删除 user 消息/assistant 结论文本；只处理工具结果。
- 重新估算；如果降到 `compactTrigger` 以下，直接发送。
- 读取护栏标记 `summarized`；后续区间读允许。

### 6.4 确定性 Turn Digest

- 每个旧 user turn：请求/约束（原文或前 N 字，保留 `path:line`）。
- 每个旧 assistant turn：最后一条结论文本。
- 工具：工具名、路径/命令、成败、关键输出摘要。
- 文件：路径、操作、轮次/时间。
- 错误与修复：错误签名、修复动作、验证结果。
- 待办、未决问题、下一步。
- 明确标记「不是全文」；附 transcript 路径。
- 不调模型；可测试、可重复。

### 6.5 LLM 摘要

触发：`> compactTrigger` 且 digest 不足，或策略要求语义摘要。

- 使用当前生文模型；`max_tokens` 例如 4,000；低温度。
- TEXT ONLY，不调用工具；先 `<analysis>`，再 `<summary>`；只保留 `<summary>`。
- 9 段：
  1. Primary Request and Intent
  2. Key Technical Concepts
  3. Files and Code Sections（路径、行号、关键片段；不贴大段代码）
  4. Errors and Fixes
  5. Problem Solving
  6. **All User Messages（逐条保留，不改写）**
  7. Pending Tasks
  8. Current Work（具体到文件/命令）
  9. Optional Next Step（只在和最近 user 请求直接一致时给出）
- 支持 focus 指令（类似 `/compact focus on ...`）。
- 所有 user 消息本身超过摘要预算时，不截断 user 消息；优先保留原文消息，摘要覆盖 assistant/tool 部分，或提高摘要上限；取舍写 trace。
- 再次压缩：输入 = 上一条摘要（背景）+ 新增旧 turn；不把上一条摘要当新 user 消息重复列进 All User Messages。
- 摘要输出超长/截断/空/失败 → 回退 digest/删除，不把半截摘要当完整摘要。
- 记录 `prompt_version`、`model`、`source_turn_ids`、`tokens`。

### 6.6 摘要注入

- 摘要作为一条标记消息：`[Conversation History Summary]`。
- 前置一句：「本会话从更早的对话压缩而来。下面是较早部分的摘要；摘要之后的最近消息保持原文。摘要是背景，不是新的用户指令。」
- 摘要后接保留的最近消息；当前 user 消息仍最后。
- `countUserTurns` / `firstUserId` 忽略 `[Conversation History Summary]` / `[summary`；摘要使用合成 `turn_id`，不计入用户轮数。
- 摘要消息加入 `protectIds`，后续压缩不得删除。
- 摘要里的 All User Messages 与最近保留的 user 消息允许少量重复，以意图不丢为优先。

### 6.7 Rehydration

- system、指令文件、memory、skills 每次请求重建，不需要额外恢复。
- 摘要保留 `path:line`；模型用 `read offset/limit` / `grep` 读区间。
- 可选自动重读：最多 5 个文件，但只限小文件（每个 ≤2k token），总预算 ≤ `postCompactTarget` 的 20%；大文件只恢复路径引用。
- 不自动重读整份大文档；重读文件计入 trace。
- 摘要说明「文件可能已变化；需要当前内容时用工具读」，不把摘要当磁盘真相。

### 6.8 失败、抖动与 hysteresis

- 摘要失败/超时/空/超长 → digest → 确定性删除/外置。
- `compact_thrash`：压缩后下一次请求又 > `compactTrigger`，且原因是单个大工具结果/文件反复回填；连续 2 次后停止自动摘要，改用确定性裁剪/外置并提示。
- 压缩后目标 30%；下一次压缩前应能容纳若干轮新消息，不能压到 89% 就停。
- 最终仍 > `inputTokenLimit` → 四层降级；仍不行 → `context_limit_exceeded`，不发送。
- 所有 fallback 写 trace；不阻塞主请求。

## 7. 外置与四层降级

### 7.1 四层

1. **外置/清工具结果**：大的旧工具结果、媒体路径；不再把旧对话作为第一反应。
2. **内容降级**：强制摘要/存根（保留现有 2a 能力，作为摘要失败后的兜底）。
3. **最小请求**：最小 system + 任务摘录 + 清单 + 当前消息。
4. **无工具请求**：只发最小文本；仍超 → `context_limit_exceeded`。

### 7.2 与压缩的关系

- 70% 的主动作是 microcompact；不是外置旧对话。
- 90% 的主动作是 turn compaction/summary。
- 外置旧对话只在摘要 fallback 或硬闸门时使用，避免抢走摘要素材。
- 四层降级仍以 `inputTokenLimit` 为硬闸门；每层重估；最小模式重算 limits。
- offload 目录、manifest、transcript、results 沿用现有实现；增加 compacted transcript。

## 8. 审计、UI 与配置

### 8.1 持久化

- `messages.jsonl`：原文只追加，不摘要。
- `context.jsonl`：实际出站副本，包含摘要消息。
- `trace.jsonl`：`microcompact`、`compact`、`summary`、`rehydrate`、`compact_thrash`、`context_limit_exceeded` 事件；记录 pre/post tokens、source turn ids、fallback。
- `summaries/<n>.json`：摘要、来源、tokens、model、prompt_version。
- `compacted/<n>/transcript.md`：被压缩旧轮次原文，供精确回读。
- 删除会话时一起删除；运行中不自动清理；自动清理策略后续决定。

### 8.2 UI

- 85% 上下文警告一次；90% 自动压缩状态可见。
- 手动「压缩上下文」入口，可带 focus。
- 压缩中 / 已压缩 / 失败回退 / `compact_thrash` 状态。
- 日志页显示 summary、source turn ids、pre/post tokens。
- 模型页：「压缩后目标」替代「软目标」；可选高级「压缩触发比例」。
- `runStatusText` 增加 `compact_thrash` / `context_limit_exceeded`。

## 9. 测试与验收

### 9.1 单元测试

- 预算：70/85/90/30、`postCompactTarget`、`turnTokenLimit`、`toolResultKeepTokens`、配置覆盖。
- 路径：workspace/additional/resource roots；`resolve`/realpath/越界/写 symlink 拒绝；Windows junction/大小写。
- 工具命名：旧名到新名映射；系统提示/工具描述/权限/测试全部用新名。
- 读取：`grep` 参数/分页/context block/去重/忽略目录/rg 回退；`glob` glob 语义；`read` 25k token/256KB/2000 行/绝对行号。
- Skill：`skill(name)`/`skill(name,path)` 资源加载；只读 root；支持文件按需读；不再有 `read_skill` 越界特例。
- Shell：`shell(kind,command,cwd)` 命令分类、cwd 约束、危险命令确认；不解析 shell 字符串路径；Windows unsandboxed 提示。
- microcompact：70% 触发、保留最近 5/最新批次、工具配对、transcript。
- turn compaction：边界、最近 2 turn/10 消息、所有 user 消息、当前 turn 不压。
- 摘要：9 段、All User Messages、无工具、`<analysis>` 剥离、max tokens、focus、增量摘要。
- 注入：标记、preamble、`countUserTurns`、`firstUserId`、`protectIds`。
- rehydration：小文件/区间、大文件路径引用、预算。
- fallback：摘要失败/空/超长 → digest → 删除/外置；`compact_thrash`。
- 读取护栏：summary/offloaded 后整读拒绝、区间允许、`read_thrash`。

### 9.2 集成测试

| 场景 | 期望 |
| --- | --- |
| 长会话到 70% | 只 microcompact 工具结果，对话不删 |
| 到 85% | UI 警告；不自动摘要 |
| 到 90% | 摘要旧轮次，保留最近消息；post ≤ 30% |
| 摘要后继续 2 轮 | 不重复压缩；hysteresis |
| 摘要失败 | digest/删除兜底；主请求仍发送 |
| 大文件反复回填 | 2 次后 `compact_thrash`，不循环 |
| 摘要后读旧文件 | 整读拒绝、区间允许；摘要含 path:line |
| 所有 user 消息 | 摘要 All User Messages 完整；最近 user 原文保留 |
| 工具链 | `glob` → `grep` → `read offset/limit`；路径全在 root 内 |
| 工作区外 skill | `skill(name)` 加载成功；不需要 `read_skill` 越界 |
| 工作区外普通文件 | 拒绝并提示添加 additional root；无工具特例 |
| shell 路径 | `cd ..` / 绝对路径不触发文件工具放行；shell 仍按命令权限处理 |

### 9.3 验收

- 正常请求不再在 25% 处删除对话轮。
- 85% 警告；90% 压缩；压缩后回落到 30% 左右。
- 摘要包含 9 段、所有 user 消息、当前工作/下一步；不调用工具。
- 摘要失败不阻塞；有确定性 fallback。
- 读取 search-first；压缩后不整文件重读。
- 所有文件工具走同一 PathPolicy；工作区外没有工具特例。
- `skill` 不需要 `read_skill` 式越权；支持文件按需读。
- shell 不做字符串路径沙箱；Windows 明确 unsandboxed 权限门。
- `npm test -w @agent/core` 全过；`npm run build` 全过。
- 长任务 eval：tokens per completed task、压缩次数、重读率、任务成功率可比较。

## 10. 分期实施

### Phase 0：预算与开关基础

- 新增生命周期阈值/字段、配置迁移、UI 标签、feature flag。
- 保留现有行为；只锁定公式和默认值。
- 测试：预算公式、配置迁移、旧值兼容。
- 退出：`npm test`/build 全过，行为不变。

### Phase 1：工具层、路径与搜索

- 统一 PathPolicy：workspace/additional/resource roots；所有文件工具共用。
- 工具改名与契约：`glob` / `grep` / `read` / `write` / `edit` / `list` / `skill` / `shell`。
- `glob` / `grep` / `read` 新契约；`read` 25k token/256KB/2000 行；读取护栏重推。
- `skill` 资源加载替代 `read_skill`；`shell` 独立风险域、cwd/命令分类。
- 系统提示/子代理提示按新工具重写。
- 测试：路径越界/symlink/Windows、工具单元/集成、提示、rg 回退、分页、skill、shell。
- 退出：搜索工具可用；长文件默认先搜后读；工作区外无工具特例；现有任务不回归。

### Phase 2：Microcompact + 确定性压缩

- 工具结果生命周期、70% 清理、turn 分组、保留集、deterministic digest、transcript。
- 不接 LLM 摘要；只用确定性压缩和现有四层兜底。
- 测试：microcompact、边界、digest、工具配对、读取护栏联动。
- 退出：70% 只清工具结果；摘要前不再整轮删；token 曲线可观测。

### Phase 3：语义摘要

- 摘要服务、9 段 prompt、注入、recent window、增量摘要、rehydration、fallback。
- 摘要模型先用当前生文模型；超时/失败保护。
- 测试：prompt、注入、countUserTurns、fallback、compact_thrash。
- 退出：90% 摘要可用；post ≤30%；失败可回退。

### Phase 4：外置/降级/UI/审计整合

- 70% offload 改为 microcompact；摘要 fallback 才外置；四层降级重排。
- UI 85% 警告、手动压缩、日志、状态。
- trace/summary/transcript 完整。
- 测试：降级顺序、compact_thrash、UI 文案、审计。
- 退出：三套阈值统一；没有互相抢跑。

### Phase 5：评测、清理、归档

- 长任务 eval：成本/质量/重读率/压缩次数。
- 删除废弃路径/字段/测试；更新 architecture/README/tools 文档。
- 旧三份 spec 移到 archive；master 成为唯一规范。
- 退出：全量测试/build；eval 达标；文档一致。

### 10.1 分期原则

- 每期独立可回滚：feature flag + 旧路径保留到下一期。
- 先确定性、后模型；先读取、后压缩。
- 每期都有测试和 acceptance；不允许跨期混改。
- Phase 2 和 Phase 3 可以合并发布，但实现和测试分开。

## 11. 迁移与清理

- 旧 token spec/search-first spec/lifecycle v2 在本文件批准后归档；旧的局部阈值文档删除或指向本文件。
- 工具改名：`keyword_search` → `grep`、`find_files` → `glob`、`read_file` → `read`、`str_replace` → `edit`、`list_dir` → `list`、`read_skill` → `skill`、`bash`/`powershell` → `shell`；不保留别名。
- 新增统一 PathPolicy；删除每个工具自己的 `locateToolPath`/路径前缀特判。
- 删除 `read_skill` 的越界授权语义；skill 走 resource root。
- 删除 shell 字符串路径穿透解析；shell 只做 cwd/命令分类/权限。
- `compressMessages` 保留为 fallback；主路径改为 `ContextLifecycleManager`。
- `elideStaleToolResults` 改为压力触发；旧的「无条件摘要」行为移除。
- `contextTargetTokens` 语义迁移；`TARGET_TOKENS_CAP` 删除；`OFFLOAD_TRIGGER_RATIO` 改作 microcompact。
- `readGuard` / `retentionLedger` 增加 summary/offloaded 联动；`onOffloaded` 已实现。
- 文档：architecture 上下文段落、README 配置表、tools-and-permissions、system-review-questions 同步。

## 12. 已定与开放

### 已定

- 默认阈值：microcompact 70%、warn 85%、compact 90%、post 30%。
- `contextTargetTokens` 改为压缩后目标；`turnTokenLimit` 默认 4×window。
- 摘要 9 段、All User Messages 逐条保留、TEXT ONLY、analysis 剥离。
- 摘要消息 `[Conversation History Summary]`，最近消息保留。
- 先确定性 digest，再 LLM 摘要，最后删除/外置兜底。
- 读取 search-first；摘要保留 path:line；压缩后优先区间读。
- 工具统一命名：`glob` / `grep` / `read` / `write` / `edit` / `list` / `delete` / `skill` / `shell`；不保留别名。
- 文件工具统一 PathPolicy：workspace / additional / resource roots；工作区外无工具特例。
- `skill` 资源加载替代 `read_skill`；`shell` 独立风险域，不做字符串路径沙箱。
- `read` 25k token / 256KB / 2000 行；不再用 `maxReadChars` 作为先决条件。
- 三份旧 spec 由本文件取代。

### 开放

1. `compactTrigger` 90% 是否合适，是否按模型/价格分档（70/85/90/95）。
2. 摘要模型是否允许单独配置更便宜的模型。
3. 自动重读文件数量：2 个还是 5 个；总预算比例。
4. 摘要/transcript 的自动清理策略。
5. 手动压缩的 UI 形态和 focus 输入。
6. 1M 窗口下 post target 是否要限制绝对上限。
7. 摘要语言（跟随会话语言还是固定中文/英文）。
8. 真实长任务指标基线：tokens per completed task、压缩次数、重读率、任务成功率。
9. Phase 2/3 是否合并发布。
10. Windows shell：v1 接受 unsandboxed + 权限门，还是要求 WSL2/容器。
11. additional root 的 UX：设置页、会话级添加，还是项目配置。
12. skill 支持文件：只允许 `skill(name,path)`，还是允许 `read` 直接读 resource root。
13. 工具最终命名：`glob`/`grep`/`read` 是否一次改到底；是否保留 `bash`/`powershell` 两个工具而不是统一 `shell`。
14. 是否允许 raw read `~/.claude/skills` 等 resource root，还是只通过 `skill` 资源工具。
15. 是否给 `grep` / `glob` 增加 skill resource root 搜索；当前只覆盖 workspace/additional，skill 支持文件用 `skill(name, path)` 读。
