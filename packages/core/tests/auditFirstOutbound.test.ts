import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRuntime } from "../src/runtime/agentRuntime.js";
import { runIsolatedSubagent } from "../src/runtime/subagentRun.js";
import { ToolHost, createBuiltinTools } from "../src/tools/host.js";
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

function toolThenText(name: string, id: string, args: Record<string, unknown>, text = "done"): LlmProvider {
  let calls = 0;
  const outbound: LlmChatRequest[] = [];
  const provider: LlmProvider & { outbound: LlmChatRequest[] } = {
    outbound,
    chatStream(req) {
      outbound.push(req);
      calls += 1;
      if (calls === 1) {
        return (async function* () {
          const chunk: LlmStreamChunk = {
            type: "tool_call_delta",
            tool_call: {
              id,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          };
          yield chunk;
        })();
      }
      return (async function* () {
        yield { type: "text" as const, text };
      })();
    },
  };
  return provider;
}

describe("audit-first outbound in the session runtime", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "audit-first-rt-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("stores long edit arguments as source_ref in messages.jsonl and resends the ref", async () => {
    const old_string = "o".repeat(400);
    const new_string = "n".repeat(400);
    await writeFile(join(workspace, "app.ts"), `${old_string}\n`, "utf8");
    const args = { path: "app.ts", old_string, new_string };
    const provider = toolThenText("edit", "call_edit", args) as LlmProvider & { outbound: LlmChatRequest[] };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider });
    const meta = await rt.createSession();
    await rt.submit(meta.session_id, "edit it");
    expect(await readFile(join(workspace, "app.ts"), "utf8")).toContain("n".repeat(400));

    const msgs = await rt.loadMessages(meta.session_id);
    const assistant = msgs.find((m) => m.role === "assistant" && m.tool_calls?.length);
    const storedArgs = assistant?.tool_calls?.[0]?.function.arguments ?? "";
    const parsed = JSON.parse(storedArgs) as {
      path?: string;
      old_string?: unknown;
      new_string?: unknown;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(parsed.path).toBe("app.ts");
    expect(parsed.old_string).toBeUndefined();
    expect(parsed.new_string).toBeUndefined();
    const raw = JSON.stringify(args);
    expect(parsed.source_ref).toEqual({
      path: `.agent/sessions/${meta.session_id}/tool-args/edit-call_edit.txt`,
      chars: raw.length,
      sha256: sha256(raw),
    });
    expect(await readFile(join(workspace, parsed.source_ref!.path!), "utf8")).toBe(raw);

    const transcript = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "messages.jsonl"),
      "utf8",
    );
    expect(transcript).toContain("source_ref");
    expect(transcript).not.toContain("o".repeat(40));
    expect(transcript).not.toContain("n".repeat(40));

    expect(provider.outbound.length).toBeGreaterThanOrEqual(2);
    const followUp = JSON.stringify(provider.outbound[1]?.messages ?? []);
    expect(followUp).toContain("source_ref");
    expect(followUp).toContain(parsed.source_ref!.path!);
    expect(followUp).not.toContain("o".repeat(40));
  });

  it("stores a long shell result as a receipt in messages.jsonl and keeps the body in tool-results", async () => {
    const command =
      process.platform === "win32" ? "Write-Output ('Y' * 2500)" : "python3 -c 'print(\"Y\"*2500)'";
    const args = { kind: process.platform === "win32" ? "powershell" : "bash", command };
    const provider = toolThenText("shell", "call_shell", args) as LlmProvider & { outbound: LlmChatRequest[] };
    const rt = new AgentRuntime({ workspacePath: workspace, config: config(), provider });
    const meta = await rt.createSession();
    await rt.submit(meta.session_id, "run it");

    const msgs = await rt.loadMessages(meta.session_id);
    const tool = msgs.find((m) => m.role === "tool" && m.name === "shell");
    expect(tool?.is_error).toBe(false);
    expect(tool?.content ?? "").toMatch(/Full output saved at:/);
    expect(tool?.content ?? "").not.toContain("Y".repeat(80));
    const rel = /Full output saved at: (\S+)/.exec(tool?.content ?? "")?.[1];
    expect(rel).toBe(`.agent/sessions/${meta.session_id}/tool-results/shell-call_shell.txt`);
    const saved = await readFile(join(workspace, rel!), "utf8");
    expect(saved).toContain("Y".repeat(80));
    expect(saved.length).toBeGreaterThan(2000);

    const transcript = await readFile(
      join(workspace, ".agent", "sessions", meta.session_id, "messages.jsonl"),
      "utf8",
    );
    expect(transcript).toContain("Full output saved at:");
    expect(transcript).not.toContain("Y".repeat(80));

    expect(provider.outbound.length).toBeGreaterThanOrEqual(2);
    const followUp = JSON.stringify(provider.outbound[1]?.messages ?? []);
    expect(followUp).toContain("Full output saved at:");
    expect(followUp).not.toContain("Y".repeat(80));
  });

  it("writes a subagent long edit source_ref under the parent session tool-args path", async () => {
    const old_string = "o".repeat(400);
    const new_string = "n".repeat(400);
    await writeFile(join(workspace, "app.ts"), `${old_string}\n`, "utf8");
    const args = { path: "app.ts", old_string, new_string };
    let calls = 0;
    const provider: LlmProvider = {
      chatStream() {
        calls += 1;
        if (calls === 1) {
          return (async function* () {
            const chunk: LlmStreamChunk = {
              type: "tool_call_delta",
              tool_call: {
                id: "call_edit",
                type: "function",
                function: { name: "edit", arguments: JSON.stringify(args) },
              },
            };
            yield chunk;
          })();
        }
        return (async function* () {
          yield { type: "text" as const, text: "edited" };
        })();
      },
    };
    const result = await runIsolatedSubagent({
      workspacePath: workspace,
      sessionId: "sess_parent",
      parentTurnId: "turn_parent",
      parentToolCallId: "call_sub",
      config: config(),
      provider,
      skillsRoot: join(workspace, "skills"),
      tools: new ToolHost(createBuiltinTools()),
      signal: new AbortController().signal,
      subagentType: "worker",
      task: "edit the file",
      description: "edit",
      outputDir: workspace,
    });
    expect(result.is_error).toBe(false);
    const refPath = ".agent/sessions/sess_parent/tool-args/edit-call_edit.txt";
    expect(await readFile(join(workspace, refPath), "utf8")).toBe(JSON.stringify(args));

    const agentDirs = await (await import("node:fs/promises")).readdir(
      join(workspace, ".agent", "sessions", "sess_parent", "subagents"),
    );
    expect(agentDirs.length).toBeGreaterThan(0);
    const transcript = await readFile(
      join(workspace, ".agent", "sessions", "sess_parent", "subagents", agentDirs[0]!, "messages.jsonl"),
      "utf8",
    );
    expect(transcript).toContain("source_ref");
    expect(transcript).toContain(refPath);
    expect(transcript).not.toContain("o".repeat(40));
    expect(transcript).not.toMatch(/subagents\/.+\/tool-args/);
    expect(result.content).not.toContain("o".repeat(40));
  });
});
