# Token 上下文引擎设计

日期：2026-11-30

> **状态：已归档。** 终局设计见 [Agent 上下文与工具总体设计](../2026-11-30-agent-context-and-tooling-master-design.md)。这是替换旧字符预算引擎的历史规格，不是兼容层。现行行为以 [架构与运行机制](../../../architecture.md#上下文怎么装) 与代码为准；旧字符预算路径已删除。本文不再作为实现依据。

## 目录

- **Part A：Token 引擎**（第 1–16 节）
- **Part B：读取护栏与交接策略**

## 0. 文档关系

- `docs/context-and-tool-limits.md`（本地，不入库）是设计背景：现有行为、张力、四层降级和推导。本文件是**规范性实现规格**，行为、接口、集成、测试和验收以本文件为准。
- 读取护栏是本引擎的下游模块，见本文件 Part B。它依赖 Part A 定义的 `toolResultKeepTokens` 和 `estimateTextTokens`。
- 本文件可提交到 GitHub；limit 文档继续留在本地，不随本文件提交。
- **换引擎，不是加零件。** 不保留 `contextCharLimit` / `keepChars` / `TURN_RESULT_SHARE` / `messageWireChars` / `requestApproxChars` 字符预算路径，也不维护双引擎。

## 1. 问题与目标

### 问题

旧引擎用字符数近似上下文窗口：

- 字符/token 比例随中英文、代码、JSON 变化，1M 窗口下误差可达数倍。
- `contextCharLimit` 不知道模型真实窗口，也不是发送前的硬上限。
- 最新一批工具结果无条件保护，整批可以超过窗口；超了只能等服务商 400。
- 轮级成本没有上限：每一步重发完整上下文，`maxSteps` 只数步数，不数 token。

### 目标

1. 用 token 估算建立**单次请求的输入硬上限** `inputTokenLimit`，发送前拦截。
2. 用**软目标** `contextTargetTokens` 控制成本，1M 窗口不追求塞满。
3. 用 `usage.prompt_tokens` 校准估算，保持任意 OpenAI 兼容端点可移植，不引入 tokenizer。
4. 用**轮上限** `turnTokenLimit` 控制整轮累计成本。
5. 超限时先走四层降级，只有无法构造请求才停。
6. 删除旧字符预算路径，一次迁移，不并存。

## 2. 非目标

- 不引入精确 tokenizer；不保证估算值与服务商完全一致。
- 不做 RAG / 向量索引 / 自动摘要管线。
- 不保证长上下文推理质量；窗口变大不等于模型能同等利用。
- 不假设端点支持 prompt caching。
- 不改变工具级 `maxReadChars` / `maxToolOutputChars` / `MAX_WRITE_CHARS`：它们约束单次 IO、文件大小和 UI，不是上下文窗口。
- 不保留旧字符预算的兼容回退。
- 不把子代理或解释侧栏的内部调用计入父会话的 `turnTokensUsed`。
- 记忆提取（`memory/extractor.ts`）和自动标题（`session/autoTitle.ts`）的辅助调用不在本引擎范围内：它们有自己的小输入上限，不发送 `max_tokens`，不计入轮上限。

## 3. 设计原则

| 原则 | 决定 |
| --- | --- |
| 单一引擎 | 上下文预算只按 token；字符只用于工具载荷和少量内容整形阈值 |
| 保守估算 | 估算只允许调大，不允许调小；`calibrationFactor` 下限 1.0 |
| 发送前硬闸门 | 估算超过 `inputTokenLimit` 不发请求，本地降级或报错 |
| 目标 ≠ 上限 | `contextTargetTokens` 远低于窗口；硬上限只用于安全 |
| 一次迁移 | 旧字段删除；没有窗口就阻止发送，不静默回退 |
| 可观测 | 每次请求记录估算分解、校准系数和实际 usage |

## 4. 配置与解析

### 4.1 `StoredModel` 字段

| 字段 | 必填 | 缺省 / 校验 |
| --- | --- | --- |
| `contextWindowTokens` | 是（文本模型） | 预设 32k / 128k / 200k / 1M；缺失或小于 `MIN_CONTEXT_WINDOW_TOKENS` → 该模型不可发送 |
| `maxOutputTokens` | 否 | 派生；见 5.1。新建模型写入显式 `8000`，之后可清空回到派生 |
| `contextTargetTokens` | 否 | 派生；见 5.1。可覆盖，但不写回存储 |
| `turnTokenLimit` | 否 | 派生；见 5.1。可覆盖，但不写回存储 |

- **存储层保留 `undefined`**，不把派生值写进 `StoredModel`；每次请求重新派生。
- 新建文本模型写入 `contextWindowTokens = 128000` 和 `maxOutputTokens = 8000` 作为显式值；用户可以把 `maxOutputTokens` 清空，回到 5.1 的派生值。
- 非文本模型（生图 / 生视频 / TTS / ASR）不需要窗口；它们不经过本引擎。

### 4.2 `AgentConfig`

`AgentConfig` 是运行时快照，保留可选性：

```ts
interface AgentConfig {
  // ...existing fields
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  contextTargetTokens?: number;
  turnTokenLimit?: number;
}
```

- `toAgentConfig` 不填默认窗口；没有就是 `undefined`。
- `DEFAULT_AGENT_CONFIG` 不包含 `contextWindowTokens`，避免把旧配置静默变成可发送。
- 主会话、解释侧栏、子代理在发送前调用 `resolveTokenLimits`；不合法就阻止发送。

### 4.3 解析结果与发送门

```ts
export type TokenResolution =
  | { ok: true; limits: TokenLimits }
  | { ok: false; code: "window_missing" | "window_invalid" | "output_invalid"; message: string };

export function resolveTokenLimits(input: {
  model: Pick<
    AgentConfig,
    "contextWindowTokens" | "maxOutputTokens" | "contextTargetTokens" | "turnTokenLimit"
  >;
  fixed: {
    systemTokens: number;
    toolSchemaTokens: number;
    mediaTokenEstimate: number;
    currentMessageTokens: number;
  };
  mode: BudgetMode;
}): TokenResolution;
```

- `runModelLoop` 在任何模型请求前解析；`!ok` 时持久化一条 assistant 通知，`emit` error（code 用解析结果的 code），`done.reason = "error"`；不发送。
- 模型页也用同一校验阻止保存/发送；运行时是最终权威。
- 图片 / 视频 / TTS 路径不调用解析。

### 4.4 配置迁移与重建

- `StoredConfig` 删除 `contextCharLimit`；`normalizeStoredConfig` 在读取时显式删除该 key，`saveStoredConfig` 不再写回。
- `readModelEntry` / `cleanModel` 必须包含四个新字段，否则旧值会在重载时丢失。
- 应用侧 `saveModel`（`packages/app/src/renderer/models.ts`）重建条目时必须带上四个新字段。
- `agentConfigKey`（`packages/app/electron/main.ts`）把 `contextCharLimit` 换成四个新字段；否则修改窗口不会重建 runtime。
- 旧 trace 的 `approx_chars` 只读；新请求只写 token 字段。

## 5. 预算解析

新增 `context/tokenBudget.ts`。

```ts
export interface TokenLimits {
  contextWindowTokens: number;
  maxOutputTokens: number;
  activeOutputTokens: number;
  windowSafetyTokens: number;
  inputTokenLimit: number;
  contextTargetTokens: number;
  turnTokenLimit: number;
  offloadTriggerTokens: number;
  historyTokenLimit: number;
  toolResultKeepTokens: number;
}

export type BudgetMode = "normal" | "minimal";
```

### 5.1 公式

```text
maxOutputTokens = 配置值
                ?? min(OUTPUT_TOKEN_FALLBACK_MAX,
                       max(MIN_OUTPUT_TOKENS, floor(contextWindowTokens × OUTPUT_TOKEN_FALLBACK_RATIO)))

activeOutputTokens  = normal ? maxOutputTokens
                            : min(maxOutputTokens, MINIMAL_OUTPUT_TOKENS)
windowSafetyTokens  = max(WINDOW_SAFETY_MIN_TOKENS, floor(contextWindowTokens × WINDOW_SAFETY_RATIO))
inputTokenLimit     = max(0, contextWindowTokens - activeOutputTokens - windowSafetyTokens)
offloadTriggerTokens = floor(inputTokenLimit × OFFLOAD_TRIGGER_RATIO)

contextTargetTokens = min(配置值 ?? floor(contextWindowTokens × TARGET_WINDOW_RATIO),
                          TARGET_TOKENS_CAP,
                          inputTokenLimit)

historyTokenLimit   = max(0, contextTargetTokens
                        - systemTokens - toolSchemaTokens
                        - mediaTokenEstimate - currentMessageTokens
                        - HISTORY_TOKEN_MARGIN)

toolResultKeepTokens = floor(historyTokenLimit × TOOL_RESULT_KEEP_RATIO)
turnTokenLimit      = 配置值 ?? TURN_LIMIT_MULTIPLIER × contextTargetTokens
```

### 5.2 校验

- `contextWindowTokens >= MIN_CONTEXT_WINDOW_TOKENS`；否则 `window_invalid`。
- `maxOutputTokens >= MIN_OUTPUT_TOKENS` 且 `< contextWindowTokens`；否则 `output_invalid`。
- `contextTargetTokens > 0`；钳到 `inputTokenLimit`；如果 `inputTokenLimit === 0` → `window_invalid`（固定部分已超过窗口，无法发送）。
- `turnTokenLimit >= contextTargetTokens`；否则钳高或报配置错误。
- 预设使用十进制：32,000 / 128,000 / 200,000 / 1,000,000。
- 新建模型：窗口 128,000、输出 8,000 是显式值；旧模型没有输出值时按公式派生（128k 窗口 → 6,400）。

## 6. 估算器

新增 `context/tokenBudget.ts` 的估算部分。

```ts
export interface TokenBreakdown {
  systemTokens: number;
  toolSchemaTokens: number;
  mediaTokenEstimate: number;
  currentMessageTokens: number;
  historyTokens: number;
  rawRequestTokens: number;
  requestTokenEstimate: number;
  calibrationFactor: number;
  estimateSafetyFactor: number;
}

export function estimateTextTokens(text: string): number;
export function estimateJsonTokens(json: string): number;

/** 原始 Message：content 字符串 + tool_call 参数 + 消息开销。用于组装/压缩。 */
export function messageTokenCost(message: Message): number;

/** 出站 AssembledMessage：只数 text part + tool_call 参数；忽略 image_url/video_url 的 data URL。 */
export function outboundMessageTokens(message: AssembledMessage): number;

export interface EstimateRequestInput {
  /** messages[0] 必须是 system；其余是 history + currentUser。 */
  messages: readonly AssembledMessage[];
  toolsWire: readonly WireTool[];
  media: { images: number; videos: number };
  calibrationFactor: number;
}

export function estimateRequestTokens(input: EstimateRequestInput): TokenBreakdown;
```

权重：

| 内容 | 估算 |
| --- | --- |
| ASCII 字母 / 数字 | `ASCII_CHARS_PER_TOKEN = 4` 字符 / token |
| CJK 及其它非 ASCII | `CJK_CHARS_PER_TOKEN = 1` 字符 / token |
| 其它非 ASCII | `OTHER_CHARS_PER_TOKEN = 2` 字符 / token |
| JSON（tool_calls 参数、工具 schema） | `JSON_CHARS_PER_TOKEN = 3` 字符 / token |
| 每条消息固定开销 | `MESSAGE_OVERHEAD_TOKENS = 4` |
| 图片 | `IMAGE_TOKEN_ESTIMATE = 2000 / 张` |
| 视频 | `VIDEO_TOKEN_ESTIMATE = 50000 / 个` |

计算：

```text
systemTokens        = estimateTextTokens(textOf(messages[0]))
toolSchemaTokens    = estimateJsonTokens(JSON.stringify(toolsWire))
mediaTokenEstimate  = images × IMAGE_TOKEN_ESTIMATE + videos × VIDEO_TOKEN_ESTIMATE
currentMessageTokens = outboundMessageTokens(messages[last])
historyTokens       = Σ outboundMessageTokens(messages[1..last-1])
rawRequestTokens    = systemTokens + toolSchemaTokens + mediaTokenEstimate
                    + currentMessageTokens + historyTokens
requestTokenEstimate = rawRequestTokens × calibrationFactor × ESTIMATE_SAFETY_FACTOR
```

- 按 code point 计数，避免切开代理对。
- `estimateTextTokens` 按内容 hash 缓存；工具 schema 按 `toolsFingerprint().sha256` 缓存。
- `toolsWire` 用 `toolsFingerprint` 产出的 wire 形状，和实际请求完全一致。

### 6.1 两遍估算

组装前需要先知道固定部分大小，才能算 `historyTokenLimit`：

```text
第一遍（组装前）：
  systemContent = buildSystemContent(opts)      // 从 assemble.ts 导出
  toolsWire     = toolsFingerprint(tools).tools
  systemTokens / toolSchemaTokens / mediaTokenEstimate / currentMessageTokens
  → resolveTokenLimits(..., fixed) → historyTokenLimit / toolResultKeepTokens
  → assembleContext(... limits ...)
第二遍（prepareOutbound 后）：
  estimateRequestTokens(prepared.messages, toolsWire, actual media counts, calibrationFactor)
  → 硬闸门 / 四层降级
```

- `buildSystemContent` 必须导出，`assembleContext` 内部也调用它，保证两遍用的是同一个 system 字符串。
- `actual media counts` 来自 `prepareOutbound` 的 `sentImages` / 视频数；data URL 不计入文本 token。
- 第一遍的 `currentMessageTokens` 用原始 `Message`；第二遍用出站 `AssembledMessage`。第二遍是硬闸门的权威值。
- `historyTokenLimit` 用第一遍的固定部分；如果第二遍因为媒体说明文字变化导致超出，交给硬闸门/降级。

## 7. 校准

新增 `context/tokenCalibration.ts`。

```ts
export interface CalibrationEntry {
  factor: number;
  samples: number;
  updatedAt: string;
}

export interface CalibrationStore {
  /** 同步读内存缓存；缺失/损坏返回 1.0。 */
  factorFor(baseUrl: string, model: string): number;
  /** 异步、尽力而为；调用方不 await，避免阻塞发送。 */
  update(baseUrl: string, model: string, actualPromptTokens: number, rawRequestTokens: number): void;
}
```

- 文件：agent home 下的 `token-calibration.json`，独立于 `config.json`。
- key：`baseUrl + "|" + model`。
- 格式：

```json
{
  "version": 1,
  "models": {
    "https://api.example.com/v1|model-name": {
      "factor": 1.2,
      "samples": 5,
      "updatedAt": "2026-11-30T00:00:00.000Z"
    }
  }
}
```

- 启动时读入内存缓存；`factorFor` 同步。
- `update` 使用 `store/fileLock.ts` 的锁，`waitMs: 0`；拿不到锁直接跳过，不阻塞发送。
- 第一个样本：`factor = clamp(ratio, CALIBRATION_MIN, CALIBRATION_MAX)`；之后 `factor = clamp(EWMA(factor, ratio, EWMA_ALPHA), ...)`。
- 只允许 factor ≥ 1.0；估算偏高时不缩小。
- 缺失/损坏/无 usage：factor 保持 1.0 或上次值；trace 标记 `calibrated: false`。

## 8. 组装集成

`assembleContext` 的 `contextCharLimit` 改为 token 预算：

```ts
export interface AssembleTokenBudget {
  contextTargetTokens: number;
  historyTokenLimit: number;
  toolResultKeepTokens: number;
}
```

- `buildSystemContent` 导出；`assembleContext` 用它拼 system。
- `currentTurnKeepIds(messages, toolResultKeepTokens)`：累加 `messageTokenCost(message)`（工具结果用 `estimateTextTokens(content)`），不再用 `.length`。
- `elideStaleToolResults`：过期批量结果的省略阈值和摘要上限仍是**内容整形阈值**，继续用字符（500 / 600）；它们不参与窗口计算。
- `compressMessages(messages, { tokenLimit: historyTokenLimit, protectIds, retention? })`：
  - `messageTokenCost` 取代 `messageWireChars`。
  - 先整轮删、再逐条删；仍不切正文；第一条真实用户消息和受保护消息不删。
  - 只剩受保护消息仍超 `historyTokenLimit` 时允许发送（软目标），交给硬闸门。
- `requestApproxChars` 删除；`requestTokenEstimate` 取代。
- `RetentionSink` 以可选参数接入；子代理和解释侧栏不传。

### 8.1 字符保留项

以下仍是字符口径，因为它们是**内容整形**或**工具载荷**，不是上下文预算：

- `TOOL_ARG_OMIT_THRESHOLD = 500`：写参数省略阈值。
- `OMITTED_RESULT_MAX = 600`：摘要存根长度。
- `maxReadChars` / `maxToolOutputChars` / `MAX_WRITE_CHARS`：单次工具载荷、IO、UI。

引擎预算里不再出现 `contextCharLimit`、`keepChars`、`TURN_RESULT_SHARE`、`messageWireChars`、`requestApproxChars`。

## 9. 四层降级

### 9.1 判定与顺序

```text
assemble → prepareOutbound → estimateRequestTokens
→ estimate ≤ offloadTriggerTokens ? 发送
→ 第 1 层：主动外置
→ 第 2a 层：内容降级
→ 第 2b 层：最小请求
→ 第 2c 层：无工具请求
→ 仍 > inputTokenLimit → S1（不发送）
```

每一层重新估算；≤ `inputTokenLimit` 就发送。`contextTargetTokens` 是软目标，不要求降到它。

### 9.2 接口

新增 `context/degrade.ts`、`context/offload.ts`、`context/minimalPrompt.ts`。

```ts
export type DegradeLevel = "normal" | "offload" | "content" | "minimal" | "no-tools" | "blocked";

export interface DegradeInput {
  sessionId: string;
  turnId: string;
  requestId: string;
  workspacePath: string;
  /** 原始消息，保留 message.id / turn_id / created_at，用于 manifest / transcript。 */
  rawMessages: readonly Message[];
  /** prepareOutbound 之后的出站副本。 */
  prepared: {
    messages: AssembledMessage[];
    sentImages: SentImage[][];
    media: { images: number; videos: number };
  };
  tools: ToolDefinition[];
  toolsWire: WireTool[];
  model: StoredModel;
  limits: TokenLimits;
  calibrationFactor: number;
  retention?: RetentionSink;
}

export type DegradeResult =
  | {
      kind: "send";
      messages: AssembledMessage[];
      tools: ToolDefinition[];
      system: string;
      level: DegradeLevel;
      breakdown: TokenBreakdown;
      sentImages: SentImage[][];
      media: { images: number; videos: number };
    }
  | { kind: "blocked"; breakdown: TokenBreakdown; level: "blocked"; reason: string };

export async function runFourLayerDegradation(input: DegradeInput): Promise<DegradeResult>;
```

- 每次降级后重新计算 `estimateRequestTokens`；最小模式用 `resolveTokenLimits(..., "minimal")` 重算 `inputTokenLimit`。
- `DegradeResult.send` 带上 `sentImages` / `media`，`context.jsonl` 和审计仍能对齐。

### 9.3 第 1 层：主动外置

- 触发：`requestTokenEstimate > offloadTriggerTokens`。
- 外置：较早历史消息、大的旧工具结果、旧 assistant 正文。
- 目录：`.agent/sessions/<sessionId>/overflow/<turnId>/<requestId>/`。
- 文件：
  - `manifest.md`：文件、message id、行号范围、字符/字节数、读取建议。
  - `transcript.txt`：按 role / 时间排列的纯文本会话。
  - `results/<callId>.txt`：大工具结果原文。
  - `current-message.txt`：当前消息过长时按行/段分片。
- 出站副本：被外置的消息不再逐条发送；system 末尾加清单说明。
- 保留：第一条用户消息摘录、最近 `OFFLOAD_KEEP_RECENT_MESSAGES` 条消息、最新一批结果、当前消息。
- 外置后重估；≤ `inputTokenLimit` 发送；否则进 2a。
- 外置成功时调用 `retention.onOffloaded`。

### 9.4 第 2a 层：内容降级

| 子步 | 动作 |
| --- | --- |
| 2a-1 | 本轮非最新一批的保留结果从旧到新换成 ≤600 字摘要 |
| 2a-2 | 最新一批从大到小换成 ≤600 字摘要，附「超出窗口，已强制摘要」 |
| 2a-3 | 最新一批换成一行存根（工具名 + 路径/命令 + 原文字数） |

每步重估；≤ `inputTokenLimit` 发送。被强制的 `read_file` 结果调用 `retention.onForcedSummary`，把台账标成 `summarized`。

### 9.5 第 2b 层：最小请求

- 外置全部历史、最新结果、当前用户消息、媒体路径。
- system 换成 `context/minimalPrompt.ts` 的最小提示：
  - 核心行为规则；
  - 「上下文已进入最小模式；完整内容在清单路径；需要时用 read_file / keyword_search 读取」；
  - 「无法完成时明确说明缺什么，不要编造」。
- tools 只保 `read_file`、`keyword_search`、`list_dir`、`write_file`、`str_replace`；先砍 MCP，再砍非必需内置工具；砍掉的工具写进 system。
- 消息：任务摘录（第一条 user 前几百字 + 路径）、最近一条 assistant 状态、当前消息摘录或路径、清单。
- `activeOutputTokens = min(maxOutputTokens, MINIMAL_OUTPUT_TOKENS)`，重算 `inputTokenLimit`。
- 重估；≤ `inputTokenLimit` 发送。

### 9.6 第 2c 层：无工具请求

- 去掉 tools schema，只发最小 system + 任务摘录 + 清单 + 当前消息摘要。
- `activeOutputTokens` 保持 `min(maxOutputTokens, MINIMAL_OUTPUT_TOKENS)`。
- 模型只能说话；它可以说明需要哪些能力，或宣告无法完成。
- 重估；≤ `inputTokenLimit` 发送。

### 9.7 第 3 层：无法构造请求

- 条件：2c 仍 > `inputTokenLimit`。
- 不调用 `chatStream`，不产生 `llm_request`，不写 `context.jsonl`。
- 写 `context_limit_exceeded` trace：估算分解、`inputTokenLimit`、走到了哪一层、最大固定部分。
- 持久化 assistant 通知，说明「无法构造请求」，不是「任务失败」。
- `emit` error，`code: "context_limit_exceeded"`；`done.reason = "context_limit_exceeded"`；UI 恢复卡片给出：调大窗口、去掉附件、减少技能/MCP 工具、缩短当前消息、新建会话。
- 错误里指出最大的固定部分：system、tools schema、media、currentMessage、第一条 user。

## 10. 发送与轮上限

### 10.1 发送前

1. 组装 → `prepareOutbound`。
2. 第二遍估算（6.1）。
3. 若 > `inputTokenLimit`，调用 `runFourLayerDegradation`。
4. `blocked` → 9.7。
5. `send` → 写 `context.jsonl` 和 `llm_request` trace，调用 `chatStream`。

`llm_request` detail：

```ts
{
  approx_tokens: requestTokenEstimate,
  raw_request_tokens: rawRequestTokens,
  calibration_factor: number,
  estimate_safety_factor: number,
  input_token_limit: number,
  context_target_tokens: number,
  degrade_level: DegradeLevel,
  breakdown: {
    system_tokens, tool_schema_tokens, media_token_estimate,
    current_message_tokens, history_tokens
  }
}
```

### 10.2 `max_tokens`

- 文本请求总是发送 `max_tokens: activeOutputTokens`（包括派生默认值）。
- `LlmChatRequest` 增加 `maxTokens?: number`；provider 写入请求体。
- 端点 400 且正文提到 `max_tokens` → 去掉该字段重试一次；提到 `stream_options` → 去掉用量重试一次。两种回退合计最多两次，用状态机实现；每次回退写 `llm_warning` trace。
- `LlmStreamChunk` 增加 `{ type: "warning"; message: string }`，由 runtime 记录。
- 生图 / 生视频 / TTS 请求不发送 `max_tokens`。

### 10.3 usage 与校准

- 从流式响应收集 `usage.prompt_tokens` / `completion_tokens`。
- 收到 usage：
  - `void calibrationStore.update(...)`（不 await）。
  - `turnTokensUsed += prompt_tokens + completion_tokens`。
- 没有 usage：
  - factor 不变，trace `calibrated: false`。
  - `turnTokensUsed += requestTokenEstimate + estimateTextTokens(assistantText)`。

### 10.4 轮上限

- 每轮开始 `turnTokensUsed = 0`；按 `turn_id` 重置；续跑轮重新计。
- **发送前预留**：
  ```text
  projected = turnTokensUsed + requestTokenEstimate + activeOutputTokens
  projected > turnTokenLimit → 停止，不发送
  ```
  这避免“已经超过上限还继续发下一次请求”；单次实际 usage 仍可能略超估算，但不会再发下一次。
- 收到 usage 后：
  - `turnTokensUsed >= TURN_WARN_RATIO × turnTokenLimit` 且未提醒 → 发一次可见提醒；写 `turn_token_limit` trace，`action: "warn"`；不持久化 assistant 通知，避免污染会话。
  - `turnTokensUsed >= turnTokenLimit`：
    - 响应没有 tool_calls → 正常 `completed`，不再发请求。
    - 响应有 tool_calls → **不执行**这批工具调用；用 `Cancelled: turn token limit reached` 关闭所有调用；持久化通知；`done.reason = "turn_token_limit"`。
- `RuntimeEvent.done.reason` 增加 `"turn_token_limit"`；`runStatusText` 显示「已停止（轮 token 上限）」。
- 每轮结束把 `turnTokensUsed` 写进 `turn_token_limit` trace 的 `stop` / 轮结 trace。
- 子代理、解释侧栏各自独立计；父会话不累计它们的内部调用。

## 11. 解释侧栏与子代理

- 三者共用 `resolveTokenLimits` / `estimateRequestTokens` / `calibrationStore`。
- 各自有独立 `turnTokensUsed` 和 `turnTokenLimit`。
- 解释侧栏：
  - `ExplainEvent.done.reason` 增加 `"turn_token_limit"`。
  - 75% 提醒、100% 停止，行为与主会话一致；UI 用同样的状态文案。
- 子代理：
  - `runIsolatedSubagent` 在自身预算耗尽时停止，返回 `ToolResult { is_error: true, content: "Subagent stopped: turn token limit reached." }`；父会话把它当成失败回执。
  - 子代理内部 `turnTokensUsed` 写进它的 trace，不进父会话。
- 读取护栏只接在父会话 `AgentRuntime`；子代理和解释侧栏不传 `RetentionSink`。
- 校准文件共享；并发写用锁；拿不到锁跳过。

## 12. 迁移与改动清单

### 12.1 一次性替换

- 删除 `contextCharLimit`、`keepChars`、`TURN_RESULT_SHARE`、`messageWireChars`、`requestApproxChars` 的运行路径。
- `StoredConfig` 删除 `contextCharLimit`；`normalizeStoredConfig` 读取时显式删除该 key，`saveStoredConfig` 不再写回。
- 没有 `contextWindowTokens` 的文本模型：阻止发送，模型页提示「请先配置上下文窗口」；不静默回退。
- 新建文本模型写入窗口 128,000、输出 8,000。
- 工具级 `maxReadChars` / `maxToolOutputChars` / `MAX_WRITE_CHARS` 保留字符；不是兼容回退。

### 12.2 改动清单

| 文件 | 改动 |
| --- | --- |
| `types.ts` | 删除 `contextCharLimit`；`done.reason` 增加 `turn_token_limit` / `context_limit_exceeded` / `read_thrash`；`AgentConfig` 新字段 |
| `config/types.ts` | `StoredModel` 四个字段；`StoredConfig` 删除 `contextCharLimit` |
| `config/loadConfig.ts` | `toAgentConfig` 保留 undefined；`normalizeStoredConfig` 删除旧 key；`readModelEntry` / `cleanModel` 带上新字段 |
| `context/tokenBudget.ts` | 新增：估算、预算解析、缓存 |
| `context/tokenCalibration.ts` | 新增：文件、内存缓存、锁、EWMA |
| `context/assemble.ts` | 导出 `buildSystemContent`；token 预算；`messageTokenCost`；`RetentionSink` |
| `context/compress.ts` | token 成本；删除 `messageWireChars`；可选 `RetentionSink` |
| `context/auditContext.ts` | 删除 `requestApproxChars`；增加 token breakdown |
| `context/degrade.ts` | 新增：2a 内容降级 |
| `context/offload.ts` | 新增：第 1 层、2b、2c |
| `context/minimalPrompt.ts` | 新增：最小 system |
| `context/retentionLedger.ts` | 新增：读取护栏台账 |
| `runtime/readGuard.ts` | 新增：父会话读取护栏 |
| `runtime/readThrash.ts` | 新增：重复读取抖动检测 |
| `runtime/agentRuntime.ts` | 解析、硬闸门、四层、轮上限、usage、trace、读取护栏接入 |
| `runtime/explainRuntime.ts` | 独立轮上限；`ExplainEvent.done.reason` 扩展 |
| `runtime/subagentRun.ts` | 独立轮上限；停止返回错误回执 |
| `provider/types.ts` | `LlmChatRequest.maxTokens`；`LlmStreamChunk.warning` |
| `provider/openaiCompatible.ts` | 发送 `max_tokens`；两种 400 回退状态机 |
| `packages/app/src/renderer/models.ts` | 保存新字段；窗口预设/校验 |
| `packages/app/electron/main.ts` | `agentConfigKey` 换成新字段 |
| `packages/app/src/renderer/main.ts` | `runStatusText` 增加 `turn_token_limit` / `context_limit_exceeded` / `read_thrash` |
| README / docs | 删除旧配置字段；加入新字段 |
| `tools/readFile.ts` | 导出 `READ_FILE_TOOL_NAME`（读取护栏前置） |

## 13. 常量

| 常量 | 默认 | 含义 |
| --- | --- | --- |
| `MIN_CONTEXT_WINDOW_TOKENS` | `4096` | 窗口下限 |
| `MIN_OUTPUT_TOKENS` | `256` | 输出上限下限 |
| `ASCII_CHARS_PER_TOKEN` | `4` | ASCII 估算 |
| `CJK_CHARS_PER_TOKEN` | `1` | CJK 估算 |
| `OTHER_CHARS_PER_TOKEN` | `2` | 其它非 ASCII 估算 |
| `JSON_CHARS_PER_TOKEN` | `3` | JSON 估算 |
| `MESSAGE_OVERHEAD_TOKENS` | `4` | 每条消息开销 |
| `ESTIMATE_SAFETY_FACTOR` | `1.1` | 估算安全乘数 |
| `CALIBRATION_MIN` | `1.0` | 校准下限 |
| `CALIBRATION_MAX` | `3.0` | 校准上限 |
| `EWMA_ALPHA` | `0.3` | 校准滑动平均 |
| `TARGET_WINDOW_RATIO` | `0.25` | 目标占窗口比例 |
| `TARGET_TOKENS_CAP` | `250000` | 目标绝对上限 |
| `TURN_LIMIT_MULTIPLIER` | `4` | 轮上限相对目标 |
| `TURN_WARN_RATIO` | `0.75` | 轮提醒线 |
| `OUTPUT_TOKEN_FALLBACK_RATIO` | `0.05` | 输出缺省比例 |
| `OUTPUT_TOKEN_FALLBACK_MAX` | `32000` | 输出缺省上限 |
| `WINDOW_SAFETY_RATIO` | `0.05` | 窗口安全余量比例 |
| `WINDOW_SAFETY_MIN_TOKENS` | `2000` | 窗口安全余量下限 |
| `TOOL_RESULT_KEEP_RATIO` | `0.5` | 工具结果保留额比例 |
| `OFFLOAD_TRIGGER_RATIO` | `0.7` | 主动外置触发比例 |
| `OFFLOAD_KEEP_RECENT_MESSAGES` | `4` | 外置时保留的最近消息数 |
| `HISTORY_TOKEN_MARGIN` | `100` | 历史预算余量 |
| `MINIMAL_OUTPUT_TOKENS` | `4000` | 最小恢复输出上限 |
| `IMAGE_TOKEN_ESTIMATE` | `2000` | 图片估算 |
| `VIDEO_TOKEN_ESTIMATE` | `50000` | 视频估算 |

## 14. 测试与验收

### 14.1 单元测试

| 文件 | 覆盖 |
| --- | --- |
| `packages/core/tests/tokenBudget.test.ts` | 解析成功/失败、窗口过小、目标钳制、4096 窗口输出下限 256、预设十进制 |
| `packages/core/tests/tokenEstimator.test.ts` | ASCII/CJK/其它/JSON、code point、消息开销、媒体、data URL 不计入、缓存 |
| `packages/core/tests/tokenCalibration.test.ts` | 文件、EWMA、首样本、上下限、缺失/损坏、锁跳过、无 usage |
| `packages/core/tests/tokenAssembly.test.ts` | keep set token、compress token、受保护消息、第一条 user、`buildSystemContent` 一致性 |
| `packages/core/tests/tokenDegrade.test.ts` | 四层顺序、每层重估、S1、外置、最小/无工具、forced summary 更新 retention |
| `packages/core/tests/tokenOffload.test.ts` | manifest/transcript/results、路径可读、保留最近消息 |

### 14.2 集成测试

| 场景 | 期望 |
| --- | --- |
| 1M 窗口正常任务 | 第二遍估算 ≤ `inputTokenLimit`；trace 分解；usage 校准 |
| 128k 窗口 | 目标/硬上限/轮上限按公式；不超 |
| 缺少窗口 | 发送被阻止；`chatStream` 不调用；模型页提示 |
| 固定部分超限 | 2b/2c 后仍超 → S1；`done.reason = "context_limit_exceeded"` |
| 大读取外置 | overflow 文件、清单、模型可读 |
| 最新一批超限 | 2a 摘要/存根；模型收到强制摘要提示 |
| 轮上限 | 发送前预留；75% 提醒；100% 停止；工具批次不执行；跨轮重置 |
| `max_tokens` | 总是出现；400 回退只去掉对应字段；warning trace |
| usage 缺失 | 不校准；turn 用估算；trace 标记 |
| 解释/子代理 | 各自预算；子代理停止返回错误回执；父轮不累计 |
| 旧配置 | `contextCharLimit` 被删除；没有窗口阻止发送 |

### 14.3 验收

- 任何一次发出的请求，`requestTokenEstimate ≤ inputTokenLimit`。
- 达到或超过 `turnTokenLimit` 后不再发下一次请求；单次实际 usage 可能略超估算，但不会继续发送。
- 因上下文超限导致的服务商 400 不再出现。
- 没有字符预算回退；旧字段和代码路径已删除。
- `npm test -w @agent/core` 全过；`docs.test` 配置表/链接检查全过。
- 读取护栏 spec 可以直接依赖 `toolResultKeepTokens` 和 `estimateTextTokens`。

## 15. 实施顺序

1. 配置字段、校验、一次性迁移；删除旧字段；`agentConfigKey` / `readModelEntry` / `cleanModel` / `saveModel`。
2. `tokenBudget.ts`：估算、预算解析、缓存；`buildSystemContent` 导出。
3. `tokenCalibration.ts`：内存缓存、文件、锁、EWMA。
4. 组装换成 token：`currentTurnKeepIds`、`compressMessages`、`requestTokenEstimate`、trace。
5. 发送前硬闸门、`max_tokens`、usage、轮上限、done/UI。
6. 四层降级：`degrade.ts`、`offload.ts`、`minimalPrompt.ts`；forced summary / offload 更新 retention。
7. UI：模型页、轮用量、恢复卡片。
8. 读取护栏（另一个 spec）接在父会话。
9. 文档同步，删除旧字符预算说明。

## 16. Part A 开放问题

1. 媒体 token 估算是否要 per-model 覆盖？当前用常量，宁可估大。
2. 父会话轮上限是否应包含子代理内部调用？当前不包含，按 runtime 独立计。
3. 记忆提取和自动标题是否也要发送 `max_tokens` / 使用校准？当前明确不在范围。
4. 校准文件在 Windows 上的锁行为；拿不到锁跳过是否足够。
5. 外置文件保留上限：按 turn 数还是总大小；当前未定。
6. `max_tokens` 的 400 回退是否需要区分端点；当前按正文包含字段名判断。
7. 阈值（目标比例、轮倍数、外置触发比例）需要真实任务调优。

## Part B：读取护栏与交接策略

本 Part 是引擎的下游模块；Part A 的 `toolResultKeepTokens` 和 `estimateTextTokens` 是它的前提。

### 1. 问题

已有的两项措施继续作为主路径，Part B不替代它们，也不假设它们无效：

1. 过期批量结果换成 ≤600 字摘要，并写明「不是全文，派 explore」。
2. 系统提示要求大读取和多文件调查交给 explore/worker；子代理回执不参与批量省略，可以完整留存。

它们已经能处理大多数重复读取。Part B只处理两个残余模式：

- 同一路径在多步之间反复读取（A→B→A），绕过只拦连续同名调用的 `repeatedRead`。
- 模型把摘要或外置清单误当成全文，在没有事实的地方继续推断。

### 2. 目标与非目标

#### 目标

1. 让运行时知道每个路径在本轮的真实保留状态：全文、区间、摘要、已外置、已改写、没读过。
2. 在「同一路径已经被省略/外置」或「整文件读取次数过多」时拒绝再次整文件读取，并指向 explore、脚本或笔记。
3. 在重复读取形成抖动时，先提醒，再以 `read_thrash` 定向停止本轮。
4. 让模型看到明确的 `[NOT IN CONTEXT]` 标记，不再把摘要当全文。

#### 明确不做

- 不在第一次读取、第一次大文件读取时拦截；现有的「大文件交给 explore」策略保持不变。
- 不改变摘要文本、摘要长度、explore 提示。
- 不新增模型调用。
- 不影响子代理、解释侧栏、`keyword_search`、`list_dir`。
- 不把台账持久化到磁盘；每个 turn 重置。
- 不加入字符预算回退；`toolResultKeepTokens` 是唯一保留额来源。
- 不改变工具级的 `maxReadChars` / `maxToolOutputChars` / `MAX_WRITE_CHARS`；它们约束单次 IO/UI，不是上下文窗口。
- `read_skill` 不在护栏范围内；它有自己的正文上限和 stub 规则。

### 3. 已定行为

#### 3.1 保留台账

每个 turn 维护一张按路径的台账：

| 状态 | 含义 |
| --- | --- |
| `full` | 全文在上下文里 |
| `partial` | 只读过区间，未读全文 |
| `summarized` | 正文已被省略，只剩 ≤600 字摘要 |
| `offloaded` | 全文已外置到文件 |
| `modified` | 本轮自己写过，旧读取作废 |
| `never` | 没读过，或内容已被压缩丢弃 |

更新时机（只处理当前 turn 的 `read_file`）：

- 整文件读取执行完：`estimatedTokens <= toolResultKeepTokens` → `full`；否则 `summarized`（第一次仍返回全文）。
- 区间读取执行完：当前是 `never` / `partial` → `partial`。
- `elideStaleToolResults` 因**过期**省略当前 turn 的成功结果 → `summarized`。
- 因**之后被写过**而省略，或**失败结果**被省略 → 忽略，不改台账。
- 第 1 层或 2b 层外置 → `offloaded`。
- 2a-2 / 2a-3 把当前 turn 的 `read_file` 结果强制换成摘要或存根 → `summarized`。
- `write_file` / `str_replace` 成功 → `modified`，该路径计数清零。
- `compressMessages` 丢弃当前 turn 的 `read_file` 结果 → `never`，该路径计数清零（内容已经不在上下文里，允许重新读）。
- 以前 turn 的省略、失败、外置 → 忽略；新 turn 开始时台账清空。

台账只存在本轮内存，不落盘；trace 里记录状态变化。

#### 3.2 读取护栏

只作用于父会话的 `read_file`，不影响子代理、解释侧栏、`keyword_search`、`list_dir`、`read_skill`。

1. **第一次整文件读取永远放行。** 已有的「大文件交给 explore」策略仍是主路径，护栏不在第一次读取时抢跑。
2. 如果台账是 `summarized` 或 `offloaded`，再发整文件读取 → 拒绝，返回一条工具结果：
   「这个路径的正文已不在上下文里。再读一次也不会留住。请派 explore/worker，或只读小区间并把结论写进笔记。」
3. 同一路径本轮**已执行**的整文件读取达到 `MAX_FULL_READS_PER_PATH_PER_TURN`（默认 2）→ 拒绝，提示同上。
4. 区间读取单独计数，已执行的区间读取超过 `MAX_RANGE_READS_PER_PATH_PER_TURN`（默认 4）或 `MAX_RANGE_READ_CHARS_PER_PATH_PER_TURN`（默认 40000）→ 拒绝。
5. `write_file` / `str_replace` 成功后，路径变为 `modified`，计数和拒绝状态清零；下一次读取放行。
6. A→B→A 按路径累计，不要求连续，因此能抓住交替读取。
7. 拒绝是一条 `is_error: true` 的工具结果，带 `read_guard` code；模型可以改派 explore 或读更小范围。
8. 整文件结果估算超过 `toolResultKeepTokens` 时，第一次仍返回全文，但台账立即标 `summarized`，并在结果末尾加一句「这次全文只在本次响应里可见；后续请派 explore」。这是对现有 explore 策略的对齐，不是新的强制拒绝。

`fullReads` / `rangeReads` 只统计**执行过**的读取；被护栏拒绝、被 `repeatedRead` 抑制、失败但未执行的尝试不进这两个计数，只进抖动尝试计数（见 3.3）。

#### 3.3 抖动检测与定向停止

- 同一路径本轮读取**尝试**达到 `READ_THRASH_WARN_AT`（默认 3），且第一次读取之后没有成功的写入或子代理调用 → 在工具结果或 system 里加一条提醒：「你在重复读同一路径；请派 explore、跑脚本或写笔记。」被护栏拒绝、被 `repeatedRead` 抑制、失败的尝试也计数。
- 尝试达到 `READ_THRASH_STOP_AT`（默认 5）→ 停止本轮，done 原因 `read_thrash`，持久化通知：
  「同一路径已读 5 次且没有进展。已停止本轮。请改用 explore/worker、脚本，或把结论写入文件后继续。」
- 成功的 `write_file` / `str_replace` 清零该路径的抖动计数；成功的 `subagent` 清零**所有路径**的抖动计数（视为策略切换），但不改变 retention 状态、也不清零 `fullReads` / `rangeReads`。
- 这是比 `maxSteps` / `turnLimit` 更精准的停止：只在重复模式上触发，不惩罚正常的多次读取。

#### 3.4 大文件交接

已有策略保持不变：大读取和多文件调查交给 explore/worker；子代理回执不参与批量省略，可以完整留存。Part B不新增「第一次大文件读取就拒绝」的规则，避免和现有策略重复。

护栏只做两件事：

- 整文件结果估算超过 `toolResultKeepTokens` 时，第一次仍返回全文，但台账标 `summarized`，并在结果末尾提示「这次全文只在本次响应里可见；后续请派 explore」。
- 第二次整文件读取才拒绝，提示派 explore。

如果模型已经按现有策略派了 explore，这一节不会触发。

#### 3.5 与现有策略的关系

- 摘要和 explore 交接继续是主路径；Part B不在第一次读取、第一次大文件读取时介入。
- 护栏只在「已省略 / 已外置 / 已重复」之后介入；如果模型按现有策略派了 explore，护栏不会触发。
- 不新增模型调用；不改变摘要文本；不改变子代理回执的保留规则。
- 台账和护栏只影响父会话；子代理的读取仍按它自己的短循环处理。

### 4. 接口

#### 4.1 `context/retentionLedger.ts`

```ts
export type RetentionState =
  | "never"
  | "full"
  | "partial"
  | "summarized"
  | "offloaded"
  | "modified";

export interface ReadTarget {
  path: string;
  skill?: string;
}

export interface PathReadStats {
  fullReads: number;
  rangeReads: number;
  rangeChars: number;
  firstReadStep: number | null;
}

export interface RetentionLedger {
  key(target: ReadTarget): string;
  state(key: string): RetentionState;
  stats(key: string): PathReadStats;

  /** retained=false 时直接标 summarized（结果预计保不住）。 */
  onFullRead(key: string, callId: string, step: number, retained: boolean): void;
  onRangeRead(key: string, callId: string, chars: number, step: number): void;
  onElided(key: string): void;
  onDropped(key: string): void;
  onOffloaded(key: string): void;
  onModified(key: string): void;
  resetTurn(): void;
}
```

路径 key：

- 工作区文件：`workspace:<归一化路径>`；反斜杠转 `/`，去掉开头的 `./`。
- 技能文件：`skill:<技能名>:<归一化相对路径>`。
- 只做字符串归一化，不解析符号链接；护栏是尽力而为，真正解析仍由 `read_file` 完成。

#### 4.2 `runtime/readGuard.ts`

```ts
export interface ReadGuardInput {
  key: string;
  fullRead: boolean;
  step: number;
}

export interface ReadGuardDecision {
  allow: boolean;
  code?: "read_guard";
  note?: string;
  trace: "allow" | "refuse";
}

export interface ReadGuardAfterResult {
  key: string;
  callId: string;
  fullRead: boolean;
  estimatedTokens: number;
  keepTokens: number;
  isError: boolean;
  step: number;
}

export interface ReadGuard {
  beforeRead(input: ReadGuardInput): ReadGuardDecision;
  afterResult(input: ReadGuardAfterResult): { note?: string };
  onProgress(key?: string): void;
  resetTurn(): void;
}
```

`ReadGuard` 持有同一个 `RetentionLedger`：`afterResult` 调用 `ledger.onFullRead(..., retained)` / `ledger.onRangeRead(...)`；`RetentionSink` 的 `onElided` / `onDropped` / `onForcedSummary` / `onOffloaded` 也更新同一个 ledger。guard 自己不再重复声明这些方法。

#### 4.3 `runtime/readThrash.ts`

```ts
export interface ThrashDecision {
  warn?: string;
  stop?: { code: "read_thrash"; note: string };
}

export interface ReadThrashDetector {
  /** 每次尝试读取都调用；被护栏拒绝、被 repeatedRead 抑制的尝试也计数。 */
  beforeRead(input: { key: string; step: number }): ThrashDecision;
  /** key 缺省表示子代理带来的策略切换。 */
  onProgress(key?: string): void;
  resetTurn(): void;
}
```

#### 4.4 `RetentionSink`

`assembleContext` 与 `compressMessages` 增加一个可选的 `retention?: RetentionSink`：

```ts
export type ElisionReason = "stale" | "overwritten" | "error";

export interface RetentionSink {
  onElided(
    toolName: string,
    target: ReadTarget | null,
    callId: string,
    turnId: string,
    reason: ElisionReason,
  ): void;
  onDropped(
    toolName: string,
    target: ReadTarget | null,
    callId: string,
    turnId: string,
  ): void;
  onForcedSummary(
    toolName: string,
    target: ReadTarget | null,
    callId: string,
    turnId: string,
    level: "summary" | "stub",
  ): void;
  onOffloaded(toolName: string, target: ReadTarget | null, turnId: string): void;
}
```

- 只有父会话的 `AgentRuntime` 传这个 sink；`subagentRun` 和 `explainRuntime` 不传。
- sink 内部只处理 `toolName === "read_file"`、`turnId === currentTurnId`、`target !== null` 的事件；其余忽略。
- `onElided` 的 `reason` 由 `elideStaleToolResults` 计算：过期 = `"stale"`，之后被写过 = `"overwritten"`，失败结果 = `"error"`。只有 `"stale"` 会调用 `ledger.onElided`。
- `onDropped` 由 `compressMessages` 丢弃 `read_file` 工具消息时调用。
- `onForcedSummary` 由 2a-2 / 2a-3 强制摘要或存根时调用；当前 turn 的 `read_file` 结果标 `summarized`。
- `onOffloaded` 由第 1 层 / 2b 外置调用。

### 5. 集成点

全部在 `AgentRuntime` 的父会话循环里，`read_file` 工具本身不改。

#### 5.1 turn 生命周期

- `runModelLoop` 开始时：创建 ledger / guard / thrash，`resetTurn()`，记录 `currentTurnId`。
- 本轮结束、取消、出错：`resetTurn()`。
- `RetentionSink` 用 `currentTurnId` 过滤事件；以前 turn 的省略不更新台账。
- `steps` 是 `runModelLoop` 的局部计数，传给 guard/thrash。

#### 5.2 执行 `read_file` 前

顺序固定为：**抖动计数 → 护栏 → `repeatedRead` → 执行**。

1. 从 `tc.function.arguments` 解析 `path`、`skill`、`offset`、`limit`。
2. `fullRead = offset === undefined && limit === undefined`。
3. `key = ledger.key({ path, skill })`。
4. `const thrash = this.readThrash.beforeRead({ key, step })`；它先计数。
5. 如果 `thrash.stop` → 执行 5.3 的停止流程，结束本轮。
6. `const guard = this.readGuard.beforeRead({ key, fullRead, step })`。
7. 如果 `guard.allow === false`：
   - 不调用 `this.tools.execute`。
   - 用 `persistToolOutcome` 持久化一条 `tool` 结果，`is_error: true`，`content` 用拒绝文案。
   - 写 `read_guard` trace，`decision: "refuse"`。
8. 否则执行现有的 `repeatedRead` 检查：
   - 如果是重复读取，保留现有 `REPEATED_READ_CONTENT` 行为，`is_error: false`，不执行。
   - 尝试已经计数；台账不变。
9. 否则执行工具。

`thrash.beforeRead` 返回的 `warn` 附在本次调用的工具结果末尾；如果本次调用被护栏拒绝、被 `repeatedRead` 抑制或执行失败，就附在返回的说明里。`stop` 不走这里，直接进入 5.3。

#### 5.3 `read_thrash` 停止与批次关闭

停止可能发生在顺序读取或并行读组里，规则统一：

1. 不再执行触发停止的调用及其后所有未执行的调用。
2. 对触发调用、当前读组的剩余成员，以及 `toolCalls` 里所有尚未落盘的调用，各写一条合成 `tool` 结果，`is_error: true`，内容为 `read_thrash` 停止文案。
3. 并行读组已经预先写过 `tool_call` trace 的，复用这些 start id，不重复写 start；用 `closeToolCallsWithPersist` 或等价的关闭 helper。
4. 写 `read_thrash` trace，`action: "stop"`。
5. 持久化 assistant 通知；像 `max_steps` 一样 `emit({ type: "text", ... })`，让界面立即画出。
6. `emitDoneAndMaybeTitle(sessionId, turn_id, "read_thrash")`；自动标题照常执行。
7. 如果同一调用同时满足护栏拒绝和抖动停止，**抖动停止优先**；不要再写一条 `read_guard` 拒绝结果。
8. `runReadGroup` 的返回类型扩展为 `"ok" | "stopped" | "storage_failed"`；`runToolBatch` 收到 `"stopped"` 时关闭剩余调用并返回停止。

#### 5.4 并行读取

`runReadGroup` 现在用 `Promise.all` 并发执行一组只读调用。护栏和抖动计数必须在并发之前按模型请求顺序完成：

1. 先按顺序遍历 group，对每个 `read_file` 调用执行 5.2 的 1–8 步。
2. 出现 `thrash.stop` → 按 5.3 关闭整个 group 及 `toolCalls` 里剩余未执行的调用，不执行任何 group 成员；返回 `"stopped"`。
3. 出现 `guard.refuse` → 保存该调用的合成结果，其余允许的调用进入 `Promise.all`。
4. 被 `repeatedRead` 抑制的调用保存现有说明，不执行。
5. 结果仍按模型请求顺序落盘；没有停止时返回 `"ok"`。

不能把护栏检查放进 `Promise.all` 的异步任务内部，否则 A/B/A 的计数和拒绝顺序不确定。

#### 5.5 执行后

- 对每个**实际执行**的 `read_file` 结果（成功或失败）调用：
  ```ts
  const { note } = this.readGuard.afterResult({
    key,
    callId: tc.id,
    fullRead,
    estimatedTokens: estimateTextTokens(result.content),
    keepTokens: this.limits.toolResultKeepTokens,
    isError: result.is_error,
    step,
  });
  if (note) result.content += `\n${note}`;
  ```
- `afterResult` 只在 `isError === false` 时更新台账；`isError === true` 时只记录失败，不改变状态、不增加 `fullReads`/`rangeReads`。
- 读取尝试已经在 `readThrash.beforeRead` 里计数；这里不再重复计数。

#### 5.6 成功写入与子代理

`write_file` / `str_replace` 成功后：

```ts
this.readGuard.onProgress(key);
this.readThrash.onProgress(key);
this.ledger.onModified(key);
```

- 写成功清零该路径的 `fullReads` / `rangeReads` / `rangeChars` / 抖动计数，状态改为 `modified`。

`subagent` 调用成功后：

```ts
this.readGuard.onProgress();   // 不指定 key：只清抖动计数
this.readThrash.onProgress();
```

- 子代理不改变父会话的 retention 状态，也不清零 `fullReads` / `rangeReads`；只把所有路径的抖动计数清零，视为策略切换。

#### 5.7 组装与压缩时

- `assembleContext({ ..., retention: this.retention })`。
- `elideStaleToolResults(messages, keepCalls, retention?)` 在替换 `read_file` 结果时调用 `retention.onElided`，并传入从 `tool_call_arguments` 解析出的 target、`message.turn_id` 和 `reason`。
- `compressMessages(messages, { ..., retention? })` 在丢弃 `read_file` 工具消息时调用 `retention.onDropped`，传入同一组字段。
- `read_skill` 和失败结果不进入台账。
- `context/offload.ts` 落地后调用 `retention.onOffloaded`；在此之前 `onOffloaded` 是 no-op，不写集成测试。

### 6. 行为矩阵与文案

| 台账状态 | 整文件读取 | 区间读取 |
| --- | --- | --- |
| `never` | 允许 | 允许 |
| `full` | `fullReads < MAX_FULL_READS_PER_PATH_PER_TURN` 时允许；否则拒绝 | 允许，受区间预算限制 |
| `partial` | 同上 | 允许，受区间预算限制 |
| `summarized` | 拒绝，提示派 explore | 允许，受区间预算限制 |
| `offloaded` | 拒绝，提示派 explore | 允许，受区间预算限制 |
| `modified` | 允许，计数已清零 | 允许 |

`fullReads` / `rangeReads` 只统计执行过的读取：

- 小文件 A→B→A：A 执行两次（`fullReads=2`）；A、B、A 里的第二次 A 允许；再来一次 A（第 3 次执行尝试）才拒绝。
- 大文件 A→B→A：第一次 A 就标 `summarized`；第二次 A 直接拒绝。

区间预算：

```text
rangeReads < MAX_RANGE_READS_PER_PATH_PER_TURN
rangeChars < MAX_RANGE_READ_CHARS_PER_PATH_PER_TURN
```

拒绝文案（整文件）：

```text
这个路径的正文已不在上下文里。再读一次也不会留住。
请派 explore/worker，或只读小区间并把结论写进笔记。
```

拒绝文案（区间超预算）：

```text
这个路径的区间读取次数/字符数已到本轮上限。
请派 explore/worker，或把已读内容写成笔记后再继续。
```

抖动提醒：

```text
你在重复读同一路径（{path}，第 {n} 次）。
请派 explore、跑脚本，或把结论写进笔记；重复读取不会让内容留在上下文里。
```

抖动停止：

```text
同一路径已读 {n} 次且没有进展。已停止本轮。
请改用 explore/worker、脚本，或把结论写入文件后继续。
```

### 7. 事件与 trace

#### 7.1 `read_guard`

只在拒绝时写，允许的读取不写：

```ts
{
  type: "read_guard";
  turn_id: string;
  detail: {
    path: string;
    skill?: string;
    decision: "refuse";
    reason:
      | "summarized"
      | "offloaded"
      | "full_read_limit"
      | "range_read_limit";
    state: RetentionState;
    full_reads: number;
    range_reads: number;
    range_chars: number;
  };
}
```

#### 7.2 `read_thrash`

警告和停止都写：

```ts
{
  type: "read_thrash";
  turn_id: string;
  detail: {
    action: "warn" | "stop";
    path: string;
    reads: number;
    first_read_step: number;
    progress: boolean;
  };
}
```

#### 7.3 done 原因与 UI

- `RuntimeEvent.done.reason` 联合类型增加 `"read_thrash"`。
- `emitDoneAndMaybeTitle` 的参数类型同步扩展。
- 停止时像 `max_steps` 一样先 `emit({ type: "text", ... })` 再持久化通知，界面能立即画出。
- `runStatusText` 增加 `read_thrash` → 「已停止（重复读取）」；否则未知原因会显示成「完成」。

#### 7.4 工具结果

- 护栏拒绝：`is_error: true`，内容是拒绝文案。
- 抖动提醒：附在工具结果末尾或 system 提醒里。
- 抖动停止：触发调用和剩余调用的合成结果都是 `is_error: true`；持久化 assistant 通知，然后 `done`。

### 8. 常量

```ts
export const MAX_FULL_READS_PER_PATH_PER_TURN = 2;
export const MAX_RANGE_READS_PER_PATH_PER_TURN = 4;
export const MAX_RANGE_READ_CHARS_PER_PATH_PER_TURN = 40_000;
export const READ_THRASH_WARN_AT = 3;
export const READ_THRASH_STOP_AT = 5;
```

### 9. 测试用例

#### 9.1 单元测试

文件：`packages/core/tests/readGuard.test.ts`。

| 用例 | 期望 |
| --- | --- |
| 台账：第一次整文件读，结果 ≤ keepTokens | `full` |
| 台账：第一次整文件读，结果 > keepTokens | `summarized` |
| 台账：区间读 | `partial` |
| 台账：过期省略 | `summarized` |
| 台账：之后被写过的省略 | 保持 `modified` |
| 台账：失败结果省略 | 不改变状态 |
| 台账：压缩丢弃 | `never`，计数清零 |
| 台账：外置 | `offloaded` |
| 台账：写成功后 | `modified`，计数清零 |
| 台账：跨 turn | 全部清空 |
| 台账：以前 turn 的省略 | 不更新当前台账 |
| 护栏：第一次整文件 | 允许 |
| 护栏：`summarized` 后整文件 | 拒绝，reason `summarized` |
| 护栏：`offloaded` 后整文件 | 拒绝，reason `offloaded` |
| 护栏：第 3 次执行整文件 | 拒绝，reason `full_read_limit` |
| 护栏：区间次数到上限 | 拒绝，reason `range_read_limit` |
| 护栏：区间字符到上限 | 拒绝，reason `range_read_limit` |
| 护栏：写后整文件 | 允许 |
| 抖动：3 次尝试 | 返回 warn，只提醒一次 |
| 抖动：5 次尝试 | 返回 stop，code `read_thrash` |
| 抖动：被护栏拒绝的尝试 | 也计数；连续 5 次被拒也会 stop |
| 抖动：repeatedRead 抑制的尝试 | 也计数 |
| 抖动：写成功后 | 该路径计数清零 |
| 抖动：子代理后 | 所有路径的抖动计数清零，retention 状态不变 |
| 抖动：不同路径 | 不合并计数 |
| key 归一化：`.\a\b` 与 `a/b` | 同一个 key |
| key 归一化：skill 与 workspace | 不同 key |

#### 9.2 集成测试

文件：`packages/core/tests/readGuardRuntime.test.ts`，复用 `agentRuntime.test.ts` 的 fake provider 和临时工作区 fixture。

1. **事故回放（大文件）**
   - 读 A（50k 字符，`estimatedTokens > keepTokens`）→ 读 B → 再读 A。
   - 期望：第一次 A 返回全文并标 `summarized`；第二次 A 被护栏拒绝；模型改派 explore；回执保留；不再出现 40 步重复。
2. **小文件 A→B→A**
   - 读 A（小文件）→ 读 B → 再读 A：允许，`fullReads=2`。
   - 再读一次 A：拒绝。
3. **并行读取**
   - 同一批里 A、B、A（A 大文件）：第一次 A 标 `summarized`，第二个 A 被拒绝。
   - 同一批里 A、B、A（A 小文件）：第二个 A 允许；再来一次才拒绝。
4. **抖动停止关闭整批**
   - 同一批里 A、A、A、A、A：第 5 次尝试触发 stop；整批所有调用都有合成结果，没有孤立 tool_call；`done.reason = "read_thrash"`。
5. **写后重读**
   - 读 A → 写 A → 再读 A：允许，计数从零开始；组装时旧的 A 被 `overwritten` 省略，不把台账改回 `summarized`。
6. **压缩丢弃**
   - 读 A（小结果）→ 后续请求超预算，`compressMessages` 丢弃 A → 再读 A：允许，因为台账是 `never`。
7. **子代理**
   - 护栏拒绝后派 `subagent`：成功；父会话抖动计数清零；`fullReads` 不清零；子代理内部的 `read_file` 不受影响。
8. **repeatedRead 顺序**
   - 连续 A、A：第二次仍由 `repeatedRead` 返回原说明；抖动尝试计数增加；护栏不抢走原说明。
9. **技能文件**
   - `read_file` 带 `skill`：key 与工作区路径分开；护栏规则相同。
   - `read_skill` 的省略不更新台账，也不拦 `read_file`。
10. **不相关工具**
    - `keyword_search`、`list_dir` 不触发护栏，也不改变台账状态。
11. **trace / UI**
    - `read_guard` 只在拒绝时出现；`read_thrash` 有 warn / stop 两种 action；`done.reason` 为 `read_thrash`；`runStatusText` 显示「已停止（重复读取）」。

### 10. 验收

- 第一次读取永远放行；现有摘要和 explore 交接行为不变。
- 大文件 A→B→A：第二次 A 被拦住；小文件 A→B→A：第二次允许，第三次拒绝。
- 抖动停止只在重复读取且无进展时触发；写或子代理后不触发。
- 抖动停止会关闭整批调用，不留下孤立 tool_call。
- 护栏拒绝是工具结果，不是进程错误；不新增模型调用。
- 子代理、解释侧栏、`keyword_search`、`list_dir`、`read_skill` 不受影响。
- trace、done 原因、UI 文案正确。
- `npm test -w @agent/core` 全过；`docs.test` 的文档链接和配置字段检查全过。

### 11. 开放问题

1. `read_skill` 是否也纳入护栏？当前明确不纳入；技能正文已有自己的上限。
2. 护栏 key 是否要解析符号链接/软链接？当前按原始路径归一化；如果模型用不同写法访问同一文件，可能绕过。后续可以接入 `locateToolPath` 的解析结果。
3. `subagent` 是否应清零所有路径的抖动计数，还是只清零当前路径？当前按「策略切换」清零所有抖动计数，保留 full/range 计数。
4. 阈值（2/4/40000/3/5）需要在实际任务里调优；先把常量集中，便于调整。
5. `read_thrash` 的 UI 文案和停止卡片是否复用 `max_steps` 的组件？当前只要求「已停止（重复读取）」。
6. `onOffloaded` 在 12.6 外置落地前是 no-op；是否要在 token 引擎合入后再启用集成测试。

