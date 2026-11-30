# 上下文生命周期评测

本文记录确定性长任务 fixture 的指标，以及用真实模型做质量评测时的跑法。质量评测、手动压缩 UI、摘要与 transcript 的自动清理尚未实现，只在文末列为开放项。

## 确定性 fixture

在 `@agent/core` 中运行：

```
npm test -w @agent/core -- tests/lifecycleEval.test.ts
```

`runLifecycleFixture` 生成 30 个 user / assistant / tool 轮，每轮调用一次 `prepareContext`（`compactAttempts` 每轮归零，模拟新的用户回合）。摘要回调返回固定短文本。本轮处理后的历史作为下一轮的输入，用来观察压缩后的工作上下文如何随回合增长，而不是每轮都把完整原文再送进去一遍。

每轮记录 `preTokens`、`postTokens`、`level`。汇总指标：

| 指标 | 含义 |
| --- | --- |
| `compactions` | `level` 为 `summary` 或 `fallback` 的回合数。不含 `microcompact` 和 `digest`。 |
| `maxPostTokens` | 发生 `summary` / `fallback` / `digest` 的回合里，`postTokens` 的最大值。 |
| `postTarget` | `postCompactTargetTokens`，约为窗口的 30%。 |
| `fullReReads` | 路径已被标成 `summarized` 后，读取护栏仍然放行整读的次数。应为 0。 |
| `summaryTokens` | 各轮 `prepareContext.summaryTokens` 之和。 |

`maxPostTokens` 只统计压缩回合：生命周期在大约 90% 才做 digest/摘要/裁剪，70%–90% 只做 microcompact，`postTokens` 可以暂时高于 30% 目标。把所有回合的 `postTokens` 都跟 30% 比，会把正常的中间态判失败。压缩之后应落到 `postTarget` 以内。

当前断言：30 轮内 `compactions <= 6`，`maxPostTokens <= postTarget`，`fullReReads === 0`。

## 真实模型评测的跑法

用真实模型跑完整长任务（不要只调用 `prepareContext`）时，建议按任务而不是按单轮收集：

- **tokens per completed task**：该任务从开始到 `done` 的 prompt + completion 总量（或按服务商账单字段）。
- **压缩次数**：该任务中 `level` 为 `summary` 或 `fallback` 的次数，也可附带 compact / `compact_thrash` trace 数。
- **重读率**：被护栏拒绝的整读次数，除以该任务全部 `read` 次数；成功的「已 summarized 仍整读」应视为回归。
- **任务成功率**：任务是否在预期步数/轮上限内完成，且最终答复满足预先写好的验收条件。

跑法建议：固定同一组长任务脚本、同一模型与窗口配置，先跑这个确定性 fixture 确认生命周期没有回归，再跑真实模型任务并写入上述四项。跨模型对比时，不要混用不同的 `contextWindowTokens` 或 `turnTokenLimit`。

## 开放项

以下内容本轮不实现，只作后续工作的入口：

- 真实模型的质量评测脚手架（自动跑任务、打分、出表）。
- 手动触发压缩的界面。
- 会话摘要与 overflow transcript 的自动清理。
