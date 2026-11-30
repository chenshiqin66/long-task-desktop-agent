import { describe, expect, it } from "vitest";
import { MICROCOMPACT_KEEP_RESULTS, microcompactToolResults } from "../src/context/microcompact.js";
import type { RetentionSink } from "../src/context/assemble.js";
import type { Message, ToolCall } from "../src/types.js";

const created = "2026-11-30T00:00:00.000Z";

function user(id: string, turn: string, content = "go"): Message {
  return { id, session_id: "s", turn_id: turn, role: "user", content, created_at: created };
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
    session_id: "s",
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
    session_id: "s",
    turn_id: turn,
    role: "tool",
    name,
    tool_call_id: callId,
    content,
    created_at: created,
  };
}

describe("microcompactToolResults", () => {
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

  it("cleared stub names the tool, path or command, and original character count", () => {
    const messages = [
      user("u1", "t1"),
      assistantCall("a1", "t1", "c1", "read", { path: "a.ts" }),
      toolResult("r1", "t1", "c1", "read", "x".repeat(5000)),
      user("u2", "t2"),
      assistantCall("a2", "t2", "c2", "read", { path: "b.ts" }),
      toolResult("r2", "t2", "c2", "read", "y"),
    ];
    const stub = outContent(messages, "c1");
    expect(stub).toContain("read");
    expect(stub).toContain("a.ts");
    expect(stub).toContain("5000");
    expect(stub).toContain("read");
    expect(stub).toMatch(/grep/);
    expect(stub).toMatch(/explore/);
    expect(messages.find((m) => m.tool_call_id === "c1")?.content).toBe("x".repeat(5000));
    expect(messages.find((m) => m.role === "user" && m.id === "u1")?.content).toBe("go");
  });

  it("does not clear ask_user, task tools, or subagent results", () => {
    const messages = [
      user("u1", "t1"),
      assistantCall("a1", "t1", "ask1", "ask_user", { question: "ok?" }),
      toolResult("rask", "t1", "ask1", "ask_user", "yes"),
      assistantCall("a2", "t1", "task1", "task_list", {}),
      toolResult("rtask", "t1", "task1", "task_list", "No tasks."),
      assistantCall("a3", "t1", "sub1", "subagent", { prompt: "look" }),
      toolResult("rsub", "t1", "sub1", "subagent", "done"),
      assistantCall("a4", "t1", "c1", "read", { path: "a.ts" }),
      toolResult("r1", "t1", "c1", "read", "x".repeat(100)),
      user("u2", "t2"),
      assistantCall("a5", "t2", "c2", "read", { path: "b.ts" }),
      toolResult("r2", "t2", "c2", "read", "y"),
    ];
    const out = microcompactToolResults({ messages, currentTurnId: "t2" });
    expect(out.clearedCalls).toEqual(["c1"]);
    expect(out.messages.find((m) => m.tool_call_id === "ask1")?.content).toBe("yes");
    expect(out.messages.find((m) => m.tool_call_id === "task1")?.content).toBe("No tasks.");
    expect(out.messages.find((m) => m.tool_call_id === "sub1")?.content).toBe("done");
    expect(out.messages.find((m) => m.tool_call_id === "c1")?.content).toContain("cleared");
    expect(out.messages.find((m) => m.tool_call_id === "c2")?.content).toBe("y");
  });

  it("keeps the current turn latest batch and the most recent keep-count results", () => {
    expect(MICROCOMPACT_KEEP_RESULTS).toBe(5);
    const messages: Message[] = [user("u1", "t2")];
    for (let i = 1; i <= 7; i += 1) {
      messages.push(assistantCall(`a${i}`, "t2", `c${i}`, "read", { path: `f${i}.ts` }));
      messages.push(toolResult(`r${i}`, "t2", `c${i}`, "read", "z".repeat(200)));
    }
    const out = microcompactToolResults({ messages, currentTurnId: "t2" });
    expect(out.changed).toBe(true);
    expect(out.clearedCalls).toEqual(["c1", "c2"]);
    expect(out.messages.find((m) => m.tool_call_id === "c1")?.content).toContain("cleared");
    expect(out.messages.find((m) => m.tool_call_id === "c2")?.content).toContain("cleared");
    for (const id of ["c3", "c4", "c5", "c6", "c7"]) {
      expect(out.messages.find((m) => m.tool_call_id === id)?.content).toBe("z".repeat(200));
    }
  });

  it("returns unchanged messages when there is nothing to clear", () => {
    const messages = [
      user("u2", "t2"),
      assistantCall("a2", "t2", "c2", "read", { path: "b.ts" }),
      toolResult("r2", "t2", "c2", "read", "y"),
    ];
    const out = microcompactToolResults({ messages, currentTurnId: "t2" });
    expect(out.changed).toBe(false);
    expect(out.clearedCalls).toEqual([]);
    expect(out.messages.find((m) => m.tool_call_id === "c2")?.content).toBe("y");
  });

  it("notifies retention when a read result is cleared", () => {
    const elided: unknown[] = [];
    const retention: RetentionSink = {
      onElided(...args) {
        elided.push(args);
      },
      onDropped() {},
      onForcedSummary() {},
      onOffloaded() {},
    };
    const messages = [
      user("u1", "t1"),
      assistantCall("a1", "t1", "c1", "read", { path: "a.ts" }),
      toolResult("r1", "t1", "c1", "read", "x".repeat(5000)),
      user("u2", "t2"),
      assistantCall("a2", "t2", "c2", "grep", { path: ".", pattern: "x" }),
      toolResult("r2", "t2", "c2", "grep", "hit"),
    ];
    const out = microcompactToolResults({ messages, currentTurnId: "t2", retention });
    expect(out.clearedCalls).toEqual(["c1"]);
    expect(elided).toEqual([["read", { path: "a.ts" }, "c1", "t1", "compacted"]]);
  });
});

function outContent(messages: Message[], callId: string): string {
  const out = microcompactToolResults({ messages, currentTurnId: "t2" });
  return String(out.messages.find((m) => m.tool_call_id === callId)?.content ?? "");
}
