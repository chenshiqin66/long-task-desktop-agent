import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assembleContext } from "../src/context/assemble.js";
import {
  parseAskUserArgs,
  ASK_USER_TEXT_MAX,
  ASK_USER_RAW_ARGS_MAX,
  ASK_USER_DISCARD_HINT,
} from "../src/tools/askUserTool.js";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import type { LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import type { Message, ToolCall, AgentConfig } from "../src/types.js";
import { DEFAULT_AGENT_CONFIG } from "../src/types.js";
import { rmWorkspace } from "./rmWorkspace.js";

function askAssistant(argumentsText: string): Message {
  const call: ToolCall = {
    id: "call_ask",
    type: "function",
    function: { name: "ask_user", arguments: argumentsText },
  };
  return {
    id: "a",
    session_id: "s",
    turn_id: "t",
    role: "assistant",
    content: "",
    tool_calls: [call],
    created_at: "2026-12-01T00:00:00.000Z",
  };
}

function askTool(content: string, isError = true): Message {
  return {
    id: "tool",
    session_id: "s",
    turn_id: "t",
    role: "tool",
    name: "ask_user",
    tool_call_id: "call_ask",
    content,
    is_error: isError,
    created_at: "2026-12-01T00:00:01.000Z",
  };
}

function config(): AgentConfig {
  return {
    baseUrl: "http://localhost",
    model: "test",
    apiKey: "sk-test",
    ...DEFAULT_AGENT_CONFIG,
    contextWindowTokens: 128_000,
  };
}

describe("ask_user 300-character cap", () => {
  it("exports a 300-character text cap and a raw-argument hard cap", () => {
    expect(ASK_USER_TEXT_MAX).toBe(300);
    expect(ASK_USER_RAW_ARGS_MAX).toBe(2048);
    expect(ASK_USER_DISCARD_HINT).toContain("参数已丢弃，请用不超过 300 字重新提问");
  });

  it("accepts a question plus options that total exactly 300 characters", () => {
    const parsed = parseAskUserArgs({
      question: "Q".repeat(250),
      options: ["A".repeat(50)],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.call.question.length + parsed.call.options.join("").length).toBe(300);
  });

  it("rejects when trimmed question plus all option text exceeds 300 characters", () => {
    const parsed = parseAskUserArgs({
      question: "Q".repeat(200),
      options: ["A".repeat(50), "B".repeat(51)],
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.length).toBeLessThan(200);
    expect(parsed.error).toContain(ASK_USER_DISCARD_HINT);
  });

  it("counts only question and option text, not JSON punctuation", () => {
    const raw = JSON.stringify({
      question: "Q".repeat(200),
      options: ["A".repeat(100)],
    });
    expect(raw.length).toBeGreaterThan(300);
    const parsed = parseAskUserArgs(raw);
    expect(parsed.ok).toBe(true);
  });

  it("rejects a raw argument string over the hard cap before parsing, with a short error", () => {
    const raw = `{"question":"${"x".repeat(ASK_USER_RAW_ARGS_MAX)}"}`;
    expect(raw.length).toBeGreaterThan(ASK_USER_RAW_ARGS_MAX);
    const parsed = parseAskUserArgs(raw);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.length).toBeLessThan(200);
    expect(parsed.error).toContain(ASK_USER_DISCARD_HINT);
    expect(parsed.error).not.toContain("x".repeat(40));
  });

  it("returns a short error for invalid JSON and does not echo the raw body", () => {
    const raw = `{"question":"${"y".repeat(400)}`;
    const parsed = parseAskUserArgs(raw);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.length).toBeLessThan(200);
    expect(parsed.error).toContain(ASK_USER_DISCARD_HINT);
    expect(parsed.error).not.toContain("y".repeat(40));
  });

  it("still elides leftover oversized ask_user arguments on the outbound copy", () => {
    const huge = `{"question":"${"z".repeat(4000)}`;
    const assistant = askAssistant(huge);
    const assembled = assembleContext({
      systemPrompt: "sys",
      history: [assistant],
      currentUser: askTool("ask_user 参数已丢弃，请用不超过 300 字重新提问。"),
      budget: { historyTokenLimit: 100_000, toolResultKeepTokens: 50_000 },
    });
    const sent = assembled.messages.find((m) => m.role === "assistant");
    const outbound = sent?.tool_calls?.[0]?.function.arguments ?? "";
    expect(outbound.length).toBeLessThan(500);
    expect(outbound).not.toContain("z".repeat(40));
    const note = JSON.parse(outbound).note as string;
    expect(note).toMatch(/省略/);
    expect(note).toContain("系统说明");
    expect(assistant.tool_calls?.[0]?.function.arguments).toBe(huge);
  });
});

describe("ask_user failed arguments stay out of jsonl", () => {
  let workspace: string;
  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-ask-receipt-"));
  });
  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("does not persist oversized or invalid ask_user arguments in the session transcript", async () => {
    const huge = `{"question":"${"z".repeat(3000)}`;
    let calls = 0;
    const provider: LlmProvider = {
      chatStream() {
        calls += 1;
        if (calls === 1) {
          return (async function* () {
            const chunk: LlmStreamChunk = {
              type: "tool_call_delta",
              tool_call: {
                id: "call_ask",
                type: "function",
                function: { name: "ask_user", arguments: huge },
              },
            };
            yield chunk;
          })();
        }
        return (async function* () {
          yield { type: "text" as const, text: "done" };
        })();
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider });
    const meta = await rt.createSession();
    await rt.submit(meta.session_id, "问");
    const msgs = await rt.loadMessages(meta.session_id);
    const assistant = msgs.find((m) => m.role === "assistant" && m.tool_calls?.length);
    const storedArgs = assistant?.tool_calls?.[0]?.function.arguments ?? "";
    expect(storedArgs).not.toContain("z".repeat(40));
    expect(storedArgs.length).toBeLessThan(500);
    expect(storedArgs).toContain(ASK_USER_DISCARD_HINT);
    const tool = msgs.find((m) => m.role === "tool" && m.name === "ask_user");
    expect(tool?.is_error).toBe(true);
    expect(tool?.content).toContain(ASK_USER_DISCARD_HINT);
    expect(tool?.content).not.toContain("z".repeat(40));
    expect(tool?.tool_call_arguments ?? "").not.toContain("z".repeat(40));
    const artifacts = await rt.loadSessionArtifacts(meta.session_id);
    const blob = JSON.stringify(artifacts);
    expect(blob).not.toContain("z".repeat(40));
  });
});
