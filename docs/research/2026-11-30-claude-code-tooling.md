# Claude Code 工具使用研究：Glob / Grep / Read

日期：2026-11-30

> 这是研究笔记，不是规范。Claude Code 闭源；官方文档确认的部分与社区逆向/观察到的实现细节会分开标注。版本差异可能存在。

## 1. 一句话结论

Claude Code 的读取不是“先读文件再想办法”，而是三层工具链：

```text
Glob（文件名，几乎不耗 token）
  → Grep（内容定位，只回 path:line）
  → Read（按 offset/limit 读小区间，重内容）
```

系统提示和工具设计一起把模型推向这个顺序；工具本身有硬上限，防止一次读爆上下文。

## 2. 工具契约

| 工具 | 作用 | 关键参数 | 默认/上限 |
| --- | --- | --- | --- |
| `Glob` | 按文件名 pattern 找文件 | `pattern`、`path` | 只回文件，不回目录；按修改时间排序；最多 100 个，超出有 truncated 标记 |
| `Grep` | 按内容找行 | `pattern`、`path`、`glob`、`type`、`output_mode`、`-A/-B/-C`、`-n`、`-i`、`multiline`、`head_limit`、`offset` | 默认 `files_with_matches`；`head_limit` 默认 250；结果约 20,000 字符上限；匹配行约 500 字符上限 |
| `Read` | 读文件内容 | `file_path`、`offset`、`limit`、`pages`(PDF)、`allow_large` | 默认一次最多 25,000 token；整文件 >256KB 拒绝；默认最多 2,000 行；单行 >2,000 字符截断 |

- **官方文档确认**：Glob 文件上限 100、按修改时间排序、默认不遵守 `.gitignore`；Grep 基于 ripgrep、三种 `output_mode`、默认 `files_with_matches`、遵守 `.gitignore`；Read 单次 25,000 token、整文件 256KB 限制、`PARTIAL view` 提示。
- **社区/逆向观察**：Read 默认 2,000 行、单行 2,000 字符；Grep `head_limit` 250、20,000 字符结果上限、单行 500 字符；Glob 约 100 个结果。标为观察项，版本可能不同。

## 3. Glob：文件名定位

- 支持 `**` 递归、`*`、`?`、`{a,b}` 等 glob。
- 只返回文件路径，不返回目录；按修改时间从新到旧排序。
- 默认最多 100 个；命中上限时给 truncation 标记，提示模型收窄 pattern/path。
- 默认不遵守 `.gitignore`（与 Grep 不同）；需要时通过 `CLAUDE_CODE_GLOB_NO_IGNORE=false` 改变。
- 用途：先确定“哪些文件可能存在”，几乎不消耗内容 token。

## 4. Grep：内容定位

- 基于 ripgrep，使用 ripgrep 正则语法；不是 POSIX grep。
- `output_mode`：
  - `files_with_matches`：只回路径，默认；
  - `content`：回匹配行 + 文件名 + 行号；
  - `count`：每个文件的匹配数 + 总数。
- `head_limit` 默认 250，`offset` 分页；`content` 模式支持 `-A/-B/-C`、`-n`、`-i`、`multiline`。
- `glob` 限定文件（如 `**/*.tsx`），`type` 限定语言（如 `py`、`rust`）。
- 默认遵守 `.gitignore`；要搜被 ignore 的文件，直接传该文件路径。
- 结果有字符上限（社区观察约 20,000 字符；匹配行约 500 字符），避免单次搜索回太多内容。
- 如果 `offset` 越过最后一条匹配，返回 `No entries at this offset`，提示模型调整 offset，而不是误判“没有匹配”。

## 5. Read：按区间读

- `file_path` 必须是绝对路径（Claude Code 的路径约定）；`offset` 从指定行开始，`limit` 限制行数。
- 默认最多 2,000 行；单行超过 2,000 字符会截断。
- 单次内容上限 25,000 token；整文件超过 256KB 拒绝（`allow_large: true` 时可按当前上下文剩余空间读整文件，官方 v2.1.296+）。
- 输出是 `cat -n` 风格，带行号；空文件、offset 越界都有明确说明（并给文件总行数）。
- 超限时：
  - 整文件超 token：返回第一页 + `PARTIAL view`，告诉模型用 `offset`/`limit` 继续；
  - 整文件 >256KB 或区间读超 token：直接提示用 `offset`/`limit` 或 `Grep` 定位。
- 支持图片、PDF、Jupyter notebook；本项目主要关心文本。
- 只读文件，不读目录；列目录用 `ls`。

## 6. 工具怎么被“教”着用

Claude Code 的系统提示/工具描述有几个明确导向：

1. **先定位再读**：用 Glob/Grep 找到相关文件/行，再用 Read 的 `offset`/`limit` 读小区间；不要为了找一个符号整读大文件。
2. **不要用 shell 代替专用工具**：不要用 `grep`/`rg`/`find`/`cat` 去搜索或读文件；用 Grep/Glob/Read。这样结果有结构、可截断、可审计。
3. **结果有上限**：工具主动截断并给继续方式；模型不会因为一次读爆上下文而“失忆”。
4. **并行**：多个独立的 Glob/Grep/Read 可以并发；一个响应里先做定位，再做读取。
5. **大读取交给子代理**：大范围调查、多个文件的阅读，派 explore/子代理，父上下文只收摘要。
6. **输出模式分层**：Grep 默认只回文件路径（几乎零内容），需要行号时才 `content`；这本身就是上下文预算管理。

## 7. Token 经济学

| 动作 | 典型返回 | 上下文成本 |
| --- | --- | --- |
| Glob | 文件路径列表 | 很低 |
| Grep `files_with_matches` | 文件路径 | 低 |
| Grep `content` | path:line:text | 中 |
| Read 小区间 | 带行号正文 | 高 |
| Read 整文件 | 25k token 上限 | 很高 |
| 子代理调查 | 父会话只收回执 | 低 |

关键不是“Read 上限多少”，而是**默认先用低成本工具缩小范围**。上限只是最后一道防爆闸门。

## 8. 对我们终局设计的启示

### 应该吸收

- 工具分层：文件名 → 内容定位 → 区间读，而不是一个“读文件”工具包打天下。
- 硬上限 + 可继续：Read 单次结果 cap、Grep 结果 cap、Glob 数量 cap；截断时告诉模型怎么继续。
- 输出结构：`path:line:text`、行号、context lines、output modes、offset/head_limit 分页。
- 系统提示：明确“先搜后读”“不要用 shell 搜索/读文件”“大范围调查派 explore”。
- 子代理隔离大读取：父会话只收摘要/回执。
- 工具描述本身承担行为引导：参数、默认值、错误文案都是提示的一部分。

### 应该改造

- **工具名**：我们当前是 `keyword_search` / `find_files` / `read_file` / `list_dir`。可以改成更短、更接近动作的 `grep` / `glob` / `read` / `list`；也可以保留旧名但重做契约。终局设计应一次性定名，不做兼容别名。
- **Read 上限**：终局决定参照 Claude Code，`READ_RESULT_TOKEN_CAP = 25_000` token；默认仍用 `offset`/`limit` 读区间。25k 是**硬上限/防爆闸门**，不是每次读取的目标；工具描述和系统提示仍要求优先小区间，避免一次把 25k 全塞进上下文。
- 25k 的连带影响：原先 draft 的 20k range token 预算小于单次 cap，必须重设（例如每路径每轮 40k/50k，或把 cap 计入后只允许一次大读）；新设计不要沿用旧 5k/20k 组合。
- **Grep 结果上限**：Claude Code 约 20k 字符；我们可以按 token 设上限（例如 6k token），并保留 `path:line`、context lines、分页。
- **Glob 结果**：100 个文件是合理默认；我们可以在超出时提示收窄 pattern/path。
- **路径语义**：我们的工作区/技能根、`displayRoot`、include/exclude 相对搜索根，需要写清楚；不能照搬 Claude Code 的绝对路径约定。
- **文本优先**：图片/PDF/notebook 不是当前重点；Read 先做文本 + 行号 + offset/limit。
- **工具结果格式**：保持确定性、可测试；不要引入 Claude Code 的内部 tool id/权限语义。

### 终局工具契约草案

```text
glob(pattern, path?, max_results=100, offset=0)
  → 文件路径列表（相对工作区/技能根），按路径排序，超出提示收窄

grep(pattern, path?, include?, exclude?, ignore_case?, regex?, context_lines?, max_results=50, offset=0)
  → content: path:line:text；默认字面量；支持分页/上下文/去重/默认忽略目录

read(path, offset?, limit?)
  → 带绝对行号的内容；单次 ≤ 25,000 token；超限给继续方式

list(path?)
  → 一层目录；不递归
```

## 9. 对我们 system prompt 的直接要求

- 工具选择顺序写死：不确定文件 → `glob`；知道内容/符号 → `grep`；知道路径/行号 → `read offset/limit`。
- 明确禁止：为了找一个符号整读大文件；用 shell 的 grep/find/cat 代替工具；在父会话里读多个大文件。
- 明确要求：搜索一次带全 terms；搜不到换 term/收窄 path；读结果被截断时按提示继续，不要重读整文件。
- 明确边界：大范围调查派 explore；子代理回执给 `path:line`，不贴全文；父会话只保留结论。
- 明确预算：工具结果 cap、搜索 cap、读取 cap、压缩触发线；让模型知道“什么时候该收手”。

## 10. 来源

- 官方：[Claude Code Tools reference](https://code.claude.com/docs/en/tools-reference)
- 官方：[Explore the context window](https://code.claude.com/docs/en/context-window)
- 社区/逆向：[Claude Code Tools Deep Dive: Read](https://dev.to/_94be737e156beb4d74df2/claude-code-tools-deep-dive-5-read-2ba6)
- 社区/逆向：[Claude Code 工具列表/参数分析](https://deepwiki.com/FlorianBruniaux/claude-code-ultimate-guide/3.8-core-tools-arsenal)
- 社区/逆向：[Search Tools - Claude Code source analysis](https://mintlify.wiki/sanbuphy/claude-code-source-code/reference/tools/search-tools)
