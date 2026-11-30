# 上下文压缩实施计划

> **面向执行 agent：** 必须使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 按任务执行本计划。步骤使用 `- [ ]` 复选框跟踪。

**目标：** 把“每请求 25% 贪心删除”换成真正的生命周期：70% microcompact、90% 结构化摘要、30% 压缩后目标，并保留最近工作集和用户意图。

**架构：** `ContextLifecycleManager.prepare()` 在组装前运行：先清旧工具结果，再按 turn 选边界，先构造确定性 digest，必要时调用模型生成 9 段摘要，最后把摘要和最近消息交给纯函数 `assembleContext`。压缩失败回退 digest/删除；硬闸门仍由四层降级兜底。

**技术栈：** TypeScript、Node 22、Vitest、现有 `Message` / `AssembledMessage` / `LlmProvider`。

**Spec：** `docs/superpowers/specs/2026-11-30-agent-context-and-tooling-master-design.md`

**计划序列：** 这是 Plan 2 / 3。它依赖 Plan 1 的新工具名（`read` / `grep` / `skill` / `shell`）和 PathPolicy，但不依赖 Plan 3 的 UI/外置重排。

## 全局约束

- 阈值：microcompact 70%、warn 85%、compact 90%、压缩后目标 30%（均以 `inputTokenLimit` / `contextWindowTokens` 为准）。
- `contextTargetTokens` 改为“压缩后目标”，默认 30% 窗口；删除 `TARGET_TOKENS_CAP`。
- `turnTokenLimit` 默认 `4 × contextWindowTokens`；小于 `compactTriggerTokens` 时钳高。
- 保留集：当前 turn、最近 2 个 user turn、至少最新 10 条消息、最新工具批次、完整 tool call/result 配对。
- 摘要 9 段；`All User Messages` 逐条保留；TEXT ONLY；先 `<analysis>` 再 `<summary>`，只保留 summary。
- 摘要消息标记 `[Conversation History Summary]`；`countUserTurns` / `firstUserId` 必须忽略它。
- 不压缩当前 turn；不把摘要当成新的 user 指令。
- `read` 结果被压缩/摘要后标 `summarized`；整读拒绝，区间读允许。
- `compressMessages` 只保留为 fallback；`assembleContext` 不再调用它。
- 每个任务运行 `npm test -w @agent/core -- tests/<file>.test.ts`；最后 `npm test -w @agent/core` 和 `npm run build`。

## 审查重点

1. **摘要丢意图**：所有 user 消息、当前工作、下一步必须出现在摘要里；测试放在任务 4/5。
2. **边界拆散工具对**：压缩边界落在 tool call/result 中间时，整个往返必须归入最近集或旧集；测试放在任务 3。
3. **压缩后不降反升**：摘要 + 最近消息必须 ≤ 30% 左右；否则 fallback；测试放在任务 6。
4. **摘要标记被当 user**：`countUserTurns` / `firstUserId` / `compressMessages` 不能把摘要算成用户轮；测试放在任务 5/7。
5. **摘要失败阻塞主请求**：超时/空/超长必须回退 digest/删除，主请求仍发送；测试放在任务 8/10。

---

### 任务 1：生命周期预算

**文件：**
- 修改：`packages/core/src/context/tokenBudget.ts`
- 测试：`packages/core/tests/tokenBudget.test.ts`

**接口：**
- 产出：
  ```ts
  export interface TokenLimits {
    contextWindowTokens: number;
    maxOutputTokens: number;
    activeOutputTokens: number;
    windowSafetyTokens: number;
    inputTokenLimit: number;
    microCompactTriggerTokens: number;
    compactWarnTokens: number;
    compactTriggerTokens: number;
    postCompactTargetTokens: number;
    normalHistoryLimit: number;
    postCompactHistoryLimit: number;
    toolResultKeepTokens: number;
    turnTokenLimit: number;
    offloadTriggerTokens: number;
  }
  ```

- [ ] **步骤 1：写失败测试**

```ts
it("按 70/85/90/30 计算生命周期阈值", () => {
  const r = resolveTokenLimits({
    model: { contextWindowTokens: 128_000, maxOutputTokens: 8_000 },
    fixed: { systemTokens: 1_000, toolSchemaTokens: 2_000, mediaTokenEstimate: 0, currentMessageTokens: 1_000 },
    mode: "normal",
  });
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect(r.limits.inputTokenLimit).toBe(113_600);
  expect(r.limits.microCompactTriggerTokens).toBe(79_520);
  expect(r.limits.compactWarnTokens).toBe(96_560);
  expect(r.limits.compactTriggerTokens).toBe(102_240);
  expect(r.limits.postCompactTargetTokens).toBe(38_400);
  expect(r.limits.normalHistoryLimit).toBe(98_140);
  expect(r.limits.turnTokenLimit).toBe(512_000);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/tokenBudget.test.ts -v`
预期：FAIL，新字段不存在。

- [ ] **步骤 3：实现新公式**

`postCompactTargetTokens = min(contextTargetTokens ?? floor(window × 0.30), inputTokenLimit)`；`normalHistoryLimit = max(0, compactTrigger - fixed - current - 100)`；`postCompactHistoryLimit = max(0, postTarget - fixed - current - 100)`；`toolResultKeepTokens = floor(postCompactHistoryLimit × 0.5)`；`turnTokenLimit = max(配置值 ?? 4 × window, compactTrigger)`。删除 `TARGET_TOKENS_CAP` 与旧的 `historyTokenLimit` 公式。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/tokenBudget.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/tokenBudget.ts packages/core/tests/tokenBudget.test.ts
git commit -m "feat: add lifecycle token limits"
```

---

### 任务 2：Microcompact

**文件：**
- 新建：`packages/core/src/context/microcompact.ts`
- 测试：`packages/core/tests/microcompact.test.ts`

**接口：**
- 产出：
  ```ts
  export const MICROCOMPACT_KEEP_RESULTS = 5;
  export interface MicrocompactResult {
    messages: Message[];
    changed: boolean;
    clearedCalls: string[];
  }
  export function microcompactToolResults(input: {
    messages: readonly Message[];
    currentTurnId: string;
  }): MicrocompactResult;
  ```

- [ ] **步骤 1：写失败测试**

```ts
it("只清旧工具结果，保留最新批次和最近 5 条", () => {
  const messages = [
    user("u1", "t1"),
    assistantCall("a1", "t1", "c1", "read", { path: "a.ts" }),
    toolResult("r1", "t1", "c1", "read", "x".repeat(5000)),
    user("u2", "t2"),
    assistantCall("a2", "t2", "c2", "read", { path: "b.ts" }),
    toolResult("r2", "t2", "c2", "read", "y"),
  ];
  const out = microcompactToolResults({ messages, currentTurnId: "t2" });
  expect(out.changed).toBe(true);
  expect(out.clearedCalls).toEqual(["c1"]);
  expect(out.messages.find((m) => m.tool_call_id === "c1")?.content).toContain("cleared");
  expect(out.messages.find((m) => m.tool_call_id === "c2")?.content).toBe("y");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/microcompact.test.ts -v`
预期：FAIL，`microcompact.js` 不存在。

- [ ] **步骤 3：实现 `microcompact.ts`**

从旧到新处理 `role=tool` 结果；当前 turn 的最新批次和最近 `MICROCOMPACT_KEEP_RESULTS` 条保留。替换文本写清工具名、路径/命令、原文字数，并提示用 `read`/`grep`/explore；不调用模型。`ask_user`、`task_*`、`subagent` 结果不清理。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/microcompact.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/microcompact.ts packages/core/tests/microcompact.test.ts
git commit -m "feat: add tool-result microcompact"
```

---

### 任务 3：Turn 分组、边界与 digest

**文件：**
- 新建：`packages/core/src/context/turnCompaction.ts`
- 测试：`packages/core/tests/turnCompaction.test.ts`

**接口：**
- 产出：
  ```ts
  export interface TurnGroup { turnId: string; messages: Message[]; }
  export function groupTurns(messages: readonly Message[]): TurnGroup[];
  export function selectCompactionBoundary(groups: readonly TurnGroup[], opts: {
    currentTurnId: string;
    keepUserTurns: number;
    keepMessages: number;
    protectedIds: ReadonlySet<string>;
  }): { old: TurnGroup[]; recent: TurnGroup[] };
  export function buildTurnDigest(old: readonly TurnGroup[]): string;
  ```

- [ ] **步骤 1：写失败测试**

```ts
it("保留当前 turn、最近 2 个 user turn 和最新 10 条消息", () => {
  const groups = makeTurnGroups(5);
  const out = selectCompactionBoundary(groups, {
    currentTurnId: "t5", keepUserTurns: 2, keepMessages: 10, protectedIds: new Set(),
  });
  expect(out.old.map((g) => g.turnId)).toEqual(["t1", "t2"]);
  expect(out.recent.map((g) => g.turnId)).toEqual(["t3", "t4", "t5"]);
});
it("不拆散 tool call/result", () => {
  const groups = [turnWithPair("t1"), turnWithPair("t2")];
  const out = selectCompactionBoundary(groups, { currentTurnId: "t2", keepUserTurns: 0, keepMessages: 0, protectedIds: new Set() });
  expect(out.old[0]!.messages.filter((m) => m.role === "tool")).toHaveLength(1);
});
it("digest 保留 user 要求、assistant 结论和工具路径", () => {
  const text = buildTurnDigest([turnWithPair("t1")]);
  expect(text).toContain("user request");
  expect(text).toContain("assistant conclusion");
  expect(text).toContain("a.ts");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/turnCompaction.test.ts -v`
预期：FAIL，`turnCompaction.js` 不存在。

- [ ] **步骤 3：实现 `turnCompaction.ts`**

按 `turn_id` 分组；保留当前 turn、最近 `keepUserTurns` 个 user turn、最新 `keepMessages` 条消息（取并集），并保证 tool call/result 在同一组。`buildTurnDigest` 输出确定性文本：每轮 user 请求、assistant 最后结论、工具名/路径/命令/成败、文件改动、错误、待办、下一步；明确写“不是全文”。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/turnCompaction.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/turnCompaction.ts packages/core/tests/turnCompaction.test.ts
git commit -m "feat: add turn compaction boundaries"
```

---

### 任务 4：摘要 Prompt 与 analysis 剥离

**文件：**
- 新建：`packages/core/src/context/summaryPrompt.ts`
- 测试：`packages/core/tests/summaryPrompt.test.ts`

**接口：**
- 产出：
  ```ts
  export const SUMMARY_PROMPT_VERSION = "1";
  export const SUMMARY_MAX_TOKENS = 4_000;
  export function buildSummaryPrompt(old: readonly Message[], previousSummary?: string): string;
  export function stripAnalysis(text: string): string;
  ```

- [ ] **步骤 1：写失败测试**

```ts
it("包含 9 段并要求所有 user 消息逐条保留", () => {
  const prompt = buildSummaryPrompt([user("u1", "t1"), user("u2", "t2")]);
  for (const heading of ["Primary Request and Intent", "Key Technical Concepts", "Files and Code Sections", "Errors and Fixes", "Problem Solving", "All User Messages", "Pending Tasks", "Current Work", "Optional Next Step"]) {
    expect(prompt).toContain(heading);
  }
  expect(prompt).toContain("u1");
  expect(prompt).toContain("u2");
  expect(prompt).toContain("Do NOT call any tools");
});
it("剥离 analysis，只保留 summary", () => {
  expect(stripAnalysis("<analysis>x</analysis><summary>ok</summary>")).toBe("ok");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/summaryPrompt.test.ts -v`
预期：FAIL，`summaryPrompt.js` 不存在。

- [ ] **步骤 3：实现 `summaryPrompt.ts`**

Prompt 要求 TEXT ONLY、不调用工具；先 `<analysis>` 再 `<summary>`；9 段；`All User Messages` 逐条原文；Current Work/Next Step 具体到文件/命令；支持 focus；`stripAnalysis` 用非贪婪匹配删除 analysis，找不到 summary 时原样返回。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/summaryPrompt.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/summaryPrompt.ts packages/core/tests/summaryPrompt.test.ts
git commit -m "feat: add compaction summary prompt"
```

---

### 任务 5：摘要存储、注入与轮次计数

**文件：**
- 新建：`packages/core/src/context/summaryStore.ts`
- 新建：`packages/core/src/context/summaryInjection.ts`
- 修改：`packages/core/src/context/compress.ts`（`countUserTurns` / `firstUserId` 忽略摘要标记）
- 修改：`packages/core/src/context/degrade.ts`（`firstUserIndex` 忽略摘要标记）
- 测试：`packages/core/tests/summaryStore.test.ts`、`packages/core/tests/summaryInjection.test.ts`

**接口：**
- 产出：
  ```ts
  export const SUMMARY_MARKER = "[Conversation History Summary]";
  export interface SummaryRecord { sessionId: string; text: string; sourceTurnIds: string[]; tokens: number; model: string; promptVersion: string; createdAt: string; }
  export interface SummaryStore { loadLatest(sessionId: string): Promise<SummaryRecord | null>; save(record: SummaryRecord): Promise<void>; }
  export function injectSummary(history: Message[], record: SummaryRecord): Message[];
  ```

- [ ] **步骤 1：写失败测试**

```ts
it("摘要消息带标记，countUserTurns 不计它", () => {
  const history = [user("u1", "t1")];
  const withSummary = injectSummary(history, record("summary"));
  expect(withSummary[0]?.content).toContain(SUMMARY_MARKER);
  expect(countUserTurns(withSummary)).toBe(1);
});
it("存储并读回最新摘要", async () => {
  const store = createSummaryStore(tempWorkspace(), "s1");
  await store.save(record("hello"));
  expect((await store.loadLatest("s1"))?.text).toBe("hello");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/summaryStore.test.ts tests/summaryInjection.test.ts -v`
预期：FAIL，新模块不存在。

- [ ] **步骤 3：实现存储与注入**

`SummaryStore` 写到 `.agent/sessions/<sessionId>/summaries/<n>.json`；`injectSummary` 生成一条 `role: "user"`、`content: "[Conversation History Summary]\n..."`、`turn_id: "summary_<n>"` 的消息，插在历史末尾。`countUserTurns` / `firstUserId` / `degrade.firstUserIndex` 忽略 `SUMMARY_MARKER` 和 `[summary`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/summaryStore.test.ts tests/summaryInjection.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/summaryStore.ts packages/core/src/context/summaryInjection.ts packages/core/src/context/compress.ts packages/core/src/context/degrade.ts packages/core/tests/summaryStore.test.ts packages/core/tests/summaryInjection.test.ts
git commit -m "feat: store and inject conversation summaries"
```

---

### 任务 6：Lifecycle 编排

**文件：**
- 新建：`packages/core/src/context/lifecycle.ts`
- 测试：`packages/core/tests/lifecycle.test.ts`

**接口：**
- 产出：
  ```ts
  export interface SummaryRequest { prompt: string; maxTokens: number; signal?: AbortSignal; }
  export interface SummaryResponse { text: string; usage?: { promptTokens?: number; completionTokens?: number }; }
  export type SummaryFn = (req: SummaryRequest) => Promise<SummaryResponse>;
  export interface PrepareContextInput {
    history: Message[];
    currentUser: Message;
    fixedTokens: number;
    limits: TokenLimits;
    currentTurnId: string;
    summary?: SummaryFn;
    summaryStore: SummaryStore;
    retention?: RetentionSink;
    signal?: AbortSignal;
  }
  export interface PrepareContextResult {
    history: Message[];
    level: "normal" | "microcompact" | "digest" | "summary" | "fallback";
    preTokens: number;
    postTokens: number;
    summaryTokens: number;
  }
  export async function prepareContext(input: PrepareContextInput): Promise<PrepareContextResult>;
  ```

- [ ] **步骤 1：写失败测试**

```ts
it("低于 70% 不压缩", async () => {
  const out = await prepareContext({ history: smallHistory(), currentUser: user("u", "t"), fixedTokens: 0, limits: smallLimits(), currentTurnId: "t", summaryStore: fakeStore() });
  expect(out.level).toBe("normal");
  expect(out.history).toEqual(smallHistory());
});
it("超过 90% 调用摘要并降到 30% 左右", async () => {
  const limits = compactLimits();
  const out = await prepareContext({ history: bigHistory(), currentUser: user("u", "t"), fixedTokens: 0, limits, currentTurnId: "t", summary: async () => ({ text: "summary" }), summaryStore: fakeStore() });
  expect(out.level).toBe("summary");
  expect(out.history.some((m) => m.content.includes(SUMMARY_MARKER))).toBe(true);
  expect(out.postTokens).toBeLessThanOrEqual(limits.postCompactTargetTokens);
});
it("摘要失败回退 digest/删除", async () => {
  const out = await prepareContext({ history: bigHistory(), currentUser: user("u", "t"), fixedTokens: 0, limits: compactLimits(), currentTurnId: "t", summary: async () => { throw new Error("boom"); }, summaryStore: fakeStore() });
  expect(out.level).toBe("fallback");
  expect(out.postTokens).toBeLessThanOrEqual(out.limits.compactTriggerTokens);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/lifecycle.test.ts -v`
预期：FAIL，`lifecycle.js` 不存在。

- [ ] **步骤 3：实现 `prepareContext`**

用 `messageTokenCost` 算历史 token，加 `fixedTokens` 得 `preTokens`。≤ micro 触发直接返回；> micro 先 microcompact；> compact 触发用 `selectCompactionBoundary` + `buildTurnDigest`；digest 够用就返回 `digest`，否则调 `summary`；摘要失败回退 digest，digest 仍超则用确定性删除（保留集不变）。结果写 `summaryStore`；注入 `SUMMARY_MARKER`；返回 pre/post tokens。摘要 + 最近消息必须 ≤ `postCompactTargetTokens`，否则继续裁剪。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/lifecycle.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/lifecycle.ts packages/core/tests/lifecycle.test.ts
git commit -m "feat: add context lifecycle orchestrator"
```

---

### 任务 7：让 `assembleContext` 变纯

**文件：**
- 修改：`packages/core/src/context/assemble.ts`
- 修改：`packages/core/src/context/compress.ts`（保留 fallback，但不再被 `assembleContext` 调用）
- 测试：`packages/core/tests/assemble.test.ts`

**接口：**
- 产出：`assembleContext` 只接收已压缩历史，不再调用 `elideStaleToolResults` / `compressMessages`；保留 `repairToolCallPairs`、`sourceIndices`、`elidePriorReadSkills` / 写入参数省略。

- [ ] **步骤 1：写失败测试**

```ts
it("不自行压缩历史，摘要消息原样保留", () => {
  const history = [user("u1", "t1"), summaryMessage("S")];
  const out = assembleContext({ systemPrompt: "s", history, currentUser: user("u2", "t2"), budget: { toolResultKeepTokens: 0 } });
  expect(out.messages.some((m) => String(m.content).includes(SUMMARY_MARKER))).toBe(true);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/assemble.test.ts -v`
预期：FAIL，`assembleContext` 仍调用 `compressMessages` / `elideStaleToolResults`。

- [ ] **步骤 3：简化 `assembleContext`**

删除 `elideStaleToolResults` 和 `compressMessages` 调用；`AssembleTokenBudget` 只保留 `toolResultKeepTokens`（或删除 budget）。历史由 `prepareContext` 处理。保留 `elidePriorReadSkills` / `elideSettledWrites` / `elideStaleFailedWrites` / 工具对修补 / sourceIndices。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/assemble.test.ts tests/compress.test.ts -v`
预期：PASS（更新旧的“assemble 会压缩”断言）。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/assemble.ts packages/core/src/context/compress.ts packages/core/tests/assemble.test.ts
git commit -m "refactor: make assembly pure"
```

---

### 任务 8：Runtime 接入摘要与 trace

**文件：**
- 修改：`packages/core/src/runtime/agentRuntime.ts`
- 测试：`packages/core/tests/agentRuntime.test.ts`、新建 `packages/core/tests/lifecycleRuntime.test.ts`

**接口：**
- 产出：`runModelLoop` 在 `assembleContext` 前调用 `prepareContext`；摘要回调通过 `this.provider.chatStream` 发出 `messages:[system summary, user prompt]`、`tools: []`、`maxTokens: SUMMARY_MAX_TOKENS`；trace 写 `compact` 事件；失败回退不阻塞发送。

- [ ] **步骤 1：写失败测试**

```ts
it("90% 时先摘要再组装，trace 记录 compact", async () => {
  const runtime = makeRuntimeWithBigHistoryAndFakeProvider();
  await runtime.run(userMessage());
  const trace = await readTrace();
  expect(trace.some((e) => e.type === "compact")).toBe(true);
  expect(fakeProvider.lastMessages()[0]?.content).toContain(SUMMARY_MARKER);
});
it("摘要失败仍发送主请求", async () => {
  const runtime = makeRuntimeWithFailingSummary();
  await runtime.run(userMessage());
  expect(fakeProvider.chatCalls()).toBeGreaterThanOrEqual(1);
  expect(await readDoneReason()).not.toBe("error");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/lifecycleRuntime.test.ts -v`
预期：FAIL，runtime 还没调用 `prepareContext`。

- [ ] **步骤 3：接入 runtime**

在 `runModelLoop` 里：解析 `limits` → 计算 `fixedTokens` → `prepareContext` → `assembleContext`（用返回的 history）→ 原有 `prepareOutbound`/降级/发送。摘要回调用当前 provider/model；失败回退；`turnLimits` 用 `prepareContext` 后的 limits；写 `compact` trace（pre/post tokens、level、summary tokens、fallback）。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/agentRuntime.test.ts tests/lifecycleRuntime.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/runtime/agentRuntime.ts packages/core/tests/agentRuntime.test.ts packages/core/tests/lifecycleRuntime.test.ts
git commit -m "feat: run lifecycle before assembly"
```

---

### 任务 9：读取护栏与 retention 联动

**文件：**
- 修改：`packages/core/src/context/assemble.ts` / `microcompact.ts` / `lifecycle.ts`
- 修改：`packages/core/src/context/retentionLedger.ts`（`onRangeRead` 增加 tokens）
- 测试：`packages/core/tests/readGuard.test.ts`、`packages/core/tests/microcompact.test.ts`

**接口：**
- 产出：microcompact 清理 `read` 结果时调用 `retention.onElided(..., "compacted")`；摘要压缩 `read` 结果时标 `summarized`；`onRangeRead` 接收 tokens，`read_guard` trace 有 `range_tokens`。

- [ ] **步骤 1：写失败测试**

```ts
it("microcompact 清理 read 结果后，整读被拒、区间读允许", () => {
  const ledger = createRetentionLedger();
  const guard = createReadGuard({ ledger });
  ledger.onElided("read", { path: "a.ts" }, "c1", "t1", "compacted");
  expect(guard.beforeRead({ key: "a.ts", fullRead: true, step: 1 }).allow).toBe(false);
  expect(guard.beforeRead({ key: "a.ts", fullRead: false, step: 2 }).allow).toBe(true);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/readGuard.test.ts tests/microcompact.test.ts -v`
预期：FAIL，`compacted` reason 或 `range_tokens` 不存在。

- [ ] **步骤 3：实现联动**

扩展 `ElisionReason` 为 `"stale" | "overwritten" | "error" | "compacted"`；microcompact 清理 `read` 时调用 `onElided`；`onRangeRead` 添加 `tokens`；保留 `rangeChars` 兼容或删除（按 Plan 1 的 50k token 规则）。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/readGuard.test.ts tests/microcompact.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/assemble.ts packages/core/src/context/microcompact.ts packages/core/src/context/lifecycle.ts packages/core/src/context/retentionLedger.ts packages/core/tests/readGuard.test.ts packages/core/tests/microcompact.test.ts
git commit -m "feat: link compaction to read retention"
```

---

### 任务 10：回退、抖动保护、清理与文档

**文件：**
- 修改：`packages/core/src/context/lifecycle.ts`
- 修改：`packages/core/src/runtime/agentRuntime.ts`
- 修改：`docs/architecture.md`、`README.md`、`docs/system-review-questions.md`
- 测试：`packages/core/tests/lifecycle.test.ts`、全量测试

**接口：**
- 产出：`compact_thrash` 计数（同一 turn 连续 2 次摘要后仍超 `compactTriggerTokens` 就不再自动摘要）；`done.reason`/trace 可观测；文档同步。

- [ ] **步骤 1：写失败测试**

```ts
it("连续回填时第二次后不再摘要", async () => {
  const out = await prepareContext({ ...bigInput(), compactAttempts: 2 });
  expect(out.level).toBe("fallback");
  expect(out.traceReason).toBe("compact_thrash");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/lifecycle.test.ts -v`
预期：FAIL，`compactAttempts` / `compact_thrash` 不存在。

- [ ] **步骤 3：实现保护与清理**

在 runtime 记录同一 turn 的摘要次数；`prepareContext` 接收 `compactAttempts`，达到 2 后用确定性裁剪/外置并返回 `compact_thrash`。删除旧的“每请求 25% 压缩”文档和测试断言；更新 architecture/README。

- [ ] **步骤 4：运行全量测试与构建**

运行：`npm test -w @agent/core`、`npm run build`
预期：全部通过。

- [ ] **步骤 5：提交**

```bash
git add -A
git commit -m "feat: guard compaction thrash and update docs"
```

---

## 自查

- **Spec 覆盖：** 70/85/90/30 预算、microcompact、turn 边界/digest、9 段摘要、摘要注入、runtime 接入、retention、fallback/thrash。外置/UI/审计留给 Plan 3。
- **类型一致性：** `TokenLimits` 新字段在任务 1 定义；`microcompactToolResults`、`selectCompactionBoundary`、`buildTurnDigest`、`buildSummaryPrompt`、`injectSummary`、`prepareContext` 都在后续任务使用前定义。
- **审查重点测试：** 摘要丢意图（任务 4/5）、边界工具对（任务 3）、压缩后不降反升（任务 6）、摘要计数（任务 5/7）、失败不阻塞（任务 8/10）。
- **不在本计划：** 外置/降级重排、UI 85% 警告/手动压缩、summary/transcript 清理策略、长任务 eval。它们属于 Plan 3。
