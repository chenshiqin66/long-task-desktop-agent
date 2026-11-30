import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import type { LlmChatRequest, LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import type { AgentConfig, Message, RuntimeEvent, TraceEvent } from "../src/types.js";
import { DEFAULT_AGENT_CONFIG } from "../src/types.js";
import { SessionStore } from "../src/store/sessionStore.js";
import { ToolHost } from "../src/tools/host.js";
import { SUMMARY_MARKER } from "../src/context/summaryInjection.js";
import { SUMMARY_MAX_TOKENS } from "../src/context/summaryPrompt.js";
import { rmWorkspace } from "./rmWorkspace.js";

function config(over: Partial<AgentConfig> = {}): AgentConfig {
  return {
    baseUrl: "http://localhost",
    model: "test",
    apiKey: "sk-test",
    ...DEFAULT_AGENT_CONFIG,
    contextWindowTokens: 4_096,
    maxOutputTokens: 256,
    ...over,
  };
}

async function* textOnly(text: string): AsyncIterable<LlmStreamChunk> {
  yield { type: "text", text };
  yield { type: "usage", usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
}

function isSummaryRequest(req: LlmChatRequest): boolean {
  return (req.tools?.length ?? 0) === 0 && req.maxTokens === SUMMARY_MAX_TOKENS;
}

function messageText(message: LlmChatRequest["messages"][number]): string {
  if (typeof message.content === "string") return message.content;
  return message.content.map((part) => ("text" in part ? part.text : "")).join("");
}

class FakeProvider implements LlmProvider {
  requests: LlmChatRequest[] = [];

  constructor(private readonly failSummary = false) {}

  chatStream(req: LlmChatRequest): AsyncIterable<LlmStreamChunk> {
    this.requests.push(req);
    if (isSummaryRequest(req)) {
      if (this.failSummary) throw new Error("summary failed");
      return textOnly("summary");
    }
    return textOnly("hello");
  }

  lastMessages(): LlmChatRequest["messages"] {
    return this.requests.at(-1)?.messages ?? [];
  }

  chatCalls(): number {
    return this.requests.length;
  }
}

async function seedBigHistory(store: SessionStore, sessionId: string): Promise<void> {
  const created = "2026-11-30T00:00:00.000Z";
  for (let i = 1; i <= 15; i += 1) {
    const body = i <= 10 ? "x".repeat(800) : "ok";
    const turn = `t${i}`;
    const msg = (id: string, role: Message["role"], content: string): Message => ({
      id,
      session_id: sessionId,
      turn_id: turn,
      role,
      content,
      created_at: created,
    });
    await store.appendMessage(msg(`u${i}`, "user", body));
    await store.appendMessage(msg(`a${i}`, "assistant", body));
  }
}

describe("runtime context lifecycle", () => {
  let workspace = "";

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-lifecycle-rt-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  async function startRuntime(provider: FakeProvider): Promise<{
    rt: AgentRuntime;
    sessionId: string;
    done: string[];
    traces: TraceEvent[];
  }> {
    const store = new SessionStore(workspace);
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider,
      store,
      systemPrompt: "You are a test agent.",
      tools: new ToolHost([]),
      skillsRoot: join(workspace, "skills"),
      calibration: { factorFor: () => 1, update: async () => {} },
    });
    const done: string[] = [];
    rt.onEvent((event: RuntimeEvent) => {
      if (event.type === "done") done.push(event.reason);
    });
    const meta = await rt.createSession("lifecycle");
    await seedBigHistory(store, meta.session_id);
    await rt.submit(meta.session_id, "go");
    const artifacts = await rt.loadSessionArtifacts(meta.session_id);
    return { rt, sessionId: meta.session_id, done, traces: artifacts.traces as TraceEvent[] };
  }

  it("90% 时先摘要再组装，trace 记录 compact", async () => {
    const provider = new FakeProvider();
    const { traces } = await startRuntime(provider);
    expect(traces.some((event) => event.type === "compact")).toBe(true);
    expect(provider.lastMessages().some((message) => messageText(message).includes(SUMMARY_MARKER))).toBe(
      true,
    );
    expect(provider.requests.some(isSummaryRequest)).toBe(true);
  });

  it("摘要失败仍发送主请求", async () => {
    const provider = new FakeProvider(true);
    const { done, traces } = await startRuntime(provider);
    expect(provider.chatCalls()).toBeGreaterThanOrEqual(1);
    expect(done.at(-1)).not.toBe("error");
    expect(traces.some((event) => event.type === "compact" && event.detail?.fallback === true)).toBe(
      true,
    );
    expect(provider.requests.some((req) => !isSummaryRequest(req))).toBe(true);
  });
});
