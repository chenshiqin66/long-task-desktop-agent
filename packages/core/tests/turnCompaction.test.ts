import { describe, expect, it } from "vitest";
import {
  buildTurnDigest,
  groupTurns,
  selectCompactionBoundary,
  type TurnGroup,
} from "../src/context/turnCompaction.js";
import type { Message, ToolCall } from "../src/types.js";

const created = "2026-11-30T00:00:00.000Z";

function user(id: string, turn: string, content = "go"): Message {
  return { id, session_id: "s", turn_id: turn, role: "user", content, created_at: created };
}

function assistant(id: string, turn: string, content: string): Message {
  return { id, session_id: "s", turn_id: turn, role: "assistant", content, created_at: created };
}

function assistantCall(
  id: string,
  turn: string,
  callId: string,
  name: string,
  args: Record<string, unknown>,
  content = "",
): Message {
  const call: ToolCall = {
    id: callId,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
  return {
    id,
    session_id: "s",
    turn_id: turn,
    role: "assistant",
    content,
    tool_calls: [call],
    created_at: created,
  };
}

function toolResult(id: string, turn: string, callId: string, name: string, content: string): Message {
  return {
    id,
    session_id: "s",
    turn_id: turn,
    role: "tool",
    name,
    tool_call_id: callId,
    content,
    created_at: created,
  };
}

function makeTurnGroups(n: number): TurnGroup[] {
  const groups: TurnGroup[] = [];
  for (let i = 1; i <= n; i += 1) {
    const turnId = `t${i}`;
    groups.push({
      turnId,
      messages: [
        user(`u${i}`, turnId, `user ${turnId}`),
        assistant(`a${i}b`, turnId, `body ${i}`),
        assistant(`a${i}c`, turnId, `note ${i}`),
        assistant(`a${i}d`, turnId, `end ${i}`),
      ],
    });
  }
  return groups;
}

function turnWithPair(turnId: string): TurnGroup {
  return {
    turnId,
    messages: [
      user(`u-${turnId}`, turnId, "user request"),
      assistantCall(`a-call-${turnId}`, turnId, `c-${turnId}`, "read", { path: "a.ts" }),
      toolResult(`r-${turnId}`, turnId, `c-${turnId}`, "read", "file body"),
      assistant(`a-end-${turnId}`, turnId, "assistant conclusion"),
    ],
  };
}

describe("groupTurns", () => {
  it("groups by turn_id in first-seen order and keeps tool pairs together", () => {
    const call = assistantCall("a1", "t1", "c1", "read", { path: "a.ts" });
    const result = toolResult("r1", "t2", "c1", "read", "body");
    const groups = groupTurns([
      user("u1", "t1", "first"),
      call,
      user("u2", "t2", "second"),
      result,
    ]);
    expect(groups.map((g) => g.turnId)).toEqual(["t1", "t2"]);
    const paired = groups.flatMap((g) => g.messages);
    const callIndex = paired.findIndex((m) => m.id === "a1");
    const resultIndex = paired.findIndex((m) => m.id === "r1");
    const sameGroup = groups.some(
      (g) => g.messages.some((m) => m.id === "a1") && g.messages.some((m) => m.id === "r1"),
    );
    expect(sameGroup).toBe(true);
    expect(resultIndex).toBe(callIndex + 1);
  });
});

describe("selectCompactionBoundary", () => {
  it("保留当前 turn、最近 2 个 user turn 和最新 10 条消息", () => {
    const groups = makeTurnGroups(5);
    const out = selectCompactionBoundary(groups, {
      currentTurnId: "t5",
      keepUserTurns: 2,
      keepMessages: 10,
      protectedIds: new Set(),
    });
    expect(out.old.map((g) => g.turnId)).toEqual(["t1", "t2"]);
    expect(out.recent.map((g) => g.turnId)).toEqual(["t3", "t4", "t5"]);
  });

  it("不拆散 tool call/result", () => {
    const groups = [turnWithPair("t1"), turnWithPair("t2")];
    const out = selectCompactionBoundary(groups, {
      currentTurnId: "t2",
      keepUserTurns: 0,
      keepMessages: 0,
      protectedIds: new Set(),
    });
    expect(out.old[0]!.messages.filter((m) => m.role === "tool")).toHaveLength(1);
  });

  it("边界落在 tool 往返中间时，整个往返归入最近集", () => {
    const groups = [turnWithPair("t1"), turnWithPair("t2")];
    // t1 has 4 messages, t2 has 4; keepMessages=6 starts at t1's tool result,
    // after the matching assistant tool_call.
    const out = selectCompactionBoundary(groups, {
      currentTurnId: "t2",
      keepUserTurns: 0,
      keepMessages: 6,
      protectedIds: new Set(),
    });
    expect(out.old.map((g) => g.turnId)).toEqual([]);
    expect(out.recent.map((g) => g.turnId)).toEqual(["t1", "t2"]);
    const recentTool = out.recent.flatMap((g) => g.messages);
    expect(recentTool.some((m) => m.id === "a-call-t1" && (m.tool_calls?.length ?? 0) > 0)).toBe(true);
    expect(recentTool.filter((m) => m.tool_call_id === "c-t1")).toHaveLength(1);
  });
});

describe("buildTurnDigest", () => {
  it("digest 保留 user 要求、assistant 结论和工具路径", () => {
    const text = buildTurnDigest([turnWithPair("t1")]);
    expect(text).toContain("user request");
    expect(text).toContain("assistant conclusion");
    expect(text).toContain("a.ts");
    expect(text).toContain("不是全文");
  });
});
