import { describe, expect, it } from "vitest";
import { assembleContext, buildSystemContent } from "../src/context/assemble.js";
import type { Message } from "../src/types.js";

function user(id: string, content: string, turn = "t1"): Message {
  return {
    id,
    session_id: "s",
    turn_id: turn,
    role: "user",
    content,
    created_at: "2026-11-30T00:00:00.000Z",
  };
}

describe("token assembly", () => {
  it("estimates and assembles with the same system string", () => {
    const systemInput = {
      systemPrompt: "SYSTEM",
      memory: "MEMORY",
      installedSkills: [{ name: "demo", description: "Demo skill" }],
      skillBodies: [],
      extraSystem: "REMINDER",
    };
    const built = buildSystemContent(systemInput);
    const out = assembleContext({
      ...systemInput,
      history: [],
      currentUser: user("u1", "hi"),
      budget: { historyTokenLimit: 100_000, toolResultKeepTokens: 50_000 },
    });
    expect(out.messages[0]?.role).toBe("system");
    expect(out.messages[0]?.content).toBe(built);
    expect(out.sourceIndices).toEqual([-1, 0]);
  });

  it("counts current-turn tool results by tokens and protects the latest batch", () => {
    const call = {
      id: "c1",
      type: "function" as const,
      function: { name: "read_file", arguments: JSON.stringify({ path: "a.ts" }) },
    };
    const history: Message[] = [
      user("u1", "go"),
      {
        id: "a1",
        session_id: "s",
        turn_id: "t1",
        role: "assistant",
        content: "",
        tool_calls: [call],
        created_at: "2026-11-30T00:00:01.000Z",
      },
    ];
    const current: Message = {
      id: "r1",
      session_id: "s",
      turn_id: "t1",
      role: "tool",
      name: "read_file",
      tool_call_id: "c1",
      tool_call_arguments: call.function.arguments,
      content: "x".repeat(20_000),
      created_at: "2026-11-30T00:00:02.000Z",
    };
    const out = assembleContext({
      systemPrompt: "S",
      history,
      currentUser: current,
      budget: { historyTokenLimit: 100_000, toolResultKeepTokens: 1 },
    });
    expect(out.messages.find((m) => m.tool_call_id === "c1")?.content).toBe(current.content);
    expect(out.sourceIndices).toEqual([-1, 0, 1, 2]);
  });
});
