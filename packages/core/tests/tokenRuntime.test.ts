import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import type { LlmChatRequest, LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import type { AgentConfig, RuntimeEvent, TraceEvent } from "../src/types.js";
import { DEFAULT_AGENT_CONFIG } from "../src/types.js";
import { createCalibrationStore } from "../src/context/tokenCalibration.js";
import { ToolHost } from "../src/tools/host.js";
import { runIsolatedSubagent } from "../src/runtime/subagentRun.js";
import { toolsForSubagent } from "../src/tools/agentTool.js";
import { rmWorkspace } from "./rmWorkspace.js";

function config(over: Partial<AgentConfig> = {}): AgentConfig {
  return {
    baseUrl: "http://localhost",
    model: "test",
    apiKey: "sk-test",
    ...DEFAULT_AGENT_CONFIG,
    contextWindowTokens: 128_000,
    ...over,
  };
}

function text(value: string): LlmStreamChunk {
  return { type: "text", text: value };
}

function call(id: string, name: string, args: Record<string, unknown>): LlmStreamChunk {
  return {
    type: "tool_call_delta",
    tool_call: { id, type: "function", function: { name, arguments: JSON.stringify(args) } },
  };
}

function usage(prompt_tokens: number, completion_tokens: number): LlmStreamChunk {
  return { type: "usage", usage: { prompt_tokens, completion_tokens } };
}

function calibrationFor(workspace: string) {
  return createCalibrationStore({
    filePath: join(workspace, "token-calibration.json"),
    waitMs: 0,
  });
}

function scripted(responses: LlmStreamChunk[][], seen?: LlmChatRequest[]): LlmProvider {
  let n = 0;
  return {
    chatStream(req) {
      seen?.push(req);
      const parts = responses[n] ?? [text("done")];
      n += 1;
      return (async function* () {
        for (const part of parts) yield part;
      })();
    },
  };
}

describe("token limits in the runtime", () => {
  let workspace = "";
  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-token-"));
  });
  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  async function run(
    rt: AgentRuntime,
    onEvent?: (event: RuntimeEvent) => void,
  ): Promise<{ done: string[]; traces: TraceEvent[]; messages: Awaited<ReturnType<AgentRuntime["loadMessages"]>> }> {
    const done: string[] = [];
    rt.onEvent((event) => {
      if (event.type === "done") done.push(event.reason);
      onEvent?.(event);
    });
    const meta = await rt.createSession("token");
    await rt.submit(meta.session_id, "go");
    const artifacts = await rt.loadSessionArtifacts(meta.session_id);
    return { done, traces: artifacts.traces as TraceEvent[], messages: artifacts.messages };
  }

  it("refuses to send when the model has no context window", async () => {
    const seen: LlmChatRequest[] = [];
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: {
        baseUrl: "http://localhost",
        model: "test",
        apiKey: "sk-test",
        ...DEFAULT_AGENT_CONFIG,
      },
      provider: scripted([[text("hi")]], seen),
      calibration: calibrationFor(workspace),
    });
    const errors: string[] = [];
    const { done, traces, messages } = await run(rt, (event) => {
      if (event.type === "error") errors.push(event.code);
    });
    expect(seen).toHaveLength(0);
    expect(done).toContain("error");
    expect(errors).toContain("window_missing");
    expect(traces.some((trace) => trace.type === "context_limit_exceeded")).toBe(true);
    expect(messages.some((message) => message.content.includes("上下文窗口"))).toBe(true);
  });

  it("sends the derived max_tokens", async () => {
    const seen: LlmChatRequest[] = [];
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider: scripted([[text("hi"), usage(10, 2)]], seen),
      calibration: calibrationFor(workspace),
    });
    await run(rt);
    expect(seen[0]?.maxTokens).toBe(6_400);
  });

  it("still sends when the projected request would have passed the old turn cap", async () => {
    const seen: LlmChatRequest[] = [];
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config({ contextTargetTokens: 100, turnTokenLimit: 100 }),
      provider: scripted([[text("hi")]], seen),
      calibration: calibrationFor(workspace),
    });
    const { done, traces, messages } = await run(rt);
    expect(seen).toHaveLength(1);
    expect(messages.some((message) => message.content === "hi")).toBe(true);
    expect(done).toContain("completed");
    expect(done).not.toContain("turn_token_limit");
    expect(traces.some((trace) => trace.type === "turn_token_limit")).toBe(false);
  });

  it("still executes tool calls after usage exceeds the old turn cap", async () => {
    const executed: string[] = [];
    const original = ToolHost.prototype.execute;
    const spy = vi
      .spyOn(ToolHost.prototype, "execute")
      .mockImplementation(async function (this: ToolHost, name, argsJson, ctx) {
        executed.push(name);
        return original.call(this, name, argsJson, ctx);
      });
    try {
      const seen: LlmChatRequest[] = [];
      const rt = new AgentRuntime({
        workspacePath: workspace,
        config: config({ contextTargetTokens: 20_000, turnTokenLimit: 20_000 }),
        provider: scripted(
          [[call("c1", "list", { path: "." }), usage(12_000, 9_000)]],
          seen,
        ),
        calibration: calibrationFor(workspace),
      });
      const { done, traces, messages } = await run(rt);
      expect(seen).toHaveLength(2);
      expect(executed).toContain("list");
      expect(done).toContain("completed");
      expect(done).not.toContain("turn_token_limit");
      const tool = messages.find((message) => message.role === "tool");
      expect(tool?.content).not.toContain("turn token limit");
      expect(traces.some((trace) => trace.type === "turn_token_limit")).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("degrades a tiny window to the minimal tool set instead of sending over the limit", async () => {
    const seen: LlmChatRequest[] = [];
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config({ contextWindowTokens: 4_096 }),
      provider: scripted([[text("hi")]], seen),
      calibration: calibrationFor(workspace),
    });
    const { done, messages, traces } = await run(rt);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.tools?.map((tool) => tool.name)).toEqual(["grep", "read", "write", "edit", "list"]);
    expect(seen[0]?.maxTokens).toBe(256);
    expect(done).toContain("completed");
    const request = traces.find((trace) => trace.type === "llm_request");
    expect(request?.detail?.degrade_level).toBe("minimal");
    expect(Number(request?.detail?.approx_tokens)).toBeLessThanOrEqual(
      Number(request?.detail?.input_token_limit),
    );
    expect(messages.some((message) => message.content === "hi")).toBe(true);
  });

  it("does not warn at 75% of the old turn cap and still allows the next request", async () => {
    const seen: LlmChatRequest[] = [];
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config({ turnTokenLimit: 80_000 }),
      provider: scripted(
        [
          [call("c1", "list", { path: "." }), usage(55_000, 5_000)],
          [text("done"), usage(100, 100)],
        ],
        seen,
      ),
      calibration: { factorFor: () => 1, update: async () => {} },
    });
    const texts: string[] = [];
    const { done, traces } = await run(rt, (event) => {
      if (event.type === "text") texts.push(event.delta);
    });
    expect(seen).toHaveLength(2);
    expect(texts.join("")).not.toContain("接近本轮上限");
    expect(texts.join("")).not.toContain("本轮 token 用量已到");
    expect(done).toContain("completed");
    expect(done).not.toContain("turn_token_limit");
    expect(traces.some((trace) => trace.type === "turn_token_limit")).toBe(false);
  });

  it("still sends a subagent request when the projection would have passed the old turn cap", async () => {
    const seen: LlmChatRequest[] = [];
    const result = await runIsolatedSubagent({
      workspacePath: workspace,
      sessionId: "s1",
      parentTurnId: "turn1",
      parentToolCallId: "c0",
      config: config({ turnTokenLimit: 100 }),
      provider: scripted([[text("report")]], seen),
      skillsRoot: workspace,
      tools: new ToolHost().subset(toolsForSubagent("explore")),
      signal: new AbortController().signal,
      subagentType: "explore",
      task: "say hi",
      description: "say hi",
    });
    expect(seen).toHaveLength(1);
    expect(result.is_error).toBe(false);
    expect(result.content).toContain("report");
    expect(result.content).not.toContain("turn token limit");
  });

  it("still executes subagent tool calls after usage exceeds the old turn cap", async () => {
    const executed: string[] = [];
    const original = ToolHost.prototype.execute;
    const spy = vi
      .spyOn(ToolHost.prototype, "execute")
      .mockImplementation(async function (this: ToolHost, name, argsJson, ctx) {
        executed.push(name);
        return original.call(this, name, argsJson, ctx);
      });
    try {
      const seen: LlmChatRequest[] = [];
      const result = await runIsolatedSubagent({
        workspacePath: workspace,
        sessionId: "s1",
        parentTurnId: "turn1",
        parentToolCallId: "c0",
        config: config({ turnTokenLimit: 20_000 }),
        provider: scripted(
          [
            [call("c1", "list", { path: "." }), usage(12_000, 9_000)],
            [text("report"), usage(100, 100)],
          ],
          seen,
        ),
        skillsRoot: workspace,
        tools: new ToolHost().subset(toolsForSubagent("explore")),
        signal: new AbortController().signal,
        subagentType: "explore",
        task: "list the workspace",
        description: "list workspace",
      });
      expect(seen).toHaveLength(2);
      expect(executed).toContain("list");
      expect(result.is_error).toBe(false);
      expect(result.content).toContain("report");
      expect(result.content).not.toContain("turn token limit");
    } finally {
      spy.mockRestore();
    }
  });
});
