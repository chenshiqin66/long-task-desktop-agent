import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import type { LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import type { AgentConfig, RuntimeEvent, TraceEvent } from "../src/types.js";
import { DEFAULT_AGENT_CONFIG } from "../src/types.js";
import { ToolHost } from "../src/tools/host.js";
import { rmWorkspace } from "./rmWorkspace.js";

function config(): AgentConfig {
  return {
    baseUrl: "http://localhost",
    model: "test",
    apiKey: "sk-test",
    ...DEFAULT_AGENT_CONFIG,
    contextWindowTokens: 128_000,
    maxReadChars: 200_000,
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

function scripted(responses: LlmStreamChunk[][]): LlmProvider {
  let n = 0;
  return {
    chatStream() {
      const parts = responses[n] ?? [text("done")];
      n += 1;
      return (async function* () {
        for (const part of parts) yield part;
      })();
    },
  };
}

describe("read guard in the runtime", () => {
  let workspace = "";
  let executed: string[] = [];
  let spy: ReturnType<typeof vi.spyOn> | undefined;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "agent-readguard-"));
    await writeFile(join(workspace, "a.txt"), "alpha\n", "utf8");
    await writeFile(join(workspace, "b.txt"), "beta\n", "utf8");
    executed = [];
    const original = ToolHost.prototype.execute;
    spy = vi
      .spyOn(ToolHost.prototype, "execute")
      .mockImplementation(async function (this: ToolHost, name, argsJson, ctx) {
        if (name === "read_file" || name === "write_file") {
          executed.push(`${name}:${(JSON.parse(argsJson) as { path?: string }).path ?? ""}`);
        }
        return original.call(this, name, argsJson, ctx);
      });
  });

  afterEach(async () => {
    spy?.mockRestore();
    await rmWorkspace(workspace);
  });

  async function run(responses: LlmStreamChunk[][]) {
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider: scripted(responses),
      // Keep estimates stable across the file; these tests are about the guard.
      calibration: { factorFor: () => 1, update: async () => {} },
    });
    const results = new Map<string, { content: string; is_error: boolean }>();
    const done: string[] = [];
    rt.onEvent((event: RuntimeEvent) => {
      if (event.type === "tool_result") {
        results.set(event.tool_call_id, { content: event.content, is_error: event.is_error });
      }
      if (event.type === "done") done.push(event.reason);
    });
    const meta = await rt.createSession("guard");
    await rt.submit(meta.session_id, "go");
    const artifacts = await rt.loadSessionArtifacts(meta.session_id);
    return { results, done, traces: artifacts.traces as TraceEvent[] };
  }

  it("refuses a whole-file re-read after a large first read was summarized", async () => {
    await writeFile(join(workspace, "big.txt"), "汉".repeat(20_000), "utf8");
    const { results, done, traces } = await run([
      [call("r1", "read_file", { path: "big.txt" })],
      [call("r2", "read_file", { path: "a.txt" })],
      [call("r3", "read_file", { path: "big.txt" })],
    ]);
    expect(executed).toEqual(["read_file:big.txt", "read_file:a.txt"]);
    expect(results.get("r1")?.content).toContain("这次全文只在本次响应里可见");
    expect(results.get("r3")?.is_error).toBe(true);
    expect(results.get("r3")?.content).toContain("正文已不在上下文里");
    expect(
      traces.some(
        (trace) =>
          trace.type === "read_guard" &&
          trace.detail?.decision === "refuse" &&
          trace.detail?.reason === "summarized",
      ),
    ).toBe(true);
    expect(done).toContain("completed");
  });

  it("allows a small A/B/A and refuses the third full read", async () => {
    const { results } = await run([
      [call("r1", "read_file", { path: "a.txt" })],
      [call("r2", "read_file", { path: "b.txt" })],
      [call("r3", "read_file", { path: "a.txt" })],
      [call("r4", "read_file", { path: "a.txt" })],
    ]);
    expect(executed).toEqual(["read_file:a.txt", "read_file:b.txt", "read_file:a.txt"]);
    expect(results.get("r3")?.is_error).toBe(false);
    expect(results.get("r4")?.is_error).toBe(true);
    expect(results.get("r4")?.content).toContain("正文已不在上下文里");
  });

  it("refuses a same-batch second full read of a large file", async () => {
    await writeFile(join(workspace, "big.txt"), "汉".repeat(20_000), "utf8");
    const { results } = await run([
      [
        call("r1", "read_file", { path: "big.txt" }),
        call("r2", "read_file", { path: "a.txt" }),
        call("r3", "read_file", { path: "big.txt" }),
      ],
    ]);
    expect(results.get("r1")?.content).toContain("这次全文只在本次响应里可见");
    expect(results.get("r2")?.is_error).toBe(false);
    expect(results.get("r3")?.is_error).toBe(true);
    expect(results.get("r3")?.content).toContain("正文已不在上下文里");
  });

  it("stops the turn when one path is read five times in one response", async () => {
    const calls = [1, 2, 3, 4, 5].map((n) => call(`r${n}`, "read_file", { path: "a.txt" }));
    const { results, done, traces } = await run([calls]);
    expect(executed).toEqual([]);
    for (const n of [1, 2, 3, 4, 5]) {
      expect(results.get(`r${n}`)?.is_error).toBe(true);
      expect(results.get(`r${n}`)?.content).toContain("已停止本轮");
    }
    expect(done).toContain("read_thrash");
    expect(
      traces.some((trace) => trace.type === "read_thrash" && trace.detail?.action === "stop"),
    ).toBe(true);
  });

  it("allows the read again after a successful write", async () => {
    const { results } = await run([
      [call("r1", "read_file", { path: "a.txt" })],
      [call("w1", "write_file", { path: "a.txt", content: "new" })],
      [call("r2", "read_file", { path: "a.txt" })],
    ]);
    expect(executed).toEqual(["read_file:a.txt", "write_file:a.txt", "read_file:a.txt"]);
    expect(results.get("w1")?.is_error).toBe(false);
    expect(results.get("r2")?.is_error).toBe(false);
    expect(results.get("r2")?.content).toContain("new");
  });

  it("keeps the read guard out of keyword_search and list_dir", async () => {
    await writeFile(join(workspace, "note.md"), "needle\n", "utf8");
    const { results } = await run([
      [call("s1", "keyword_search", { path: ".", queries: ["needle"] })],
      [call("s2", "keyword_search", { path: ".", queries: ["needle"] })],
      [call("s3", "keyword_search", { path: ".", queries: ["needle"] })],
      [call("s4", "keyword_search", { path: ".", queries: ["needle"] })],
      [call("s5", "keyword_search", { path: ".", queries: ["needle"] })],
    ]);
    for (const n of [1, 2, 3, 4, 5]) {
      expect(results.get(`s${n}`)?.is_error).toBe(false);
    }
  });
});
