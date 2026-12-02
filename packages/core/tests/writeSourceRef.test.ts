import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assembleContext } from "../src/context/assemble.js";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import { SessionStore } from "../src/store/sessionStore.js";
import { DEFAULT_AGENT_CONFIG, type AgentConfig, type Message, type ToolCall } from "../src/types.js";
import type { LlmChatRequest, LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
import {
  TOOL_ARG_OMIT_THRESHOLD,
  argumentsForStorage,
  relativeToolArgPath,
  toolCallsForStorage,
} from "../src/tools/toolArgs.js";
import { rmWorkspace } from "./rmWorkspace.js";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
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

describe("write source_ref paths", () => {
  it("names the file under tool-args with a sanitized tool_call_id", () => {
    expect(TOOL_ARG_OMIT_THRESHOLD).toBe(500);
    const rel = relativeToolArgPath("sess-policy", "write", "call/../weird");
    expect(rel).toBe(".agent/sessions/sess-policy/tool-args/write-call_.._weird.txt");
    expect(rel.includes("\\")).toBe(false);
    expect(rel).not.toMatch(/^[A-Za-z]:/);
    expect(rel).not.toContain("tool-results");
  });

  it("falls back to a placeholder session segment when the id is empty", () => {
    expect(relativeToolArgPath("", "write", "call_write")).toBe(
      ".agent/sessions/_/tool-args/write-call_write.txt",
    );
    expect(relativeToolArgPath(undefined, "write", "call_write")).toBe(
      ".agent/sessions/_/tool-args/write-call_write.txt",
    );
  });
});

describe("write source_ref storage", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "write-source-ref-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("persists write content over the threshold and returns a source_ref instead of the body", async () => {
    const content = "W".repeat(501);
    const raw = JSON.stringify({ path: "docs/out.html", content });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_a", toolCallId: "call_write" },
      "write",
      raw,
    );
    const parsed = JSON.parse(stored) as {
      path?: string;
      content?: unknown;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(parsed.path).toBe("docs/out.html");
    expect(parsed.content).toBeUndefined();
    expect(parsed.source_ref).toEqual({
      path: ".agent/sessions/sess_a/tool-args/write-call_write.txt",
      chars: 501,
      sha256: sha256(content),
    });
    const body = await readFile(join(workspace, parsed.source_ref!.path!), "utf8");
    expect(body).toBe(content);
    expect(raw).toContain("W".repeat(40));
  });

  it("leaves short write content inline and does not create a tool-args file", async () => {
    const content = "short body";
    const raw = JSON.stringify({ path: "tiny.txt", content });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_a", toolCallId: "call_short" },
      "write",
      raw,
    );
    expect(stored).toBe(raw);
    await expect(
      readFile(join(workspace, relativeToolArgPath("sess_a", "write", "call_short")), "utf8"),
    ).rejects.toThrow();
  });


  it("does not mutate the original tool call when building the storage copy", async () => {
    const content = "X".repeat(800);
    const raw = JSON.stringify({ path: "a.html", content });
    const call: ToolCall = {
      id: "call_write",
      type: "function",
      function: { name: "write", arguments: raw },
    };
    const stored = await toolCallsForStorage(
      { workspacePath: workspace, sessionId: "sess_a" },
      [call],
    );
    expect(call.function.arguments).toBe(raw);
    expect(stored?.[0]?.function.arguments).not.toBe(raw);
    expect(JSON.parse(stored?.[0]?.function.arguments ?? "{}").source_ref.chars).toBe(800);
  });

  it("writes source_ref into messages.jsonl and keeps the body only in tool-args", async () => {
    const store = new SessionStore(workspace);
    const meta = await store.createSession("source_ref");
    const content = "Y".repeat(800);
    const raw = JSON.stringify({ path: "a.html", content });
    const storedCalls = await toolCallsForStorage(
      { workspacePath: workspace, sessionId: meta.session_id },
      [
        {
          id: "call_write",
          type: "function" as const,
          function: { name: "write", arguments: raw },
        },
      ],
    );
    const storedArgs = await argumentsForStorage(
      { workspacePath: workspace, sessionId: meta.session_id, toolCallId: "call_write" },
      "write",
      raw,
    );
    await store.appendMessage({
      id: "msg_a",
      session_id: meta.session_id,
      turn_id: "t1",
      role: "assistant",
      content: "",
      tool_calls: storedCalls,
      created_at: "2026-12-02T00:00:00.000Z",
    });
    await store.appendMessage({
      id: "msg_t",
      session_id: meta.session_id,
      turn_id: "t1",
      role: "tool",
      name: "write",
      tool_call_id: "call_write",
      tool_call_arguments: storedArgs,
      content: "Wrote 800 chars to a.html",
      is_error: false,
      created_at: "2026-12-02T00:00:01.000Z",
    });
    const transcript = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "messages.jsonl"),
      "utf8",
    );
    expect(transcript).not.toContain("Y".repeat(40));
    expect(transcript).toContain("source_ref");
    const refPath = `.agent/sessions/${meta.session_id}/tool-args/write-call_write.txt`;
    expect(transcript).toContain(refPath);
    expect(await readFile(join(workspace, refPath), "utf8")).toBe(content);
    const context = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "context.jsonl"),
      "utf8",
    );
    expect(context).toBe("");
    expect(context).not.toContain("Y".repeat(40));
  });

  it("sends the stored source_ref on the outbound assemble copy, not a note-only stub", async () => {
    const content = "Z".repeat(800);
    const raw = JSON.stringify({ path: "a.html", content });
    const storedCalls = await toolCallsForStorage(
      { workspacePath: workspace, sessionId: "sess_a" },
      [
        {
          id: "call_write",
          type: "function" as const,
          function: { name: "write", arguments: raw },
        },
      ],
    );
    const assistant: Message = {
      id: "a",
      session_id: "sess_a",
      turn_id: "t",
      role: "assistant",
      content: "",
      tool_calls: storedCalls,
      created_at: "2026-12-02T00:00:00.000Z",
    };
    const tool: Message = {
      id: "tool",
      session_id: "sess_a",
      turn_id: "t",
      role: "tool",
      name: "write",
      tool_call_id: "call_write",
      content: "Wrote 800 chars to a.html",
      is_error: false,
      created_at: "2026-12-02T00:00:01.000Z",
    };
    const assembled = assembleContext({
      systemPrompt: "sys",
      history: [assistant],
      currentUser: tool,
      budget: { historyTokenLimit: 100_000, toolResultKeepTokens: 50_000 },
    });
    const sent = assembled.messages.find((m) => m.role === "assistant");
    const outbound = JSON.parse(sent?.tool_calls?.[0]?.function.arguments ?? "{}") as {
      path?: string;
      note?: string;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(outbound.path).toBe("a.html");
    expect(outbound.note).toBeUndefined();
    expect(outbound.source_ref).toEqual({
      path: ".agent/sessions/sess_a/tool-args/write-call_write.txt",
      chars: 800,
      sha256: sha256(content),
    });
    expect(JSON.stringify(outbound)).not.toContain("Z".repeat(40));
  });
});

describe("write source_ref in the session runtime", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "write-source-ref-rt-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("executes the original write body, then audits and resends only the source_ref", async () => {
    const content = "UNIQUE_WRITE_BODY_" + "Q".repeat(800);
    const raw = JSON.stringify({ path: "out.html", content });
    const outboundRequests: LlmChatRequest[] = [];
    let calls = 0;
    const provider: LlmProvider = {
      chatStream(req) {
        calls += 1;
        outboundRequests.push(req);
        if (calls === 1) {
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
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider });
    const meta = await rt.createSession();
    await rt.submit(meta.session_id, "write it");
    expect(await readFile(join(workspace, "out.html"), "utf8")).toBe(content);

    const msgs = await rt.loadMessages(meta.session_id);
    const assistant = msgs.find((m) => m.role === "assistant" && m.tool_calls?.length);
    const storedArgs = assistant?.tool_calls?.[0]?.function.arguments ?? "";
    const parsed = JSON.parse(storedArgs) as {
      path?: string;
      content?: unknown;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(parsed.path).toBe("out.html");
    expect(parsed.content).toBeUndefined();
    expect(parsed.source_ref?.chars).toBe(content.length);
    expect(parsed.source_ref?.sha256).toBe(sha256(content));
    expect(parsed.source_ref?.path).toBe(
      `.agent/sessions/${meta.session_id}/tool-args/write-call_write.txt`,
    );
    expect(storedArgs).not.toContain("Q".repeat(40));
    expect(await readFile(join(workspace, parsed.source_ref!.path!), "utf8")).toBe(content);

    const tool = msgs.find((m) => m.role === "tool" && m.name === "write");
    expect(tool?.is_error).toBe(false);
    expect(tool?.tool_call_arguments ?? "").toBe(storedArgs);
    expect(tool?.tool_call_arguments ?? "").not.toContain("Q".repeat(40));

    const transcript = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "messages.jsonl"),
      "utf8",
    );
    expect(transcript).not.toContain("UNIQUE_WRITE_BODY_");
    expect(transcript).toContain("source_ref");

    expect(outboundRequests.length).toBeGreaterThanOrEqual(2);
    const followUp = JSON.stringify(outboundRequests[1]?.messages ?? []);
    expect(followUp).toContain("source_ref");
    expect(followUp).toContain(parsed.source_ref!.path!);
    expect(followUp).not.toContain("UNIQUE_WRITE_BODY_");

    const context = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "context.jsonl"),
      "utf8",
    );
    expect(context).not.toContain("UNIQUE_WRITE_BODY_");
  });
});
