# 上下文 UI、降级与评测实施计划

> **面向执行 agent：** 必须使用 superpowers:subagent-driven-development（推荐）或 superpowers:executing-plans 按任务执行本计划。步骤使用 `- [ ]` 复选框跟踪。

**目标：** 把压缩生命周期接到真实的降级顺序、UI 警告、trace/审计和长任务评测上，并归档旧 spec。

**架构：** Plan 2 的 `prepareContext` 已经在组装前完成压缩；本计划让 70% 的外置不再抢先、85% 有可见警告、`compact_thrash` 可观测，并用确定性 fixture 测长任务指标。

**技术栈：** TypeScript、Node 22、Vitest、Electron renderer。

**Spec：** `docs/superpowers/specs/2026-11-30-agent-context-and-tooling-master-design.md`

**计划序列：** 这是 Plan 3 / 3。它依赖 Plan 2 的 `TokenLimits` 新字段、`prepareContext` 返回值和 `compact_thrash` 标记。

## 全局约束

- 70% 不再外置旧对话；外置只在 `compactTrigger`（90%）之后、摘要 fallback 或硬闸门时发生。
- 85% 只发一次 `context_warning`，不自动压缩。
- `compact_thrash` 是可见警告/trace，不是静默失败。
- 手动压缩、摘要/transcript 自动清理、真实模型 eval 不在本计划；它们是开放项。
- 旧三份 11-30 spec 在本计划最后归档到 `docs/superpowers/specs/archive/`。
- 每个任务运行对应测试；最后 `npm test -w @agent/core`、`npm run build`。

## 审查重点

1. **70% 仍外置**：生命周期在 70-90% 之间正常 microcompact，不能被 `degrade.ts` 抢先外置；测试放在任务 1。
2. **警告重复**：同一 turn 只警告一次；摘要后不重复；测试放在任务 2。
3. **抖动静默**：`compact_thrash` 必须出现在事件/trace，主请求仍发送；测试放在任务 3。
4. **UI 文案误导**：模型页“软目标”必须改成“压缩后目标”，轮上限提示改成基于窗口；任务 4。
5. **归档断链**：移动旧 spec 后所有相对链接仍可解析；任务 6。

---

### 任务 1：降级不再在 70% 外置旧对话

**文件：**
- 修改：`packages/core/src/context/degrade.ts`
- 修改：`packages/core/src/context/tokenBudget.ts`（删除/停用 `offloadTriggerTokens`，或改为 `compactTriggerTokens`）
- 测试：`packages/core/tests/tokenDegrade.test.ts`

**接口：**
- 产出：`runFourLayerDegradation` 在 `requestTokenEstimate <= limits.compactTriggerTokens` 时直接返回 `normal`；只有超过压缩线才进入外置层。

- [ ] **步骤 1：写失败测试**

```ts
it("70-90% 不触发 offload，只返回 normal", async () => {
  const input = await inputFor(bigHistoryAt(0.8), [], { contextWindowTokens: 128_000, maxOutputTokens: 8_000 });
  const out = await runFourLayerDegradation(input);
  expect(out.kind).toBe("send");
  if (out.kind === "send") expect(out.level).toBe("normal");
});
it("超过压缩线才进入 offload", async () => {
  const input = await inputFor(bigHistoryAt(0.95), [], { contextWindowTokens: 128_000, maxOutputTokens: 8_000 });
  const out = await runFourLayerDegradation(input);
  expect(out.kind).toBe("send");
  if (out.kind === "send") expect(["offload", "content", "minimal", "no-tools"]).toContain(out.level);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/tokenDegrade.test.ts -v`
预期：FAIL，80% 输入仍返回 `offload`。

- [ ] **步骤 3：修改降级顺序**

把 `degrade.ts` 开头 `breakdown.requestTokenEstimate <= limits.offloadTriggerTokens` 改为 `<= limits.compactTriggerTokens`。删除 `offloadTriggerTokens` 的生成和 `TokenLimits` 字段；`TokenLifecycle` 只保留 `compactTriggerTokens`。更新 trace/测试里对 70% 的断言。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/tokenDegrade.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/degrade.ts packages/core/src/context/tokenBudget.ts packages/core/tests/tokenDegrade.test.ts
git commit -m "fix: let compaction own the 70-90% window"
```

---

### 任务 2：85% 上下文警告事件与 UI

**文件：**
- 修改：`packages/core/src/types.ts`（`RuntimeEvent` 增加 `context_warning`）
- 修改：`packages/core/src/runtime/agentRuntime.ts`（每个 turn 只发一次）
- 修改：`packages/app/src/renderer/main.ts`（显示警告）
- 测试：`packages/core/tests/lifecycleRuntime.test.ts`

**接口：**
- 产出：
  ```ts
  | {
      type: "context_warning";
      turn_id: string;
      code: "context_high" | "compact_thrash";
      message: string;
      used_tokens: number;
      warn_tokens: number;
    }
  ```

- [ ] **步骤 1：写失败测试**

```ts
it("85% 发一次 context_warning，摘要后不重复", async () => {
  const events: RuntimeEvent[] = [];
  const runtime = makeRuntimeAt(0.86, events);
  await runtime.run(userMessage());
  const warnings = events.filter((e) => e.type === "context_warning" && e.code === "context_high");
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.message).toContain("上下文");
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/lifecycleRuntime.test.ts -v`
预期：FAIL，事件不存在。

- [ ] **步骤 3：实现事件与 UI**

`AgentRuntime` 在 `prepareContext` 返回后，用 `preTokens > compactWarnTokens` 判断；每个 turn 一个 `contextWarned` 标记。`main.ts` 在事件循环里收到 `context_warning` 时用 `setStatus` 或 `app-toast` 显示一次，不写入 transcript。`explainPane` 不处理父会话警告。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/lifecycleRuntime.test.ts -v`
预期：PASS；手动打开应用看到一次黄色/提示状态。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/types.ts packages/core/src/runtime/agentRuntime.ts packages/app/src/renderer/main.ts packages/core/tests/lifecycleRuntime.test.ts
git commit -m "feat: warn once when context crosses 85%"
```

---

### 任务 3：`compact_thrash` 可见化

**文件：**
- 修改：`packages/core/src/context/lifecycle.ts`（返回 `traceReason`）
- 修改：`packages/core/src/runtime/agentRuntime.ts`（发 `context_warning` code `compact_thrash` + trace）
- 修改：`packages/app/src/renderer/main.ts`（状态/提示）
- 测试：`packages/core/tests/lifecycleRuntime.test.ts`

**接口：**
- 产出：`PrepareContextResult.traceReason?: "compact_thrash"`；runtime 在 fallback 时发警告，不阻塞发送。

- [ ] **步骤 1：写失败测试**

```ts
it("连续回填触发 compact_thrash 警告，主请求仍发送", async () => {
  const events: RuntimeEvent[] = [];
  const runtime = makeRuntimeWithRefillingHistory(events);
  await runtime.run(userMessage());
  expect(events.some((e) => e.type === "context_warning" && e.code === "compact_thrash")).toBe(true);
  expect(provider.chatCalls()).toBeGreaterThanOrEqual(1);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/lifecycleRuntime.test.ts -v`
预期：FAIL，没有 `compact_thrash` 事件。

- [ ] **步骤 3：实现可见化**

`prepareContext` 在 `compactAttempts >= 2` 时返回 `level:"fallback"`、`traceReason:"compact_thrash"`；runtime 写 `compact` trace，并发 `context_warning`。UI 显示「上下文反复回填，已改用确定性裁剪」，不把它当 `done`。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/lifecycleRuntime.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/src/context/lifecycle.ts packages/core/src/runtime/agentRuntime.ts packages/app/src/renderer/main.ts packages/core/tests/lifecycleRuntime.test.ts
git commit -m "feat: surface compaction thrash"
```

---

### 任务 4：模型页文案与轮上限提示

**文件：**
- 修改：`packages/app/src/renderer/index.html`
- 修改：`packages/app/src/renderer/models.ts`
- 测试：手动 smoke + `npm run build`

**接口：**
- 产出：`contextTargetTokens` 标签为「压缩后目标」；`turnTokenLimit` placeholder 为「留空 = 窗口 × 4」。

- [ ] **步骤 1：写检查**

```text
In index.html: 软目标 contextTargetTokens -> 压缩后目标 contextTargetTokens
In index.html: 留空 = 软目标 × 4 -> 留空 = 窗口 × 4
In models.ts: "软目标" -> "压缩后目标"
```

- [ ] **步骤 2：修改**

更新 `index.html` 和 `models.ts` 的 label/validation message；不要改字段名，避免一次迁移太多。`contextTargetTokens` 仍是配置字段，语义已经由 Plan 2 改为压缩后目标。

- [ ] **步骤 3：构建**

运行：`npm run build`
预期：通过。

- [ ] **步骤 4：手动 smoke**

打开应用 → 模型页 → 编辑文本模型：确认文案为「压缩后目标」；轮上限 placeholder 为「留空 = 窗口 × 4」；保存/重载不丢值。

- [ ] **步骤 5：提交**

```bash
git add packages/app/src/renderer/index.html packages/app/src/renderer/models.ts
git commit -m "ui: label the post-compaction target"
```

---

### 任务 5：长任务评测 fixture

**文件：**
- 新建：`packages/core/tests/lifecycleEval.test.ts`
- 新建：`docs/context-eval.md`
- 测试：`npm test -w @agent/core -- tests/lifecycleEval.test.ts`

**接口：**
- 产出：确定性长任务 fixture：模拟 30 个 turn、每次 `prepareContext`；记录 `preTokens`/`postTokens`/`level`；断言压缩次数、post target、没有整读重读。

- [ ] **步骤 1：写失败测试**

```ts
it("30 轮长任务：压缩次数有界，post 不超 30%", async () => {
  const metrics = await runLifecycleFixture({ turns: 30, summary: async () => ({ text: "S" }) });
  expect(metrics.compactions).toBeLessThanOrEqual(6);
  expect(metrics.maxPostTokens).toBeLessThanOrEqual(metrics.postTarget);
  expect(metrics.fullReReads).toBe(0);
});
```

- [ ] **步骤 2：运行测试，确认失败**

运行：`npm test -w @agent/core -- tests/lifecycleEval.test.ts -v`
预期：FAIL，fixture 不存在。

- [ ] **步骤 3：实现 fixture 与指标文档**

fixture 用 `Message` 生成 30 个 user/assistant/tool 轮，fake summary 返回固定文本；每轮调用 `prepareContext`，统计：
- `compactions`（level summary/fallback 次数）
- `maxPostTokens`
- `fullReReads`（read guard 拒绝整读次数）
- `summaryTokens` 总量
`docs/context-eval.md` 记录这些指标和真实模型 eval 的跑法（tokens per completed task、压缩次数、重读率、任务成功率）。

- [ ] **步骤 4：运行测试，确认通过**

运行：`npm test -w @agent/core -- tests/lifecycleEval.test.ts -v`
预期：PASS。

- [ ] **步骤 5：提交**

```bash
git add packages/core/tests/lifecycleEval.test.ts docs/context-eval.md
git commit -m "test: add lifecycle long-task fixture"
```

---

### 任务 6：归档旧 spec、更新文档、最终验收

**文件：**
- 移动：`docs/superpowers/specs/2026-11-30-token-context-engine-design.md` → `docs/superpowers/specs/archive/`
- 移动：`docs/superpowers/specs/2026-11-30-search-first-precision-reading-design.md` → `archive/`
- 移动：`docs/superpowers/specs/2026-11-30-context-lifecycle-v2-design.md` → `archive/`
- 修改：`docs/superpowers/specs/2026-11-30-agent-context-and-tooling-master-design.md`（链接改 `archive/...`）
- 修改：`docs/architecture.md`、`README.md`、`docs/tools-and-permissions.md`、`docs/system-review-questions.md`
- 测试：`npm test -w @agent/core`、`npm run build`

**接口：**
- 产出：active specs 里只剩 master + archive；所有链接可解析；文档描述新工具/阈值/摘要。

- [ ] **步骤 1：扫描链接**

运行：`rg -n "2026-11-30-(token-context-engine|search-first-precision-reading|context-lifecycle-v2)" docs README.md`
预期：所有引用都能改成 `archive/...` 或 master。

- [ ] **步骤 2：移动并改链接**

`git mv` 三份到 `docs/superpowers/specs/archive/`；master 的引用表改成 `archive/...`；旧 spec 顶部横幅指向 `../agent-context-and-tooling-master-design.md`。更新 architecture/README/tools/system-review 的工具名、25k read、70/85/90/30、摘要注入。

- [ ] **步骤 3：全量测试**

运行：`npm test -w @agent/core`
预期：全部通过。

- [ ] **步骤 4：构建**

运行：`npm run build`
预期：通过。

- [ ] **步骤 5：提交**

```bash
git add -A
git commit -m "docs: archive old specs and finish context lifecycle"
```

---

## 自查

- **Spec 覆盖：** 70% 不再外置、85% 警告、compact_thrash、模型页文案、长任务 fixture、旧 spec 归档、文档同步。手动压缩、摘要/transcript 自动清理、真实模型 eval 留给开放项。
- **类型一致性：** `context_warning` 事件在 `types.ts` 定义后由 runtime/app 使用；`compactTriggerTokens` 由 Plan 2 定义；`traceReason` 由 Plan 2 返回。
- **审查重点测试：** 70-90% 不 offload（任务 1）、警告只一次（任务 2）、thrash 可见（任务 3）、文案/链接（任务 4/6）。
- **不在本计划：** 手动压缩 UI、摘要/transcript 自动清理、真实模型质量 eval。它们是 master 的开放项。
