# 上下文生命周期 v2：搜索优先读取与语义压缩

日期：2026-11-30

> **状态：暂停，不作为最终设计。** 终局设计见 [Agent 上下文与工具总体设计](2026-11-30-agent-context-and-tooling-master-design.md)；本文件只保留为中间草稿，不进入实施。
>
> **终局修正：** `Read` 硬上限采用 **25,000 token**，不是本文件的 5,000。

## 0. 文档关系与范围

### 0.1 与旧 spec 的关系

本文件是新的规范性设计。旧文件继续保留为 baseline / 详细参考，但以下部分由本文件取代：

| 旧文件 | 保留 | 由本文件取代 |
| --- | --- | --- |
| `2026-11-30-token-context-engine-design.md` | token 估算、校准、`max_tokens`、usage、硬闸门、外置目录、trace 基础 | §5.1 的 25% 目标语义、§8 的 `compressMessages` 贪心删除、§9.1–§9.3 的 70% 先外置顺序、§10.1 的发送顺序、§14 的相关验收 |
| `2026-11-30-search-first-precision-reading-design.md` | `keyword_search` / `find_files` 的参数与实现细节、`read_file` 5k token 上限、读取护栏 | 与压缩/阈值/摘要的交叉部分；v2 以本文件为准 |

- 旧 spec 的状态会改为「baseline，部分被 v2 取代」或「draft，内容并入 v2」，并在文件头互相链接。
- 本文件不重复工具参数表；Part B 直接引用 search-first spec 的 §6–§13，只列 v2 的改动和交互。
- 两份旧 spec 与 v2 冲突时，以 v2 为准；v2 未覆盖的工具细节仍以旧 spec 为准。

### 0.2 本次明确推翻的旧决策

- 不再把「自动摘要管线」列为非目标；它是 v2 的核心层之一。
- 不再让 25% 成为每次请求的历史目标；25%/30% 只作为**压缩后目标**。
- 不再让 70% 主动外置先于 85% 摘要搬走旧对话；外置只处理大的工具结果/媒体，旧对话交给摘要。
- 不再用「整轮删、逐条删、不切正文」作为唯一压缩算法；它是最后兜底，不是主路径。

## 1. 问题

### 1.1 压缩发生得太早

当前 `contextTargetTokens` 默认是窗口的 25%。128k 窗口约 32k 就开始压；Claude Code 的 warning 在 85% 左右，真正强制压缩在 95% 左右。我们在它还没觉得拥挤时就删了 3 倍多的内容。

### 1.2 压缩没有语义

`compressMessages` 只做预算裁剪：

- 先整对删最旧的 tool 往返；
- 再逐条删更旧的消息；
- 只保护第一条真实 user 消息和最新一批工具结果；
- 不生成摘要，不区分 user 修正、assistant 决策、工具结果。

结果是：旧 user 修正、验收标准、已确认的决策、错误修复过程都可能被删；模型只能重新问或重新读。

### 1.3 三套阈值互相打架

1. `compressMessages` 在 25% 目标处每请求裁剪；
2. 四层降级的第 1 层在 70% 把旧历史外置；
3. 未来若加 85% 摘要，前两层已经把素材删/搬走。

这不是「再加一个压缩函数」能解决的，必须统一成一条生命周期。

### 1.4 读取仍然粗糙

`read_file` 的 5k token 上限和 search-first 工具已经在 draft 里设计，但尚未落地。整文件读取、旧工具结果被无条件换成 600 字摘要，导致「读得粗 → 丢得粗 → 再读」的循环。

## 2. 目标与非目标

### 目标

1. **晚压缩、分层压缩**：正常请求尽量保留完整历史；接近上限才做语义压缩。
2. **保留意图**：所有 user 消息、最近轮次、assistant 结论、最新工具批次、工具调用/结果配对不能被拆散。
3. **先确定性、后模型**：先清工具结果、再做结构化 digest，最后才调用模型生成摘要。
4. **搜索优先**：用 `keyword_search` / `find_files` / 区间读替代整文档读；摘要保留 `path:line`，后续只读小区间。
5. **一条预算生命周期**：microcompact、摘要、外置、硬闸门各有明确阈值，不互相抢跑。
6. **可观测、可回退**：摘要、来源、token 变化进 trace；摘要失败有确定性兜底，不阻塞主请求。

### 非目标

- 不引入精确 tokenizer；估算继续用现有 `tokenBudget`。
- 不做 RAG / 向量索引 / 语义检索；搜索仍是字面量、regex、glob、文件名定位。
- 不改变子代理的轮数、类型或 explore 策略；只改父会话的上下文生命周期。
- 不把摘要写进长期 memory；会话摘要和 `memory/` 是两套生命周期。
- 不重做 UI；只增加上下文警告、手动压缩入口和日志可见性。

## 3. 预算与阈值

新增 `context/lifecycleBudget.ts`（或扩展 `tokenBudget.ts`）：

```ts
export interface ContextLifecycleLimits {
  contextWindowTokens: number;
  maxOutputTokens: number;
  activeOutputTokens: number;
  windowSafetyTokens: number;
  inputTokenLimit: number;          // 发送硬闸门
  microCompactTriggerTokens: number; // 70% inputLimit
  compactWarnTokens: number;         // 85% inputLimit
  compactTriggerTokens: number;      // 90% inputLimit（可配置 0.70–0.95）
  postCompactTargetTokens: number;   // 30% window，压缩后目标
  turnTokenLimit: number;
  normalHistoryLimit: number;        // compactTrigger - 固定部分 - 当前消息 - 余量
  postCompactHistoryLimit: number;   // postTarget - 固定部分 - 当前消息 - 余量
  toolResultKeepTokens: number;      // postCompactHistoryLimit 的 50%
}
```

### 3.1 公式

```text
inputTokenLimit        = max(0, window - activeOutput - safety)
microCompactTrigger    = floor(inputTokenLimit × 0.70)
compactWarn            = floor(inputTokenLimit × 0.85)
compactTrigger         = floor(inputTokenLimit × 0.90)   // 默认；可配置
postCompactTarget      = min(配置值 ?? floor(window × 0.30), inputLimit)
normalHistoryLimit     = max(0, compactTrigger - fixed - current - 100)
postCompactHistoryLimit= max(0, postCompactTarget - fixed - current - 100)
toolResultKeepTokens   = floor(postCompactHistoryLimit × 0.50)
turnTokenLimit         = max(配置值 ?? 4 × window, compactTrigger)
```

- `contextTargetTokens` 字段名保留，但语义改为**压缩后目标**；默认 30% 窗口，不再有 250k 绝对上限。UI 标签改为「压缩后目标」。
- `turnTokenLimit` 默认从「4 × target」改为「4 × window」；128k 窗口默认 512k，和用户当前设置一致。
- `compactTrigger` 默认 90% 而不是 95%：摘要调用本身需要输入 + 输出空间；90% 留出约 10% 的 headroom。要更接近 Claude Code 可调到 0.95，但摘要调用必须单独检查是否能放下。
- `postCompactTarget` 默认 30%：摘要 + 最近消息应落在这个范围，下一次压缩前有足够增长空间。
- 预算仍然只按 token；字符只用于工具载荷和摘要存根。

### 3.2 阈值生命周期

| 阶段 | 触发 | 动作 | 目标 |
| --- | --- | --- | --- |
| 正常 | ≤ 70% `inputTokenLimit` | 不压对话；工具结果保留 | 保持原文 |
| Microcompact | > 70% | 清旧工具结果，保留最近 5 条 / 最新批次 | 不调模型 |
| 警告 | > 85% | UI 提醒「上下文接近上限」 | 准备压缩 |
| 完整压缩 | > 90% | 结构化摘要 + 保留最近消息 | 降到 30% 左右 |
| 硬闸门 | > 100% `inputTokenLimit` | 四层降级 / 外置 / `context_limit_exceeded` | 不发送 |

- 压缩后如果仍 > `compactTrigger`，不立即再摘要；进入 `compact_thrash` 保护（见 6.5）。
- `turnTokenLimit` 的 75% 提醒和 100% 停止保持不变；只是公式改为基于窗口。

## 4. 读取与搜索

### 4.1 采用 search-first spec

Part B 采用 `2026-11-30-search-first-precision-reading-design.md` 的：

- `keyword_search`：include/exclude、ignore_case、regex、context_lines、max_results/offset、默认忽略目录、rg 加速、JS 回退；
- `find_files`：glob、无斜杠按 basename 递归、含斜杠按路径匹配；
- `read_file`：单次结果 `READ_RESULT_TOKEN_CAP = 5_000`，绝对行号截断提示，`offset`/`limit` 区间读；
- 读取护栏：`full` / `partial` / `summarized` / `offloaded` / `modified` 台账，`rangeTokens` 预算，`read_thrash`。

### 4.2 v2 的改动

1. **旧工具结果不再无条件省略**：`elideStaleToolResults` 只在 token 压力达到 `microCompactTrigger` 时启用；上下文宽松时保留旧结果原文。
2. **microcompact 先清工具结果**：超过 70% 时，从旧到新把大工具结果换成摘要/清空，保留最近 5 条和最新批次；原始内容写入 transcript，不直接丢。
3. **摘要保留 `path:line`**：被摘要的 `read_file` 结果在摘要里写路径、行号范围和关键结论；模型后续用 `read_file offset/limit` 或 `keyword_search` 读小区间，不整文件重读。
4. **读取护栏与摘要联动**：被摘要/外置的路径标 `summarized` / `offloaded`；整文件读取拒绝，区间读取允许。摘要不能把摘要文本伪装成全文。
5. **rehydration 优先区间**：压缩后最多重读少量小文件/区间（见 6.4），大文件只给路径引用；不复制 Claude Code 的「默认重读 5 个整文件」，那和搜索优先冲突。

## 5. 压缩流水线

### 5.1 位置

压缩是 runtime 的异步步骤，不是 `assembleContext` 内部的同步裁剪：

```text
runModelLoop
  → ContextCompactor.prepare(history, limits, session)
  → assembleContext(compactedHistory, currentUser, limits)
  → prepareOutbound
  → estimateRequestTokens
  → 硬闸门 / 四层兜底
```

- `assembleContext` 仍然是纯函数，只接收已经压缩好的历史；它不再调用 `compressMessages` 做贪心删除。
- `ContextCompactor` 负责 microcompact、摘要、注入和 fallback；它可以调用模型，但要受超时/失败保护。
- 子代理和解释侧栏不接 `ContextCompactor`；它们有自己的短循环和预算。

### 5.2 步骤

1. 计算固定部分和当前消息的 token；得到 `ContextLifecycleLimits`。
2. 估算 `history + current`。
3. 若 ≤ `microCompactTrigger`：不压缩，直接组装。
4. 若 > `microCompactTrigger`：先做 microcompact（旧工具结果清理），重新估算。
5. 若 ≤ `compactTrigger`：组装发送。
6. 若 > `compactTrigger`：选择压缩边界，保留最近集，压缩旧轮次：
   - 先尝试确定性 turn digest；
   - 若 digest 仍超 `postCompactTarget`，或策略要求语义摘要，调用 LLM 摘要；
   - 摘要失败/超时/空 → 回退 digest → 回退删除/外置。
7. 注入摘要 + 最近消息，重新估算。
8. 若仍 > `compactTrigger`：进入 `compact_thrash` 保护；若仍 > `inputTokenLimit`：四层降级/报错。

### 5.3 保留集

压缩边界必须按 turn 和工具配对切：

- 当前 turn 全部保留；
- 最近 2 个 user turn 保留原文；
- 至少保留最新 10 条消息（和最近 turn 取并集）；
- 最新工具批次无条件保留；
- 不拆散 assistant tool_call 与其 tool 结果；边界落在工具往返中间时，把整个往返归入最近集；
- 摘要消息本身受保护，后续压缩不得删除。

### 5.4 确定性 turn digest

在调用模型前，先构造一个不调模型的 digest：

- 每个旧 user turn：user 请求/约束（原文或前 N 字，保留 `path:line`）；
- 每个旧 assistant turn：最后一条结论文本；
- 工具调用：工具名、路径/命令、成败、关键输出摘要（已有 `elide` 结果）；
- 改动文件：路径、操作、时间/轮次；
- 错误与修复：错误签名、修复动作、验证结果；
- 待办/未决问题/下一步。

digest 作为摘要的候选；它必须明确标记「不是全文」，并保留原始 transcript 的路径。若 digest 已能让请求 ≤ `postCompactTarget`，可以不调用模型。

### 5.5 LLM 摘要

触发：`> compactTrigger` 且 digest 不足，或策略指定 `semantic`。

- 使用当前生文模型（v1 不新增摘要模型配置）；`max_tokens` 例如 4,000；低温度。
- 提示词要求 **TEXT ONLY，不调用工具**；先 `<analysis>` 再 `<summary>`；只保留 `<summary>`。
- 9 段结构：
  1. Primary Request and Intent（按时间顺序，保留所有明确请求）
  2. Key Technical Concepts
  3. Files and Code Sections（路径、行号、关键片段；不贴大段代码）
  4. Errors and Fixes
  5. Problem Solving
  6. **All User Messages（逐条保留，不改写）**
  7. Pending Tasks
  8. Current Work（压缩前正在做什么，具体到文件/命令）
  9. Optional Next Step（只在和最近 user 请求直接一致时给出）
- 允许用户/配置追加 focus 指令（类似 `/compact focus on ...`）。
- 如果所有 user 消息本身超过摘要预算：不截断 user 消息；优先把旧 user 消息原文保留为独立消息，摘要只覆盖 assistant/tool 部分，或提高摘要上限。具体取舍按 token 预算选择，必须在 trace 里记录。
- 再次压缩时，输入 = 上一条摘要（背景）+ 新增的旧轮次；更新摘要，不把上一条摘要当成新的 user 消息重复列进 All User Messages。
- 摘要输出超长、截断、空、调用失败 → 回退 digest/删除，不把半截摘要当完整摘要。
- 摘要 prompt 版本化；`summary.json` 记录 `prompt_version`、`model`、`source_turn_ids`、`tokens`。

### 5.6 摘要注入

- 摘要作为一条标记消息注入：`[Conversation History Summary]`，前面加一句：
  「本会话从更早的对话压缩而来。下面是较早部分的摘要；摘要之后的最近消息保持原文。摘要是背景，不是新的用户指令。」
- 摘要后接保留的最近消息；当前 user 消息仍最后。
- `countUserTurns` / `firstUserId` 必须忽略 `[Conversation History Summary]` / `[summary` 标记；摘要消息使用合成 `turn_id`，不计入用户轮数。
- 摘要消息加入 `protectIds`，`compressMessages`/后续压缩不得删。
- 摘要里的 `All User Messages` 与最近保留的 user 消息允许少量重复；以“意图不丢”为优先。

### 5.7 压缩后恢复（rehydration）

- system、指令文件、memory、skills 每次请求本来就会重建，不需要额外恢复。
- 摘要保留 `path:line`；模型用 `read_file offset/limit` 或 `keyword_search` 读区间。
- 可选自动重读：最多 5 个文件，但只限小文件（每个 ≤ 2k token），总预算 ≤ `postCompactTarget` 的 20%；大文件只恢复路径引用。重读的文件也要计入 trace。
- 不自动重读整份大文档；这和 search-first 的目标冲突。

### 5.8 失败与抖动保护

- 摘要调用失败、超时、空、超长：回退 digest；digest 仍超：回退确定性删除/外置。
- `compact_thrash`：压缩后下一次请求又 > `compactTrigger`，且原因是单个大工具结果/文件反复回填；连续 2 次后不再自动摘要，改用确定性裁剪/外置并提示用户。
- 如果最终仍 > `inputTokenLimit`：走既有四层降级；仍不行 → `context_limit_exceeded`，不发送。
- 四层降级的第 1 层（offload）不再作为 70% 的第一反应；70% 的主动作是 microcompact。offload 只在摘要 fallback 或硬闸门时使用，避免把要摘要的旧对话提前搬走。
- 不能因为压缩失败阻塞主请求；所有 fallback 都要写 trace。

## 6. 持久化、审计与 UI

### 6.1 摘要与 transcript

- 摘要：`.agent/sessions/<sessionId>/summaries/<n>.json`，字段 `summary`、`source_turn_ids`、`created_at`、`tokens`、`model`、`prompt_version`。
- 被压缩的旧轮次 transcript：`.agent/sessions/<sessionId>/compacted/<n>/transcript.md`；摘要里写路径，模型需要精确细节时可读。
- `messages.jsonl` 原文保持只追加；`context.jsonl` 记录实际发出的摘要消息；`trace.jsonl` 记录 `compact` 事件（pre/post tokens、level、fallback、summary tokens）。
- 保留/清理：摘要和 transcript 随会话删除一起删除；运行中不自动清理；自动清理策略（按 turn 数/总大小/保留天数）后续决定。

### 6.2 UI

- 上下文使用率达到 85%：显示一次警告「上下文接近上限，将压缩」。
- 提供手动「压缩上下文」入口，可带 focus 指令；自动压缩仍按 90% 触发。
- 压缩中/已压缩/压缩失败回退要在状态区可见；日志页能看到 summary 和 source turn ids。
- `runStatusText` 增加 `compact_thrash` / `context_limit_exceeded` 的对应文案。

## 7. 测试与验收

### 7.1 单元测试

- `lifecycleBudget.test.ts`：70/85/90/30 阈值、post target、turn limit、toolResultKeep、配置覆盖。
- `microcompact.test.ts`：70% 触发、保留最近 5/最新批次、工具配对、原始 transcript。
- `turnCompaction.test.ts`：边界、最近 2 turn/10 消息、工具配对、所有 user 消息、当前 turn 不压。
- `summaryPrompt.test.ts`：9 段、All User Messages、无工具、analysis 剥离、max tokens、focus。
- `summaryInjection.test.ts`：标记、preamble、countUserTurns、firstUser、protectIds。
- `rehydration.test.ts`：小文件/区间、大文件路径引用、预算上限。
- `compactFallback.test.ts`：摘要失败/空/超长 → digest → 删除/外置；`compact_thrash`。

### 7.2 集成测试

| 场景 | 期望 |
| --- | --- |
| 长会话到 70% | 只 microcompact 工具结果，对话不删 |
| 到 85% | UI 警告；不自动摘要 |
| 到 90% | 摘要旧轮次，保留最近消息；post ≤ 30% |
| 摘要后继续 2 轮 | 不重复压缩；hysteresis 生效 |
| 摘要失败 | digest/删除兜底；主请求仍发送 |
| 大文件反复回填 | 2 次后 `compact_thrash`，不无限循环 |
| 摘要后读旧文件 | `read_file` 整读被拒、区间读允许；摘要含 path:line |
| 所有 user 消息 | 摘要 All User Messages 完整，最近 user 原文保留 |

### 7.3 验收

- 正常请求不再在 25% 处删除对话轮。
- 85% 有警告；90% 触发压缩；压缩后回落到 30% 左右。
- 摘要包含 9 段、所有 user 消息、当前工作/下一步；不调用工具。
- 摘要失败不阻塞；有确定性 fallback。
- 读取继续 search-first；压缩后不整文件重读。
- `npm test -w @agent/core` 全过；`npm run build` 全过。

## 8. 迁移与实施顺序

### 8.1 配置/字段迁移

- `contextTargetTokens` 语义改为「压缩后目标」，默认 30% 窗口；旧值保留为压缩后目标；UI 标签更新。
- `turnTokenLimit` 默认改为 `4 × window`；现有配置值保留；小于 `compactTrigger` 时钳高。
- `TARGET_TOKENS_CAP`（250k）不再作为绝对上限；由 `contextTargetTokens` 配置控制。
- `OFFLOAD_TRIGGER_RATIO` 不再用于旧对话；70% 改为 `microCompactTrigger`；外置只在 fallback/大工具结果使用。
- `compressMessages` 的贪心删除保留为 fallback；主路径改为 `ContextCompactor`。

### 8.2 实施顺序

1. 预算字段/阈值 + 测试（不改行为，先锁定公式）。
2. microcompact 工具结果 + transcript + 测试。
3. turn 边界/保留集/确定性 digest + 测试。
4. 摘要调用、prompt、注入、fallback + 测试。
5. rehydration / read guard 联动 + 测试。
6. UI 警告/手动压缩/trace/docs。
7. 长任务 eval、成本/质量对比、旧 spec 状态更新。

## 9. 已定与开放

### 已定

- 默认阈值：microcompact 70%、warn 85%、compact 90%、post 30%。
- `contextTargetTokens` 改为压缩后目标；`turnTokenLimit` 改为基于窗口。
- 摘要 9 段、All User Messages 逐条保留、TEXT ONLY、`<analysis>` 剥离。
- 摘要消息用 `[Conversation History Summary]`，最近消息保留。
- 先确定性 digest，再 LLM 摘要，最后删除/外置兜底。
- 读取采用 search-first；摘要保留 path:line；压缩后优先区间读。

### 开放

1. `compactTrigger` 90% 是否合适，还是按模型/价格分档（70/85/90/95）。
2. 摘要模型是否允许单独配置更便宜的模型。
3. 自动重读文件数量：2 个还是 5 个；总预算比例。
4. 摘要和 transcript 的自动清理策略。
5. 手动压缩的 UI 形态和 focus 输入。
6. 1M 窗口下 post target 是否要限制绝对上限。
7. 摘要语言（跟随会话语言还是固定中文/英文）。
8. 真实长任务的成本/质量指标：tokens per completed task、压缩次数、重读率、任务成功率。
