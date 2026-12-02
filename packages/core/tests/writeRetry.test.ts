import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import { DEFAULT_AGENT_CONFIG, type AgentConfig } from "../src/types.js";
import type { LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import { ToolHost, createBuiltinTools } from "../src/tools/host.js";
import { persistToolArg, relativeToolArgPath } from "../src/tools/toolArgs.js";
import type { Tool, ToolResult } from "../src/tools/types.js";
import { writeTool } from "../src/tools/write.js";
import {
  WRITE_MAX_RETRIES,
  WRITE_RETRY_BASE_MS,
  isRetryableWriteFailure,
  retryFailedWrite,
  writeRetryDelayMs,
} from "../src/tools/writeRetry.js";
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

describe("write retry policy", () => {
  it("retries at most 3 times with exponential backoff from 100ms", () => {
    expect(WRITE_MAX_RETRIES).toBe(3);
    expect(WRITE_RETRY_BASE_MS).toBe(100);
    expect(writeRetryDelayMs(1)).toBe(100);
    expect(writeRetryDelayMs(2)).toBe(200);
    expect(writeRetryDelayMs(3)).toBe(400);
  });

  it("retries disk, permission, and lock failures", () => {
    const retryable = [
      "Error: EACCES: permission denied, open 'out.html'",
      "Error: EPERM: operation not permitted, open 'out.html'",
      "Error: EBUSY: resource busy or locked, open 'out.html'",
      "Error: EAGAIN: resource temporarily unavailable",
      "Error: EIO: i/o error, write",
      "Error: EMFILE: too many open files",
      "Error: UNKNOWN: sharing violation, open 'out.html'",
    ];
    for (const content of retryable) {
      expect(isRetryableWriteFailure(content)).toBe(true);
    }
  });

  it("does not retry validation, cancel, size, or policy failures", () => {
    const notRetryable = [
      "Missing path",
      "Missing content",
      "Cancelled",
      "Content too large (800000 chars; max 500000). This is an I/O limit, not a context budget.",
      "Path is outside the allowed root: ../secret",
      "Destination is read-only: pack.lock",
      "Refusing to write through a symlink: link.txt",
      "Invalid JSON arguments: SyntaxError: Unexpected token",
      "Path is inside .agent session state. Use the task tools to change tasks.",
      "Path is outside the subagent output_dir out: other.txt",
    ];
    for (const content of notRetryable) {
      expect(isRetryableWriteFailure(content)).toBe(false);
    }
  });
});

describe("retryFailedWrite", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "write-retry-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  async function seedContent(toolCallId: string, content: string): Promise<string> {
    const ctx = { workspacePath: workspace, sessionId: "sess_r", toolCallId };
    const ref = await persistToolArg(ctx, "write", content);
    return ref.path;
  }

  it("does not call execute again for a non-retryable first failure", async () => {
    let calls = 0;
    const out = await retryFailedWrite({
      workspacePath: workspace,
      sessionId: "sess_r",
      toolCallId: "call_write",
      path: "out.html",
      firstResult: { content: "Missing path", is_error: true },
      execute: async () => {
        calls += 1;
        return { content: "should not run", is_error: true };
      },
    });
    expect(calls).toBe(0);
    expect(out.result.content).toBe("Missing path");
    expect(out.retries).toBe(0);
    expect(out.delays).toEqual([]);
  });

  it("retries from the tool-args file and stops after a success", async () => {
    const diskBody = "FROM_TOOL_ARGS_" + "D".repeat(80);
    await seedContent("call_write", diskBody);
    const seen: string[] = [];
    const delays: number[] = [];
    const out = await retryFailedWrite({
      workspacePath: workspace,
      sessionId: "sess_r",
      toolCallId: "call_write",
      path: "out.html",
      firstResult: { content: "Error: EBUSY: resource busy or locked, open 'out.html'", is_error: true },
      execute: async (argsJson) => {
        seen.push(argsJson);
        if (seen.length < 2) {
          return { content: "Error: EAGAIN: resource temporarily unavailable", is_error: true };
        }
        return { content: "Wrote 99 bytes (1 line) to out.html", is_error: false };
      },
      sleep: async (ms) => {
        delays.push(ms);
      },
    });
    expect(seen).toHaveLength(2);
    expect(out.retries).toBe(2);
    expect(out.delays).toEqual([100, 200]);
    expect(delays).toEqual([100, 200]);
    expect(out.result.is_error).toBe(false);
    for (const argsJson of seen) {
      const parsed = JSON.parse(argsJson) as { path?: string; content?: string };
      expect(parsed.path).toBe("out.html");
      expect(parsed.content).toBe(diskBody);
    }
  });

  it("gives up after 3 retries and returns the last failure", async () => {
    await seedContent("call_write", "body");
    let calls = 0;
    const out = await retryFailedWrite({
      workspacePath: workspace,
      sessionId: "sess_r",
      toolCallId: "call_write",
      path: "out.html",
      firstResult: { content: "Error: EACCES: permission denied, open 'out.html'", is_error: true },
      execute: async () => {
        calls += 1;
        return { content: `Error: EACCES: permission denied #${calls}`, is_error: true };
      },
      sleep: async () => undefined,
    });
    expect(calls).toBe(3);
    expect(out.retries).toBe(3);
    expect(out.delays).toEqual([100, 200, 400]);
    expect(out.result.is_error).toBe(true);
    expect(out.result.content).toBe("Error: EACCES: permission denied #3");
  });

  it("stops early when a later failure is not retryable", async () => {
    await seedContent("call_write", "body");
    let calls = 0;
    const out = await retryFailedWrite({
      workspacePath: workspace,
      sessionId: "sess_r",
      toolCallId: "call_write",
      path: "out.html",
      firstResult: { content: "Error: EBUSY: resource busy or locked, open 'out.html'", is_error: true },
      execute: async () => {
        calls += 1;
        return { content: "Path is outside the allowed root: out.html", is_error: true };
      },
      sleep: async () => undefined,
    });
    expect(calls).toBe(1);
    expect(out.retries).toBe(1);
    expect(out.result.content).toContain("outside the allowed root");
  });
});

describe("write retry in the session runtime", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "write-retry-rt-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("retries a busy write from tool-args without calling the model again", async () => {
    const content = "RETRY_BODY_" + "R".repeat(600);
    const raw = JSON.stringify({ path: "out.html", content });
    let writeAttempts = 0;
    const flakyWrite: Tool = {
      definition: writeTool.definition,
      async execute(args, ctx) {
        writeAttempts += 1;
        if (writeAttempts <= 2) {
          return { content: "Error: EBUSY: resource busy or locked, open 'out.html'", is_error: true };
        }
        return writeTool.execute(args, ctx);
      },
    };
    const tools = new ToolHost(createBuiltinTools().map((tool) => (tool.definition.name === "write" ? flakyWrite : tool)));
    let modelCalls = 0;
    const provider: LlmProvider = {
      chatStream() {
        modelCalls += 1;
        if (modelCalls === 1) {
          return (async function* () {
            const chunk: LlmStreamChunk = {
              type: "tool_call_delta",
              tool_call: {
                id: "call_write",
                type: "function",
                function: { name: "write", arguments: raw },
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
    const rt = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider,
      tools,
    });
    const meta = await rt.createSession();
    const argPath = join(workspace, relativeToolArgPath(meta.session_id, "write", "call_write"));
    await mkdir(dirname(argPath), { recursive: true });
    await writeFile(argPath, "STALE_SHOULD_BE_OVERWRITTEN", "utf8");
    await rt.submit(meta.session_id, "write it");

    expect(writeAttempts).toBe(3);
    expect(modelCalls).toBe(2);
    expect(await readFile(join(workspace, "out.html"), "utf8")).toBe(content);
    expect(await readFile(argPath, "utf8")).toBe(content);

    const msgs = await rt.loadMessages(meta.session_id);
    const tool = msgs.find((m) => m.role === "tool" && m.name === "write");
    expect(tool?.is_error).toBe(false);
    expect(tool?.content).toMatch(/^Wrote /);
    expect(JSON.stringify(msgs)).not.toContain("RETRY_BODY_");
  });
});
