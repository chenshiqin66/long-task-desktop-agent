# Claude Code 上下文压缩研究

日期：2026-11-30

> 这是研究笔记，不是规范。Claude Code 闭源；官方文档确认的行为与社区逆向/观察到的实现细节会分开标注。版本差异可能存在。

## 1. 一句话结论

Claude Code 不是“到阈值就删旧消息”，而是一条分层流水线：

```text
token 监控
  → microcompact（清旧工具结果，不调模型）
  → 接近上限时 full compaction（模型生成 9 段摘要）
  → 摘要 + 最近消息继续
  → 压缩后恢复文件/指令
  → 失败/回填保护
```

## 2. 阈值：85% 是提醒，不是压缩点

- **官方文档**：默认在模型上下文上限触发自动压缩；可用 `/autocompact 500k`、`autoCompactWindow`、`CLAUDE_CODE_AUTO_COMPACT_WINDOW` 提前；最小窗口 100K；1M native 模型默认约 967K 压缩；Sonnet/Opus 4.6 无 extended context 时 200K 边界。
- **社区逆向**：`calculateTokenWarningState` 在 `ratio > 0.85` 返回 warning，`ratio > 0.95` 返回 critical/forced；刚好 85% 还是 normal，刚好 95% 还是 warning。也就是说，**85% 开始提醒，95% 左右强制压缩**，不是 85% 就直接压缩。
- 结论：不要把 85% 当成压缩触发点；它是 warning。真正压缩更晚，留出摘要调用的空间。

## 3. 分层压缩

### 3.1 Microcompact（轻量层）

- 清掉旧的工具结果，保留最近约 5 条；原始内容仍在 JSONL，只是不再发给 API。
- 有按时间的 microcompact，也有利用 prompt cache 的 cached microcompact；社区报告称它会在每次 API 调用时静默运行。
- 官方工程文章把“tool result clearing”称为最轻的压缩方式：旧工具输出是明显的死重量，先清它，往往不用做完整摘要。
- 特点：不调模型、便宜、可逆（原文还在盘上）；但用户可能感觉“上下文悄悄变少了”。

### 3.2 Session memory compact（可选层）

- 社区观察：保留约 40k token 的最近消息，用会话记忆/摘要文件承载更早内容；受 feature flag 控制。
- 这一层不是所有版本/配置都开；作为参考，不作为必选。

### 3.3 Full compaction（完整层）

- 在 compact boundary 切开：保留最近约 10 条消息；不拆散 tool call / tool result；保留最近明确的用户指令。
- 把旧对话交给模型生成结构化摘要；`TEXT ONLY`，不调用工具；先 `<analysis>` 草稿，再 `<summary>`；最后剥掉 `<analysis>`。
- 摘要作为 `[Conversation History Summary]` 用户消息注入，后面接保留的最近消息。
- 支持 `/compact focus on ...`、CLAUDE.md 的 Compact Instructions、PreCompact hooks。

## 4. 摘要提示词结构

逆向/重构的 prompt（非官方）要求 9 段：

1. **Primary Request and Intent**：所有明确请求/意图。
2. **Key Technical Concepts**：技术、框架、模式。
3. **Files and Code Sections**：读/改/创建的文件，路径、行号、关键代码片段。
4. **Errors and Fixes**：错误与修复。
5. **Problem Solving**：已解决/正在排查的问题。
6. **All User Messages**：逐条保留每个非工具结果的 user 消息；明确说这是为了防止意图漂移。
7. **Pending Tasks**：未完成工作。
8. **Current Work**：压缩前正在做什么，具体到文件/命令。
9. **Optional Next Step**：只在和最近 user 请求直接一致时给出。

其他规则：

- 先写 `<analysis>`（按时间逐条分析），再写 `<summary>`；最终只保留 summary。
- 禁止调用任何工具；提示说“工具调用会被拒绝，会浪费你唯一的一轮”。
- 支持 custom instructions / focus。
- 部分压缩变体：只压最近消息，或只压较早上下文；后者把 Current Work 换成 Work Completed，把 Next Step 换成 Context for Continuing Work。

## 5. 压缩后恢复

官方文档的 “What survives compaction”：

- system prompt、output style 继续生效；
- 项目根 CLAUDE.md、unscoped rules、auto memory、skill descriptions 重新注入；
- plan mode 的计划、git status 快照重新注入；
- 最近读/改过的文件最多重读 5 个，按修改时间从新到旧；
- 超过 5,000 token 的文件只恢复路径引用（`Referenced file`），不恢复正文；
- 大技能正文截断到每技能 5,000 token / 总 25,000 token；
- 后台命令/子代理继续运行，并提醒模型哪些还在跑；
- SessionStart hooks 可重新注入上下文。

## 6. 失败与回填保护

- 摘要失败/超时/空：回退标准流式请求；不把半截摘要当完整摘要。
- 如果单个文件/工具输出大到“摘要完立刻又满”，Claude Code 几次后停止自动压缩并显示 thrashing error，而不是无限循环。
- 官方建议：过度激进的压缩会丢掉“后来才发现重要”的细节；先在复杂轨迹上最大化 recall，再提高 precision。

## 7. 成本与质量

- 完整摘要本身是额外模型调用：旧历史作为输入，摘要作为输出；旧历史越大，成本越高。
- 压缩后保留摘要 + 最近消息 + 少量文件；不是“只留一句摘要”。
- 压缩触发越晚，摘要次数越少，但单次请求上下文越大；这是成本/连续性的直接取舍。
- Microcompact 免费且先做，可以显著降低完整摘要的输入成本。

## 8. 对我们终局设计的启示

### 应该吸收

- 分层：microcompact → 结构化 digest → LLM 摘要 → 外置/硬闸门；不要一个函数整轮删。
- 晚触发：85% 警告，90-95% 压缩；不要 25% 就压。
- 摘要 9 段，**All User Messages 逐条保留**；Current Work / Next Step 具体化。
- 摘要 + 最近消息，不是摘要单独；保留工具调用/结果配对和最近用户指令。
- 压缩后恢复：system/指令/memory/skills 重建；文件路径/行号保留；必要时重读小文件/区间。
- 回填保护：`compact_thrash`，不无限循环。
- 过度压缩警告：先 recall 后 precision。

### 应该改造

- **阈值**：Claude Code 是 85% warning / 95% forced；我们建议 85% warning / 90% compact，给摘要调用留更多 headroom；可配置到 95%。
- **保留消息数**：Claude Code 保留最近约 10 条；我们的工具循环一条 turn 可能有很多消息，按“最近 2 个 user turn + 最新 10 条 + 最新批次”取并集，而不是死守 10 条。
- **重读文件**：Claude Code 重读最多 5 个文件；我们搜索优先，最多 5 个小文件/区间，总数不超过压缩后目标的 20%；大文件只给路径/行号，不整读。
- **25% 目标**：Claude Code 不在 25% 压缩；我们的 `contextTargetTokens` 要从“每请求目标”改成“压缩后目标”，正常请求允许长到 90%。
- **70% 外置**：Claude Code 先清工具结果，不先搬旧对话；我们的 70% 只做 microcompact，offload 只在摘要 fallback/硬闸门用。
- **摘要模型**：Claude Code 用当前模型；我们可以先用当前生文模型，后续再考虑单独配置更便宜的摘要模型。
- **摘要注入**：Claude Code 用 `[Conversation History Summary]` 用户消息；我们可以照做，但必须让 `countUserTurns` / `firstUserId` 忽略它，并加入 `protectIds`。
- **成本**：Claude Code 是订阅/额度体系；我们是自带 API key，必须把“每完成任务 token 成本”作为指标，不能只看单请求。

### 终局建议的压缩参数

```text
microcompact     70% inputTokenLimit   // 只清旧工具结果
warning          85% inputTokenLimit
full compaction  90% inputTokenLimit   // 可配置 70–95%
post target      30% contextWindow     // 摘要 + 最近消息
hard gate        100% inputTokenLimit
```

压缩后目标 30%，是为了给下一段增长留空间；不能压到 89% 就停，否则下一次请求立刻再压。

## 9. 来源

- 官方：[Explore the context window](https://code.claude.com/docs/en/context-window)
- 官方：[Model configuration / auto-compact thresholds](https://code.claude.com/docs/en/model-config)
- 官方：[How Claude Code works / When context fills up](https://code.claude.com/docs/en/how-claude-code-works)
- 官方工程文章：[Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- 官方：[Tools reference](https://code.claude.com/docs/en/tools-reference)
- 逆向/社区（85/95、keep newest 10、summary prompt 细节，非官方）：[claude-code-design-guide](https://github.com/6551Team/claude-code-design-guide/blob/main/part5/15-compact_en.md)
- 逆向/社区（summary prompt 重构）：[agentic-ai-prompt-research](https://github.com/Leonxlnx/agentic-ai-prompt-research/blob/main/prompts/21_compact_service.md)
- 社区（microcompact / 静默清理报告）：[GitHub issue #42542](https://github.com/anthropics/claude-code/issues/42542)
