import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AssembledMessage } from "../src/context/assemble.js";
import {
  offloadMessages,
  overflowDir,
  pickOffloadIndices,
  transcriptText,
} from "../src/context/offload.js";
import type { Message, ToolCall } from "../src/types.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function raw(
  id: string,
  role: Message["role"],
  content: string,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    session_id: "s",
    turn_id: "t",
    role,
    content,
    created_at: "2026-11-30T00:00:00.000Z",
    ...extra,
  };
}

function call(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function out(rawMessages: Message[]): AssembledMessage[] {
  return [
    { role: "system", content: "SYSTEM" },
    ...rawMessages.map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.name ? { name: message.name } : {}),
      ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
      ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
    })),
  ];
}

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "token-offload-"));
  dirs.push(dir);
  return dir;
}

describe("offloadMessages", () => {
  it("writes manifest, transcript and result files and keeps recent rows", async () => {
    const ws = await workspace();
    const read = call("c_old", "read_file", { path: "src/old.ts" });
    const latest = call("c_latest", "read_file", { path: "src/latest.ts" });
    const rawMessages: Message[] = [
      raw("u1", "user", "first task"),
      raw("a1", "assistant", "", { tool_calls: [read] }),
      raw("t1", "tool", "OLD BODY ".repeat(50), {
        name: "read_file",
        tool_call_id: "c_old",
        tool_call_arguments: JSON.stringify({ path: "src/old.ts" }),
      }),
      raw("u2", "user", "second"),
      raw("a2", "assistant", "", { tool_calls: [latest] }),
      raw("t2", "tool", "LATEST", {
        name: "read_file",
        tool_call_id: "c_latest",
        tool_call_arguments: JSON.stringify({ path: "src/latest.ts" }),
      }),
      raw("u3", "user", "third"),
      raw("a3", "assistant", "done"),
      raw("u4", "user", "now"),
    ];
    const prepared = out(rawMessages);
    const indices = pickOffloadIndices(prepared);
    expect(indices.size).toBeGreaterThan(0);

    const result = await offloadMessages({
      workspacePath: ws,
      sessionId: "sess",
      turnId: "turn",
      requestId: "req",
      rawMessages,
      prepared: { messages: prepared, sentImages: prepared.map(() => []) },
      offloadIndices: indices,
      heading: "Test overflow",
      note: "older rows moved",
    });

    expect(result.manifestPath).toBeTruthy();
    expect(result.manifestPath.replace(/\\/g, "/")).toContain(
      ".agent/sessions/sess/overflow/turn/req/manifest.md",
    );
    const base = overflowDir(ws, "sess", "turn", "req");
    expect((await stat(join(base, "manifest.md"))).isFile()).toBe(true);
    expect((await stat(join(base, "transcript.txt"))).isFile()).toBe(true);
    const manifest = await readFile(join(base, "manifest.md"), "utf8");
    expect(manifest).toContain("transcript.txt");
    expect(manifest).toContain("message u2");
    expect(manifest).toContain("transcript 行 ");
    const transcript = await readFile(join(base, "transcript.txt"), "utf8");
    expect(transcript).toContain("first task");
    expect(transcript).toContain("OLD BODY");
    const toolFile = await readFile(join(base, "results", "c_old.txt"), "utf8");
    expect(toolFile).toContain("OLD BODY");
    expect(result.messages.some((m) => m.content === "first task")).toBe(true);
    expect(result.messages.some((m) => m.content === "now")).toBe(true);
    expect(String(result.messages[0]?.content)).toContain("older rows moved");
  });

  it("keeps tool call pairs together", async () => {
    const ws = await workspace();
    const a = call("c1", "read_file", { path: "a.ts" });
    const b = call("c2", "read_file", { path: "b.ts" });
    const rawMessages: Message[] = [
      raw("u0", "user", "task"),
      raw("a1", "assistant", "", { tool_calls: [a, b] }),
      raw("t1", "tool", "A".repeat(3000), {
        name: "read_file",
        tool_call_id: "c1",
        tool_call_arguments: a.function.arguments,
      }),
      raw("t2", "tool", "B".repeat(3000), {
        name: "read_file",
        tool_call_id: "c2",
        tool_call_arguments: b.function.arguments,
      }),
      raw("u1", "user", "next"),
    ];
    const prepared = out(rawMessages);
    const result = await offloadMessages({
      workspacePath: ws,
      sessionId: "s",
      turnId: "t",
      requestId: "r",
      rawMessages,
      prepared: { messages: prepared, sentImages: prepared.map(() => []) },
      // Offload only one result: its assistant call must go with it.
      offloadIndices: new Set([3]),
      heading: "Pair test",
      note: "",
    });
    const ids = result.offloadedIndices;
    expect(ids).toContain(2); // assistant row
    expect(ids).toContain(3); // c2 result
    const remainingCalls = result.messages.flatMap((m) => m.tool_calls ?? []);
    expect(remainingCalls.map((c) => c.id)).not.toContain("c1");
    expect(remainingCalls.map((c) => c.id)).not.toContain("c2");
  });

  it("formats roles, turns and tool calls in the transcript", () => {
    const text = transcriptText([
      raw("u1", "user", "hello"),
      raw("a1", "assistant", "", { tool_calls: [call("c1", "read_file", { path: "a.ts" })] }),
    ]);
    expect(text).toContain("[user turn=t id=u1");
    expect(text).toContain("工具调用：read_file");
  });
});
