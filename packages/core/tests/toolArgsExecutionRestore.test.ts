import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import { parseAgentCall } from "../src/tools/agentTool.js";
import { createBuiltinTools, ToolHost } from "../src/tools/host.js";
import type { Tool } from "../src/tools/types.js";
import {
  argumentsForExecution,
  argumentsForStorage,
  persistToolArg,
  toolCallForExecution,
} from "../src/tools/toolArgs.js";
import { DEFAULT_AGENT_CONFIG, type AgentConfig } from "../src/types.js";
import type { LlmChatRequest, LlmProvider, LlmStreamChunk } from "../src/provider/types.js";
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

async function* chunks(parts: LlmStreamChunk[]): AsyncIterable<LlmStreamChunk> {
  for (const part of parts) yield part;
}

function systemText(req: LlmChatRequest): string {
  const content = req.messages[0]?.content;
  return typeof content === "string" ? content : "";
}

describe("argumentsForExecution restores source_ref", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tool-args-exec-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("restores a packed subagent call so description and task are present again", async () => {
    const raw = JSON.stringify({
      description: "map the pipeline flow",
      subagent_type: "explore",
      task_id: "1",
      task: "Investigate the pipeline and report file:line facts. " + "x".repeat(600),
    });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_sub" },
      "subagent",
      raw,
    );
    const packed = JSON.parse(stored) as { description?: string; task?: string; source_ref?: unknown };
    expect(packed.source_ref).toBeTruthy();
    expect(packed.task).toBeUndefined();
    expect(parseAgentCall(stored).ok).toBe(false);
    if (!parseAgentCall(stored).ok) {
      expect(parseAgentCall(stored).error).toMatch(/subagent requires (description|task)/);
    }

    const restored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_sub" },
      "subagent",
      stored,
    );
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.arguments).toBe(raw);
    const parsed = parseAgentCall(restored.arguments);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.call.description).toBe("map the pipeline flow");
      expect(parsed.call.task).toContain("Investigate the pipeline");
    }
  });

  it("restores a subagent source_ref that kept no fields besides the ref", async () => {
    const raw = JSON.stringify({
      description: "map the pipeline flow",
      subagent_type: "explore",
      task: "Investigate the pipeline and report file:line facts. " + "y".repeat(600),
    });
    const ref = await persistToolArg(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_slim" },
      "subagent",
      raw,
    );
    const stored = JSON.stringify({ source_ref: ref });
    expect(parseAgentCall(stored)).toEqual({ ok: false, error: "subagent requires description" });
    const restored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_slim" },
      "subagent",
      stored,
    );
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.arguments).toBe(raw);
    expect(parseAgentCall(restored.arguments).ok).toBe(true);
  });

  it("restores write content into the packed arguments", async () => {
    const content = "WRITE_BODY_" + "W".repeat(600);
    const raw = JSON.stringify({ path: "out.html", content });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_w", toolCallId: "call_write" },
      "write",
      raw,
    );
    const packed = JSON.parse(stored) as { path?: string; content?: unknown };
    expect(packed.path).toBe("out.html");
    expect(packed.content).toBeUndefined();
    const restored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_w", toolCallId: "call_write" },
      "write",
      stored,
    );
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(JSON.parse(restored.arguments)).toEqual({ path: "out.html", content });
  });

  it("restores long edit and shell arguments and leaves ask_user unchanged", async () => {
    const editRaw = JSON.stringify({
      path: "src/app.ts",
      old_string: "o".repeat(400),
      new_string: "n".repeat(400),
    });
    const editStored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_e", toolCallId: "call_edit" },
      "edit",
      editRaw,
    );
    expect(JSON.parse(editStored).old_string).toBeUndefined();
    const editRestored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_e", toolCallId: "call_edit" },
      "edit",
      editStored,
    );
    expect(editRestored.ok).toBe(true);
    if (editRestored.ok) expect(editRestored.arguments).toBe(editRaw);

    const shellRaw = JSON.stringify({
      kind: "powershell",
      cwd: ".",
      timeout: 8000,
      command: "Write-Output " + "x".repeat(600),
    });
    const shellStored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_shell" },
      "shell",
      shellRaw,
    );
    expect(JSON.parse(shellStored).command).toBeUndefined();
    const shellRestored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_shell" },
      "shell",
      shellStored,
    );
    expect(shellRestored.ok).toBe(true);
    if (shellRestored.ok) expect(shellRestored.arguments).toBe(shellRaw);

    const askRaw = JSON.stringify({ question: "q".repeat(600), options: ["a"] });
    const askStored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_a", toolCallId: "call_ask" },
      "ask_user",
      askRaw,
    );
    expect(askStored).not.toContain("source_ref");
    const askRestored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_a", toolCallId: "call_ask" },
      "ask_user",
      askStored,
    );
    expect(askRestored).toEqual({ ok: true, arguments: askStored });
  });

  it("restores long arguments for an arbitrary MCP tool name", async () => {
    const raw = JSON.stringify({ query: "q".repeat(700), limit: 5 });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_m", toolCallId: "call_mcp" },
      "mcp__demo__search",
      raw,
    );
    expect(JSON.parse(stored).query).toBeUndefined();
    const restored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_m", toolCallId: "call_mcp" },
      "mcp__demo__search",
      stored,
    );
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.arguments).toBe(raw);

    let seen = "";
    const mcpTool: Tool = {
      definition: {
        name: "mcp__demo__search",
        description: "demo search",
        parameters: {
          type: "object",
          properties: { query: { type: "string" }, limit: { type: "number" } },
          required: ["query"],
        },
      },
      async execute(args) {
        if (typeof args.query !== "string") return { content: "missing query", is_error: true };
        seen = args.query;
        return { content: `ok:${args.query.length}`, is_error: false };
      },
    };
    const host = new ToolHost([...createBuiltinTools(), mcpTool]);
    const fromPacked = await host.execute("mcp__demo__search", stored, {
      workspacePath: workspace,
      bashTimeoutMs: 1_000,
      maxToolOutputChars: 8_000,
      maxReadChars: 8_000,
      maxSearchResults: 20,
    });
    expect(fromPacked.is_error).toBe(true);
    expect(fromPacked.content).toBe("missing query");
    const prepared = await toolCallForExecution({ workspacePath: workspace, sessionId: "sess_m" }, {
      id: "call_mcp",
      function: { name: "mcp__demo__search", arguments: stored },
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const executed = await host.execute("mcp__demo__search", prepared.call.function.arguments, {
      workspacePath: workspace,
      bashTimeoutMs: 1_000,
      maxToolOutputChars: 8_000,
      maxReadChars: 8_000,
      maxSearchResults: 20,
    });
    expect(executed).toEqual({ content: "ok:700", is_error: false });
    expect(seen).toBe("q".repeat(700));
  });

  it("returns an error when the source_ref hash does not match", async () => {
    const raw = JSON.stringify({ description: "d", subagent_type: "explore", task: "t".repeat(600) });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_bad" },
      "subagent",
      raw,
    );
    const packed = JSON.parse(stored) as { source_ref: { path: string; chars: number; sha256: string } };
    const abs = join(workspace, packed.source_ref.path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, raw + "tampered", "utf8");
    const restored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_bad" },
      "subagent",
      stored,
    );
    expect(restored).toEqual({
      ok: false,
      error: "source_ref does not match the stored tool arguments",
    });
  });

  it("leaves short arguments that have no source_ref unchanged", async () => {
    const raw = JSON.stringify({ path: "src/app.ts", old_string: "a", new_string: "b" });
    const restored = await argumentsForExecution(
      { workspacePath: workspace, sessionId: "sess_e", toolCallId: "call_short" },
      "edit",
      raw,
    );
    expect(restored).toEqual({ ok: true, arguments: raw });
  });
});

describe("runtime executes restored arguments, then audits only the source_ref", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tool-args-exec-rt-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("validates and runs a long subagent call after it was stored as a source_ref", async () => {
    const task = "Read status.txt and say whether it exists. Do not quote it. " + "z".repeat(600);
    const raw = JSON.stringify({
      description: "check status file",
      subagent_type: "explore",
      task,
    });
    expect(raw.length).toBeGreaterThan(500);
    await writeFile(join(workspace, "status.txt"), "ok\n", "utf8");

    let parentCalls = 0;
    const outboundRequests: LlmChatRequest[] = [];
    const provider: LlmProvider = {
      chatStream(req) {
        outboundRequests.push(req);
        if (systemText(req).includes("You are an explore subagent")) {
          return chunks([{ type: "text", text: "the file exists" }]);
        }
        parentCalls += 1;
        if (parentCalls === 1) {
          return chunks([
            {
              type: "tool_call_delta",
              tool_call: {
                id: "call_sub",
                type: "function",
                function: { name: "subagent", arguments: raw },
              },
            },
          ]);
        }
        return chunks([{ type: "text", text: "done" }]);
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider });
    const meta = await rt.createSession();
    await rt.submit(meta.session_id, "look");

    const msgs = await rt.loadMessages(meta.session_id);
    const assistant = msgs.find((m) => m.role === "assistant" && m.tool_calls?.length);
    const storedArgs = assistant?.tool_calls?.[0]?.function.arguments ?? "";
    const packed = JSON.parse(storedArgs) as {
      description?: string;
      task?: string;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(packed.task).toBeUndefined();
    expect(packed.source_ref?.chars).toBe(raw.length);
    expect(packed.source_ref?.sha256).toBe(sha256(raw));
    expect(packed.source_ref?.path).toBe(
      `.agent/sessions/${meta.session_id}/tool-args/subagent-call_sub.txt`,
    );
    expect(storedArgs).not.toContain("z".repeat(40));
    expect(await readFile(join(workspace, packed.source_ref!.path!), "utf8")).toBe(raw);

    const tool = msgs.find((m) => m.role === "tool" && m.name === "subagent");
    expect(tool?.is_error).toBe(false);
    expect(tool?.content).toContain("the file exists");
    expect(tool?.content).not.toContain("subagent requires description");
    expect(tool?.tool_call_arguments ?? "").toBe(storedArgs);

    const transcript = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "messages.jsonl"),
      "utf8",
    );
    expect(transcript).toContain("source_ref");
    expect(transcript).not.toContain("z".repeat(40));
    expect(transcript).not.toContain(task.slice(0, 80));

    expect(outboundRequests.length).toBeGreaterThanOrEqual(2);
    const followUp = JSON.stringify(outboundRequests.filter((req) => !systemText(req).includes("You are an explore subagent")).at(-1)?.messages ?? []);
    expect(followUp).toContain("source_ref");
    expect(followUp).toContain(packed.source_ref!.path!);
    expect(followUp).not.toContain("z".repeat(40));
  });

  it("runs a subagent whose in-memory arguments are already the packed source_ref", async () => {
    const raw = JSON.stringify({
      description: "check status file",
      subagent_type: "explore",
      task: "Read status.txt and say whether it exists. Do not quote it. " + "w".repeat(600),
    });
    await writeFile(join(workspace, "status.txt"), "ok\n", "utf8");
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider: { chatStream() { return chunks([]); } } });
    const meta = await rt.createSession();
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: meta.session_id, toolCallId: "call_packed" },
      "subagent",
      raw,
    );
    expect(parseAgentCall(stored).ok).toBe(false);

    let parentCalls = 0;
    const provider: LlmProvider = {
      chatStream(req) {
        if (systemText(req).includes("You are an explore subagent")) {
          return chunks([{ type: "text", text: "the file exists" }]);
        }
        parentCalls += 1;
        if (parentCalls === 1) {
          return chunks([
            {
              type: "tool_call_delta",
              tool_call: {
                id: "call_packed",
                type: "function",
                function: { name: "subagent", arguments: stored },
              },
            },
          ]);
        }
        return chunks([{ type: "text", text: "done" }]);
      },
    };
    const running = new AgentRuntime({ workspacePath: workspace, config: config(), provider });
    await running.submit(meta.session_id, "look");
    const msgs = await running.loadMessages(meta.session_id);
    const tool = msgs.find((m) => m.role === "tool" && m.name === "subagent");
    expect(tool?.is_error).toBe(false);
    expect(tool?.content).toContain("the file exists");
    expect(tool?.content).not.toContain("subagent requires description");
    expect(tool?.tool_call_arguments ?? "").toContain("source_ref");
    expect(tool?.tool_call_arguments ?? "").not.toContain("w".repeat(40));
  });

  it("executes a long write when the model returns only the packed source_ref", async () => {
    const content = "UNIQUE_WRITE_BODY_" + "Q".repeat(800);
    const raw = JSON.stringify({ path: "out.html", content });
    const bootstrap = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider: { chatStream() { return chunks([]); } },
    });
    const meta = await bootstrap.createSession();
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: meta.session_id, toolCallId: "call_write" },
      "write",
      raw,
    );
    expect(JSON.parse(stored).content).toBeUndefined();

    let calls = 0;
    const provider: LlmProvider = {
      chatStream() {
        calls += 1;
        if (calls === 1) {
          return chunks([
            {
              type: "tool_call_delta",
              tool_call: {
                id: "call_write",
                type: "function",
                function: { name: "write", arguments: stored },
              },
            },
          ]);
        }
        return chunks([{ type: "text", text: "done" }]);
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider });
    await rt.submit(meta.session_id, "write it");
    expect(await readFile(join(workspace, "out.html"), "utf8")).toBe(content);
    const msgs = await rt.loadMessages(meta.session_id);
    const tool = msgs.find((m) => m.role === "tool" && m.name === "write");
    expect(tool?.is_error).toBe(false);
    expect(tool?.tool_call_arguments ?? "").toContain("source_ref");
    expect(tool?.tool_call_arguments ?? "").not.toContain("UNIQUE_WRITE_BODY_");
  });

  it("executes a long edit and an MCP tool when only the packed source_ref is provided", async () => {
    await mkdir(join(workspace, "src"), { recursive: true });
    await writeFile(join(workspace, "src", "app.ts"), "o".repeat(400), "utf8");
    const editRaw = JSON.stringify({
      path: "src/app.ts",
      old_string: "o".repeat(400),
      new_string: "n".repeat(400),
    });
    let mcpQuery = "";
    const mcpTool: Tool = {
      definition: {
        name: "mcp__demo__search",
        description: "demo search",
        parameters: {
          type: "object",
          properties: { query: { type: "string" }, limit: { type: "number" } },
          required: ["query"],
        },
      },
      async execute(args) {
        if (typeof args.query !== "string") return { content: "missing query", is_error: true };
        mcpQuery = args.query;
        return { content: `ok:${args.query.length}`, is_error: false };
      },
    };
    const tools = new ToolHost([...createBuiltinTools(), mcpTool]);
    const bootstrap = new AgentRuntime({
      workspacePath: workspace,
      config: config(),
      provider: { chatStream() { return chunks([]); } },
      tools,
    });
    const meta = await bootstrap.createSession();
    const editStored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: meta.session_id, toolCallId: "call_edit" },
      "edit",
      editRaw,
    );
    const mcpRaw = JSON.stringify({ query: "q".repeat(700), limit: 5 });
    const mcpStored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: meta.session_id, toolCallId: "call_mcp" },
      "mcp__demo__search",
      mcpRaw,
    );
    expect(JSON.parse(editStored).old_string).toBeUndefined();
    expect(JSON.parse(mcpStored).query).toBeUndefined();

    let calls = 0;
    const provider: LlmProvider = {
      chatStream() {
        calls += 1;
        if (calls === 1) {
          return chunks([
            {
              type: "tool_call_delta",
              tool_call: {
                id: "call_edit",
                type: "function",
                function: { name: "edit", arguments: editStored },
              },
            },
            {
              type: "tool_call_delta",
              tool_call: {
                id: "call_mcp",
                type: "function",
                function: { name: "mcp__demo__search", arguments: mcpStored },
              },
            },
          ]);
        }
        return chunks([{ type: "text", text: "done" }]);
      },
    };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider, tools });
    await rt.submit(meta.session_id, "edit and search");
    expect(await readFile(join(workspace, "src", "app.ts"), "utf8")).toBe("n".repeat(400));
    expect(mcpQuery).toBe("q".repeat(700));
    const msgs = await rt.loadMessages(meta.session_id);
    const editTool = msgs.find((m) => m.role === "tool" && m.name === "edit");
    const mcpToolMsg = msgs.find((m) => m.role === "tool" && m.name === "mcp__demo__search");
    expect(editTool?.is_error).toBe(false);
    expect(mcpToolMsg?.is_error).toBe(false);
    expect(mcpToolMsg?.content).toBe("ok:700");
    expect(editTool?.tool_call_arguments ?? "").toContain("source_ref");
    expect(mcpToolMsg?.tool_call_arguments ?? "").toContain("source_ref");
    expect(editTool?.tool_call_arguments ?? "").not.toContain("o".repeat(40));
    expect(mcpToolMsg?.tool_call_arguments ?? "").not.toContain("q".repeat(40));
  });
});
