import { describe, expect, it } from "vitest";
import { prepareContext } from "../src/context/lifecycle.js";
import { SUMMARY_MARKER } from "../src/context/summaryInjection.js";
import type { SummaryStore, SummaryRecord } from "../src/context/summaryStore.js";
import type { TokenLimits } from "../src/context/tokenBudget.js";
import type { Message, ToolCall } from "../src/types.js";

const created = "2026-11-30T00:00:00.000Z";

function user(id: string, turn: string, content = "go"): Message {
  return { id, session_id: "s1", turn_id: turn, role: "user", content, created_at: created };
}

function assistant(id: string, turn: string, content: string): Message {
  return { id, session_id: "s1", turn_id: turn, role: "assistant", content, created_at: created };
}

function assistantCall(
  id: string,
  turn: string,
  callId: string,
  name: string,
  args: Record<string, unknown>,
): Message {
  const call: ToolCall = {
    id: callId,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
  return {
    id,
    session_id: "s1",
    turn_id: turn,
    role: "assistant",
    content: "",
    tool_calls: [call],
    created_at: created,
  };
}

function toolResult(id: string, turn: string, callId: string, name: string, content: string): Message {
  return {
    id,
    session_id: "s1",
    turn_id: turn,
    role: "tool",
    name,
    tool_call_id: callId,
    content,
    created_at: created,
  };
}

function makeLimits(opts: {
  microCompactTriggerTokens: number;
  compactTriggerTokens: number;
  postCompactTargetTokens: number;
}): TokenLimits {
  const input = Math.max(opts.compactTriggerTokens * 2, 1_000);
  const post = opts.postCompactTargetTokens;
  return {
    contextWindowTokens: 8_000,
    maxOutputTokens: 256,
    activeOutputTokens: 256,
    windowSafetyTokens: 0,
    inputTokenLimit: input,
    microCompactTriggerTokens: opts.microCompactTriggerTokens,
    compactWarnTokens: Math.floor((opts.microCompactTriggerTokens + opts.compactTriggerTokens) / 2),
    compactTriggerTokens: opts.compactTriggerTokens,
    postCompactTargetTokens: post,
    normalHistoryLimit: input,
    postCompactHistoryLimit: post,
    toolResultKeepTokens: Math.max(1, Math.floor(post / 2)),
    turnTokenLimit: 10_000,
    offloadTriggerTokens: opts.microCompactTriggerTokens,
    contextTargetTokens: post,
    historyTokenLimit: post,
  };
}

function smallLimits(): TokenLimits {
  return makeLimits({
    microCompactTriggerTokens: 10_000,
    compactTriggerTokens: 20_000,
    postCompactTargetTokens: 3_000,
  });
}

function compactLimits(): TokenLimits {
  return makeLimits({
    microCompactTriggerTokens: 80,
    compactTriggerTokens: 400,
    postCompactTargetTokens: 500,
  });
}

function smallHistory(): Message[] {
  return [user("u0", "t0", "hello"), assistant("a0", "t0", "hi")];
}

function bigHistory(): Message[] {
  const messages: Message[] = [];
  for (let i = 1; i <= 15; i += 1) {
    const body = i <= 10 ? "x".repeat(800) : "ok";
    messages.push(user(`u${i}`, `t${i}`, body));
    messages.push(assistant(`a${i}`, `t${i}`, body));
  }
  return messages;
}

function fakeStore(): SummaryStore {
  const records: SummaryRecord[] = [];
  return {
    async loadLatest(sessionId: string) {
      for (let i = records.length - 1; i >= 0; i -= 1) {
        if (records[i]?.sessionId === sessionId) return records[i]!;
      }
      return null;
    },
    async save(record: SummaryRecord) {
      records.push(record);
    },
  };
}

describe("prepareContext", () => {
  it("低于 70% 不压缩", async () => {
    const history = smallHistory();
    const out = await prepareContext({
      history,
      currentUser: user("u", "t"),
      fixedTokens: 0,
      limits: smallLimits(),
      currentTurnId: "t",
      summaryStore: fakeStore(),
    });
    expect(out.level).toBe("normal");
    expect(out.history).toEqual(smallHistory());
  });

  it("超过 90% 调用摘要并降到 30% 左右", async () => {
    const limits = compactLimits();
    const out = await prepareContext({
      history: bigHistory(),
      currentUser: user("u", "t"),
      fixedTokens: 0,
      limits,
      currentTurnId: "t",
      summary: async () => ({ text: "summary" }),
      summaryStore: fakeStore(),
    });
    expect(out.level).toBe("summary");
    expect(out.history.some((m) => m.content.includes(SUMMARY_MARKER))).toBe(true);
    expect(out.postTokens).toBeLessThanOrEqual(limits.postCompactTargetTokens);
  });

  it("摘要失败回退 digest/删除", async () => {
    const limits = compactLimits();
    const out = await prepareContext({
      history: bigHistory(),
      currentUser: user("u", "t"),
      fixedTokens: 0,
      limits,
      currentTurnId: "t",
      summary: async () => {
        throw new Error("boom");
      },
      summaryStore: fakeStore(),
    });
    expect(out.level).toBe("fallback");
    expect(out.postTokens).toBeLessThanOrEqual(limits.compactTriggerTokens);
  });

  it("超过 70% 且低于 90% 时只做 microcompact", async () => {
    const limits = makeLimits({
      microCompactTriggerTokens: 80,
      compactTriggerTokens: 5_000,
      postCompactTargetTokens: 1_000,
    });
    const history = [
      user("u1", "t1"),
      assistantCall("a1", "t1", "c1", "read", { path: "a.ts" }),
      toolResult("r1", "t1", "c1", "read", "x".repeat(2_000)),
      user("u2", "t2"),
    ];
    const out = await prepareContext({
      history,
      currentUser: user("u", "t2"),
      fixedTokens: 0,
      limits,
      currentTurnId: "t2",
      summaryStore: fakeStore(),
    });
    expect(out.level).toBe("microcompact");
    expect(out.history.find((m) => m.tool_call_id === "c1")?.content).toContain("cleared");
    expect(out.history.find((m) => m.id === "u2")?.content).toBe("go");
    expect(out.postTokens).toBeLessThan(out.preTokens);
  });

  it("连续回填时第二次后不再摘要", async () => {
    let summaryCalls = 0;
    const out = await prepareContext({
      ...bigInput(),
      compactAttempts: 2,
      summary: async () => {
        summaryCalls += 1;
        return { text: "summary" };
      },
    });
    expect(out.level).toBe("fallback");
    expect(out.traceReason).toBe("compact_thrash");
    expect(summaryCalls).toBe(0);
  });
});

function bigInput() {
  return {
    history: bigHistory(),
    currentUser: user("u", "t"),
    fixedTokens: 0,
    limits: compactLimits(),
    currentTurnId: "t",
    summary: async () => ({ text: "summary" }),
    summaryStore: fakeStore(),
  };
}
