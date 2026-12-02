import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assembleContext } from "../src/context/assemble.js";
import type { Message } from "../src/types.js";
import {
  argumentsForStorage,
  relativeToolArgPath,
  toolCallsForStorage,
} from "../src/tools/toolArgs.js";
import { rmWorkspace } from "./rmWorkspace.js";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function sourceRefOf(stored: string): { path?: string; chars?: number; sha256?: string } {
  const parsed = JSON.parse(stored) as { source_ref?: { path?: string; chars?: number; sha256?: string } };
  return parsed.source_ref ?? {};
}

describe("general tool argument source_ref storage", () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "tool-args-ref-"));
  });

  afterEach(async () => {
    await rmWorkspace(workspace);
  });

  it("persists long edit arguments and keeps only path plus source_ref", async () => {
    const raw = JSON.stringify({
      path: "src/app.ts",
      old_string: "o".repeat(400),
      new_string: "n".repeat(400),
    });
    expect(raw.length).toBeGreaterThan(500);
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_e", toolCallId: "call_edit" },
      "edit",
      raw,
    );
    const parsed = JSON.parse(stored) as {
      path?: string;
      old_string?: unknown;
      new_string?: unknown;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(parsed.path).toBe("src/app.ts");
    expect(parsed.old_string).toBeUndefined();
    expect(parsed.new_string).toBeUndefined();
    expect(parsed.source_ref).toEqual({
      path: ".agent/sessions/sess_e/tool-args/edit-call_edit.txt",
      chars: raw.length,
      sha256: sha256(raw),
    });
    expect(stored).not.toContain("o".repeat(40));
    expect(stored).not.toContain("n".repeat(40));
    expect(await readFile(join(workspace, parsed.source_ref!.path!), "utf8")).toBe(raw);
  });

  it("persists a long shell command and keeps short fields plus source_ref", async () => {
    const raw = JSON.stringify({
      kind: "powershell",
      cwd: ".",
      timeout: 8000,
      command: "Write-Output " + "x".repeat(600),
    });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_s", toolCallId: "call_shell" },
      "shell",
      raw,
    );
    const parsed = JSON.parse(stored) as {
      kind?: string;
      cwd?: string;
      timeout?: number;
      command?: unknown;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(parsed.kind).toBe("powershell");
    expect(parsed.cwd).toBe(".");
    expect(parsed.timeout).toBe(8000);
    expect(parsed.command).toBeUndefined();
    expect(parsed.source_ref).toEqual({
      path: ".agent/sessions/sess_s/tool-args/shell-call_shell.txt",
      chars: raw.length,
      sha256: sha256(raw),
    });
    expect(stored).not.toContain("x".repeat(40));
    expect(await readFile(join(workspace, parsed.source_ref!.path!), "utf8")).toBe(raw);
  });

  it("persists long arguments for an arbitrary MCP tool name using the same source_ref shape", async () => {
    const raw = JSON.stringify({ query: "q".repeat(700), limit: 5 });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_m", toolCallId: "call_mcp" },
      "mcp__demo__search",
      raw,
    );
    const parsed = JSON.parse(stored) as {
      query?: unknown;
      limit?: number;
      source_ref?: { path?: string; chars?: number; sha256?: string };
    };
    expect(parsed.query).toBeUndefined();
    expect(parsed.limit).toBe(5);
    expect(parsed.source_ref).toEqual({
      path: ".agent/sessions/sess_m/tool-args/mcp__demo__search-call_mcp.txt",
      chars: raw.length,
      sha256: sha256(raw),
    });
    expect(await readFile(join(workspace, parsed.source_ref!.path!), "utf8")).toBe(raw);
  });

  it("leaves short non-write arguments inline and does not create a tool-args file", async () => {
    const raw = JSON.stringify({ path: "src/app.ts", old_string: "a", new_string: "b" });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_e", toolCallId: "call_edit_short" },
      "edit",
      raw,
    );
    expect(stored).toBe(raw);
    await expect(
      readFile(join(workspace, relativeToolArgPath("sess_e", "edit", "call_edit_short")), "utf8"),
    ).rejects.toThrow();
  });

  it("does not rewrite ask_user arguments into a source_ref", async () => {
    const raw = JSON.stringify({ question: "q".repeat(600), options: ["a"] });
    const stored = await argumentsForStorage(
      { workspacePath: workspace, sessionId: "sess_a", toolCallId: "call_ask" },
      "ask_user",
      raw,
    );
    expect(stored).not.toContain("source_ref");
    await expect(
      readFile(join(workspace, relativeToolArgPath("sess_a", "ask_user", "call_ask")), "utf8"),
    ).rejects.toThrow();
  });

  it("keeps source_ref on the outbound assemble copy for edit and shell", async () => {
    const editRaw = JSON.stringify({
      path: "src/app.ts",
      old_string: "o".repeat(400),
      new_string: "n".repeat(400),
    });
    const storedCalls = await toolCallsForStorage({ workspacePath: workspace, sessionId: "sess_e" }, [
      {
        id: "call_edit",
        type: "function" as const,
        function: { name: "edit", arguments: editRaw },
      },
    ]);
    const assistant: Message = {
      id: "a",
      session_id: "sess_e",
      turn_id: "t",
      role: "assistant",
      content: "",
      tool_calls: storedCalls,
      created_at: "2026-12-02T00:00:00.000Z",
    };
    const tool: Message = {
      id: "tool",
      session_id: "sess_e",
      turn_id: "t",
      role: "tool",
      name: "edit",
      tool_call_id: "call_edit",
      content: "Updated src/app.ts",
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
    const outbound = sent?.tool_calls?.[0]?.function.arguments ?? "";
    expect(outbound).toContain("source_ref");
    expect(outbound).toContain(".agent/sessions/sess_e/tool-args/edit-call_edit.txt");
    expect(outbound).not.toContain("o".repeat(40));
    expect(outbound).not.toMatch(/已从发给模型的副本中省略/);
    expect(sourceRefOf(outbound).chars).toBe(editRaw.length);
  });
});
