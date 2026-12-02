import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import type { LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import type { AgentConfig, RuntimeEvent, TraceEvent } from "../src/types.js";
import { DEFAULT_AGENT_CONFIG } from "../src/types.js";
import { rmWorkspace } from "./rmWorkspace.js";

function config(): AgentConfig {
  return {
    baseUrl: "http://localhost",
    model: "test",
    apiKey: "sk-test",
    ...DEFAULT_AGENT_CONFIG,
    contextWindowTokens: 128_000,
  };
}

function scripted(responses: LlmStreamChunk[][]): LlmProvider {
  let n = 0;
  return {
    chatStream() {
      const parts = responses[n] ?? [{ type: "text", text: "done" }];
      n += 1;
      return (async function* () {
        for (const part of parts) yield part;
      })();
    },
  };
}

describe("reasoning stream in the runtime", () => {
  let workspace = "";
  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-reasoning-"));
  });
  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("emits reasoning, keeps it out of messages.jsonl, and stores it on the trace only", async () => {
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider: scripted([
        [
          { type: "reasoning", text: "先想一步。" },
          { type: "reasoning", text: "再回答。" },
          { type: "text", text: "你好" },
          { type: "usage", usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 } },
        ],
      ]),
    });
    const events: RuntimeEvent[] = [];
    rt.onEvent((event) => events.push(event));
    const meta = await rt.createSession("reasoning");
    await rt.submit(meta.session_id, "go");

    const reasoning = events.filter((event) => event.type === "reasoning");
    expect(reasoning.map((event) => event.type === "reasoning" ? event.delta : "")).toEqual([
      "先想一步。",
      "再回答。",
    ]);
    const texts = events.filter((event) => event.type === "text");
    expect(texts.map((event) => event.type === "text" ? event.delta : "")).toEqual(["你好"]);

    const messages = await rt.loadMessages(meta.session_id);
    const assistant = messages.find((message) => message.role === "assistant");
    expect(assistant?.content).toBe("你好");
    expect(JSON.stringify(assistant)).not.toContain("先想一步");

    const raw = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "messages.jsonl"),
      "utf8",
    );
    expect(raw).toContain("你好");
    expect(raw).not.toContain("先想一步");
    expect(raw).not.toContain("再回答");

    const artifacts = await rt.loadSessionArtifacts(meta.session_id);
    const response = (artifacts.traces as TraceEvent[]).find((event) => event.type === "llm_response");
    expect(response?.detail?.content).toBe("你好");
    expect(response?.detail?.reasoning).toBe("先想一步。再回答。");
  });

  it("still omits reasoning from assistant content when the model only calls a tool", async () => {
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider: scripted([
        [
          { type: "reasoning", text: "要用工具。" },
          {
            type: "tool_call_delta",
            tool_call: {
              id: "call_1",
              type: "function",
              function: { name: "list", arguments: JSON.stringify({ path: "." }) },
            },
          },
        ],
        [{ type: "text", text: "列完了" }],
      ]),
    });
    const events: RuntimeEvent[] = [];
    rt.onEvent((event) => events.push(event));
    const meta = await rt.createSession("reasoning-tool");
    await rt.submit(meta.session_id, "go");

    expect(events.some((event) => event.type === "reasoning" && event.delta === "要用工具。")).toBe(true);
    const messages = await rt.loadMessages(meta.session_id);
    const firstAssistant = messages.find((message) => message.role === "assistant" && message.tool_calls?.length);
    expect(firstAssistant?.content).toBe("");
    expect(JSON.stringify(firstAssistant)).not.toContain("要用工具");
    const artifacts = await rt.loadSessionArtifacts(meta.session_id);
    const response = (artifacts.traces as TraceEvent[]).find(
      (event) => event.type === "llm_response" && event.detail && "reasoning" in event.detail,
    );
    expect(response?.detail?.reasoning).toBe("要用工具。");
    expect(response?.detail?.content).toBe("");
  });
});
