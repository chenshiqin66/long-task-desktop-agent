# 读取护栏与交接策略设计

日期：2026-11-30

> **状态：draft，未实施。** 属于新 token 上下文引擎的前置模块，不是旧字符引擎的补丁。现行行为以 [架构与运行机制](../../architecture.md#上下文怎么装) 与代码为准。

## 0. 与 limit 文档的关系

- `docs/context-and-tool-limits.md`（本地，不入库）是上下文限额与组装的背景/设计文档，记录新 token 引擎的推导、四层降级和本规格对应的小节 12.15。
- 本文件是 12.15 的规范性实现规格：行为、接口、集成点、事件、测试和验收以本文件为准。limit 文档只用于解释设计取舍，不是实现契约。
- 本文件提交到 GitHub；limit 文档继续留在本地，不随本文件提交。因此本文件不链接 limit 文档。
- **这是换引擎，不是加零件。** 本规格以新 token 引擎为前提，不提供 `keepChars` / `contextCharLimit` 字符回退，也不维护第二套预算路径。

## 前置条件

以下条件必须成立，否则本规格不能单独落地：

- 上下文预算已经按 token 计算：`contextTargetTokens`、`inputTokenLimit`、`toolResultKeepTokens` 可用。
- `estimateRequestTokens()` 与 `estimateTextTokens(text)` 可用；后者用于估算单条工具结果的 token。
- 旧字符预算路径已经删除：`contextCharLimit`、`keepChars`、`TURN_RESULT_SHARE`、`messageWireChars`、`requestApproxChars` 不再参与运行。
- `read_file` 的工具名常量 `READ_FILE_TOOL_NAME` 已导出。

## 1. 问题

已有的两项措施继续作为主路径，本规格不替代它们，也不假设它们无效：

1. 过期批量结果换成 ≤600 字摘要，并写明「不是全文，派 explore」。
2. 系统提示要求大读取和多文件调查交给 explore/worker；子代理回执不参与批量省略，可以完整留存。

它们已经能处理大多数重复读取。本规格只处理两个残余模式：

- 同一路径在多步之间反复读取（A→B→A），绕过只拦连续同名调用的 `repeatedRead`。
- 模型把摘要或外置清单误当成全文，在没有事实的地方继续推断。

## 2. 目标与非目标

### 目标

1. 让运行时知道每个路径在本轮的真实保留状态：全文、区间、摘要、已外置、已改写、没读过。
2. 在「同一路径已经被省略/外置」或「整文件读取次数过多」时拒绝再次整文件读取，并指向 explore、脚本或笔记。
3. 在重复读取形成抖动时，先提醒，再以 `read_thrash` 定向停止本轮。
4. 让模型看到明确的 `[NOT IN CONTEXT]` 标记，不再把摘要当全文。

### 明确不做

- 不在第一次读取、第一次大文件读取时拦截；现有的「大文件交给 explore」策略保持不变。
- 不改变摘要文本、摘要长度、explore 提示。
- 不新增模型调用。
- 不影响子代理、解释侧栏、`keyword_search`、`list_dir`。
- 不把台账持久化到磁盘；每个 turn 重置。
- 不加入字符预算回退；`toolResultKeepTokens` 是唯一保留额来源。
- 不改变工具级的 `maxReadChars` / `maxToolOutputChars` / `MAX_WRITE_CHARS`；它们约束单次 IO/UI，不是上下文窗口。
- `read_skill` 不在护栏范围内；它有自己的正文上限和 stub 规则。

## 3. 已定行为

### 3.1 保留台账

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
- `write_file` / `str_replace` 成功 → `modified`，该路径计数清零。
- `compressMessages` 丢弃当前 turn 的 `read_file` 结果 → `never`，该路径计数清零（内容已经不在上下文里，允许重新读）。
- 以前 turn 的省略、失败、外置 → 忽略；新 turn 开始时台账清空。

台账只存在本轮内存，不落盘；trace 里记录状态变化。

### 3.2 读取护栏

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

### 3.3 抖动检测与定向停止

- 同一路径本轮读取**尝试**达到 `READ_THRASH_WARN_AT`（默认 3），且第一次读取之后没有成功的写入或子代理调用 → 在工具结果或 system 里加一条提醒：「你在重复读同一路径；请派 explore、跑脚本或写笔记。」被护栏拒绝、被 `repeatedRead` 抑制、失败的尝试也计数。
- 尝试达到 `READ_THRASH_STOP_AT`（默认 5）→ 停止本轮，done 原因 `read_thrash`，持久化通知：
  「同一路径已读 5 次且没有进展。已停止本轮。请改用 explore/worker、脚本，或把结论写入文件后继续。」
- 成功的 `write_file` / `str_replace` 清零该路径的抖动计数；成功的 `subagent` 清零**所有路径**的抖动计数（视为策略切换），但不改变 retention 状态、也不清零 `fullReads` / `rangeReads`。
- 这是比 `maxSteps` / `turnLimit` 更精准的停止：只在重复模式上触发，不惩罚正常的多次读取。

### 3.4 大文件交接

已有策略保持不变：大读取和多文件调查交给 explore/worker；子代理回执不参与批量省略，可以完整留存。本规格不新增「第一次大文件读取就拒绝」的规则，避免和现有策略重复。

护栏只做两件事：

- 整文件结果估算超过 `toolResultKeepTokens` 时，第一次仍返回全文，但台账标 `summarized`，并在结果末尾提示「这次全文只在本次响应里可见；后续请派 explore」。
- 第二次整文件读取才拒绝，提示派 explore。

如果模型已经按现有策略派了 explore，这一节不会触发。

### 3.5 与现有策略的关系

- 摘要和 explore 交接继续是主路径；本规格不在第一次读取、第一次大文件读取时介入。
- 护栏只在「已省略 / 已外置 / 已重复」之后介入；如果模型按现有策略派了 explore，护栏不会触发。
- 不新增模型调用；不改变摘要文本；不改变子代理回执的保留规则。
- 台账和护栏只影响父会话；子代理的读取仍按它自己的短循环处理。

## 4. 接口

### 4.1 `context/retentionLedger.ts`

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

### 4.2 `runtime/readGuard.ts`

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

`ReadGuard` 持有同一个 `RetentionLedger`：`afterResult` 调用 `ledger.onFullRead(..., retained)` / `ledger.onRangeRead(...)`；`RetentionSink` 的 `onElided` / `onDropped` / `onOffloaded` 也更新同一个 ledger。guard 自己不再重复声明这些方法。

### 4.3 `runtime/readThrash.ts`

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

### 4.4 `RetentionSink`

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
  onOffloaded(toolName: string, target: ReadTarget | null, turnId: string): void;
}
```

- 只有父会话的 `AgentRuntime` 传这个 sink；`subagentRun` 和 `explainRuntime` 不传。
- sink 内部只处理 `toolName === "read_file"`、`turnId === currentTurnId`、`target !== null` 的事件；其余忽略。
- `onElided` 的 `reason` 由 `elideStaleToolResults` 计算：过期 = `"stale"`，之后被写过 = `"overwritten"`，失败结果 = `"error"`。只有 `"stale"` 会调用 `ledger.onElided`。
- `onDropped` 由 `compressMessages` 丢弃 `read_file` 工具消息时调用。
- `onOffloaded` 由第 1 层 / 2b 外置调用；如果 token 引擎的分层还没落地，这个 hook 先保留为 no-op，等 12.6 接上。

## 5. 集成点

全部在 `AgentRuntime` 的父会话循环里，`read_file` 工具本身不改。

### 5.1 turn 生命周期

- `runModelLoop` 开始时：创建 ledger / guard / thrash，`resetTurn()`，记录 `currentTurnId`。
- 本轮结束、取消、出错：`resetTurn()`。
- `RetentionSink` 用 `currentTurnId` 过滤事件；以前 turn 的省略不更新台账。
- `steps` 是 `runModelLoop` 的局部计数，传给 guard/thrash。

### 5.2 执行 `read_file` 前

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

### 5.3 `read_thrash` 停止与批次关闭

停止可能发生在顺序读取或并行读组里，规则统一：

1. 不再执行触发停止的调用及其后所有未执行的调用。
2. 对触发调用、当前读组的剩余成员，以及 `toolCalls` 里所有尚未落盘的调用，各写一条合成 `tool` 结果，`is_error: true`，内容为 `read_thrash` 停止文案。
3. 并行读组已经预先写过 `tool_call` trace 的，复用这些 start id，不重复写 start；用 `closeToolCallsWithPersist` 或等价的关闭 helper。
4. 写 `read_thrash` trace，`action: "stop"`。
5. 持久化 assistant 通知；像 `max_steps` 一样 `emit({ type: "text", ... })`，让界面立即画出。
6. `emitDoneAndMaybeTitle(sessionId, turn_id, "read_thrash")`；自动标题照常执行。
7. 如果同一调用同时满足护栏拒绝和抖动停止，**抖动停止优先**；不要再写一条 `read_guard` 拒绝结果。
8. `runReadGroup` 的返回类型扩展为 `"ok" | "stopped" | "storage_failed"`；`runToolBatch` 收到 `"stopped"` 时关闭剩余调用并返回停止。

### 5.4 并行读取

`runReadGroup` 现在用 `Promise.all` 并发执行一组只读调用。护栏和抖动计数必须在并发之前按模型请求顺序完成：

1. 先按顺序遍历 group，对每个 `read_file` 调用执行 5.2 的 1–8 步。
2. 出现 `thrash.stop` → 按 5.3 关闭整个 group 及 `toolCalls` 里剩余未执行的调用，不执行任何 group 成员；返回 `"stopped"`。
3. 出现 `guard.refuse` → 保存该调用的合成结果，其余允许的调用进入 `Promise.all`。
4. 被 `repeatedRead` 抑制的调用保存现有说明，不执行。
5. 结果仍按模型请求顺序落盘；没有停止时返回 `"ok"`。

不能把护栏检查放进 `Promise.all` 的异步任务内部，否则 A/B/A 的计数和拒绝顺序不确定。

### 5.5 执行后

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

### 5.6 成功写入与子代理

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

### 5.7 组装与压缩时

- `assembleContext({ ..., retention: this.retention })`。
- `elideStaleToolResults(messages, keepCalls, retention?)` 在替换 `read_file` 结果时调用 `retention.onElided`，并传入从 `tool_call_arguments` 解析出的 target、`message.turn_id` 和 `reason`。
- `compressMessages(messages, { ..., retention? })` 在丢弃 `read_file` 工具消息时调用 `retention.onDropped`，传入同一组字段。
- `read_skill` 和失败结果不进入台账。
- `context/offload.ts` 落地后调用 `retention.onOffloaded`；在此之前 `onOffloaded` 是 no-op，不写集成测试。

## 6. 行为矩阵与文案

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

## 7. 事件与 trace

### 7.1 `read_guard`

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

### 7.2 `read_thrash`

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

### 7.3 done 原因与 UI

- `RuntimeEvent.done.reason` 联合类型增加 `"read_thrash"`。
- `emitDoneAndMaybeTitle` 的参数类型同步扩展。
- 停止时像 `max_steps` 一样先 `emit({ type: "text", ... })` 再持久化通知，界面能立即画出。
- `runStatusText` 增加 `read_thrash` → 「已停止（重复读取）」；否则未知原因会显示成「完成」。

### 7.4 工具结果

- 护栏拒绝：`is_error: true`，内容是拒绝文案。
- 抖动提醒：附在工具结果末尾或 system 提醒里。
- 抖动停止：触发调用和剩余调用的合成结果都是 `is_error: true`；持久化 assistant 通知，然后 `done`。

## 8. 常量

```ts
export const MAX_FULL_READS_PER_PATH_PER_TURN = 2;
export const MAX_RANGE_READS_PER_PATH_PER_TURN = 4;
export const MAX_RANGE_READ_CHARS_PER_PATH_PER_TURN = 40_000;
export const READ_THRASH_WARN_AT = 3;
export const READ_THRASH_STOP_AT = 5;
```

## 9. 测试用例

### 9.1 单元测试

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

### 9.2 集成测试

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

## 10. 验收

- 第一次读取永远放行；现有摘要和 explore 交接行为不变。
- 大文件 A→B→A：第二次 A 被拦住；小文件 A→B→A：第二次允许，第三次拒绝。
- 抖动停止只在重复读取且无进展时触发；写或子代理后不触发。
- 抖动停止会关闭整批调用，不留下孤立 tool_call。
- 护栏拒绝是工具结果，不是进程错误；不新增模型调用。
- 子代理、解释侧栏、`keyword_search`、`list_dir`、`read_skill` 不受影响。
- trace、done 原因、UI 文案正确。
- `npm test -w @agent/core` 全过；`docs.test` 的文档链接和配置字段检查全过。

## 11. 开放问题

1. `read_skill` 是否也纳入护栏？当前明确不纳入；技能正文已有自己的上限。
2. 护栏 key 是否要解析符号链接/软链接？当前按原始路径归一化；如果模型用不同写法访问同一文件，可能绕过。后续可以接入 `locateToolPath` 的解析结果。
3. `subagent` 是否应清零所有路径的抖动计数，还是只清零当前路径？当前按「策略切换」清零所有抖动计数，保留 full/range 计数。
4. 阈值（2/4/40000/3/5）需要在实际任务里调优；先把常量集中，便于调整。
5. `read_thrash` 的 UI 文案和停止卡片是否复用 `max_steps` 的组件？当前只要求「已停止（重复读取）」。
6. `onOffloaded` 在 12.6 外置落地前是 no-op；是否要在 token 引擎合入后再启用集成测试。
