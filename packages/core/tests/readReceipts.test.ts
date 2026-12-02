import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assembleContext } from "../src/context/assemble.js";
import { readTool, READ_PREVIEW_LINES, READ_PREVIEW_MAX_CHARS } from "../src/tools/read.js";
import { RECEIPT_NOTE_MAX, clampReceiptNote } from "../src/tools/toolReceipt.js";
import { createPathPolicy } from "../src/pathPolicy.js";
import type { Message, ToolCall } from "../src/types.js";

async function ctx(content: string) {
  const ws = await mkdtemp(join(tmpdir(), "read-receipt-"));
  await writeFile(join(ws, "a.txt"), content);
  return {
    workspacePath: ws,
    pathPolicy: createPathPolicy({ workspacePath: ws }),
    bashTimeoutMs: 1000,
    maxToolOutputChars: 1000000,
    maxReadChars: 1,
    maxSearchResults: 50,
  };
}

function msg(partial: Partial<Message> & Pick<Message, "id" | "role" | "content">): Message {
  return {
    session_id: "s",
    turn_id: "t",
    created_at: "2026-12-01T00:00:00.000Z",
    ...partial,
  };
}

describe("read receipts", () => {
  it("uses an 80-line default preview window and an 8000-character preview body cap", () => {
    expect(READ_PREVIEW_LINES).toBe(80);
    expect(READ_PREVIEW_MAX_CHARS).toBe(8000);
    expect(String(readTool.definition.description)).toMatch(/8000/);
  });

  it("returns a relative-path receipt plus at most 80 lines on a new read of a long file", async () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line-${i + 1}`);
    const c = await ctx(lines.join("\n"));
    const r = await readTool.execute({ path: "a.txt" }, c as never);
    expect(r.is_error).toBe(false);
    expect(r.content).toContain("a.txt");
    expect(r.content).not.toContain(c.workspacePath);
    expect(r.content).not.toMatch(/^[A-Za-z]:/m);
    expect(r.content).toMatch(/200/);
    expect(r.content).toMatch(/offset/i);
    expect(r.content).toContain("1\tline-1");
    expect(r.content).toContain("80\tline-80");
    expect(r.content).not.toContain("81\tline-81");
    expect(r.content).not.toContain("line-200");
    expect(r.content.startsWith("1\tline-1")).toBe(true);
    expect(r.content).toContain(`Read: a.txt（上方是 1–80/200 行预览，往后看用 offset）`);
    expect(r.content).not.toMatch(/Read receipt/i);
  });

  it("still includes the current range preview when paging with offset", async () => {
    const lines = Array.from({ length: 150 }, (_, i) => `row-${i + 1}`);
    const c = await ctx(lines.join("\n"));
    const r = await readTool.execute({ path: "a.txt", offset: 10, limit: 200 }, c as never);
    expect(r.content).toContain("a.txt");
    expect(r.content).toContain("10\trow-10");
    expect(r.content).toContain("89\trow-89");
    expect(r.content).not.toContain("90\trow-90");
    expect(r.content).toMatch(/offset=90/i);
  });

  it("returns a short file in full together with a relative receipt", async () => {
    const lines = Array.from({ length: 20 }, (_, i) => `short-${i + 1}`);
    const c = await ctx(lines.join("\n"));
    const r = await readTool.execute({ path: "a.txt" }, c as never);
    expect(r.content).toContain("1\tshort-1");
    expect(r.content).toContain("20\tshort-20");
    expect(r.content).toContain("a.txt");
    expect(r.content).not.toContain(c.workspacePath);
    expect(r.content.startsWith("1\tshort-1")).toBe(true);
    expect(r.content).toContain(`Read: a.txt（1–20/20，已完整）`);
    expect(r.content).not.toMatch(/Read receipt/i);
  });


  it("stops the preview body at 8000 characters and keeps the receipt header separate", async () => {
    const lines = Array.from({ length: 80 }, () => "x".repeat(200));
    const c = await ctx(lines.join("\n"));
    const r = await readTool.execute({ path: "a.txt" }, c as never);
    expect(r.is_error).toBe(false);
    const preview = r.content.split(/\r?\n/).filter((line) => /^\d+\t/.test(line)).join("\n");
    expect(preview.length).toBeGreaterThan(0);
    expect(preview.length).toBeLessThanOrEqual(READ_PREVIEW_MAX_CHARS);
    expect(r.content).toContain("1\t");
    expect(r.content).toMatch(/offset=/i);
    expect(r.content).toMatch(/To read more, call read with offset/i);
    // The header is not squeezed into the 500-character note cap as a substitute for this body cap.
    expect(r.content.length).toBeGreaterThan(500);
    expect(preview.split("\n").length).toBeLessThan(80);
  });

  it("caps the receipt header at 500 characters without shrinking the preview body", () => {
    const path = `.agent/${"p".repeat(600)}.txt`;
    const header = clampReceiptNote(`Read: ${path}（上方是 1–80/100 行预览，往后看用 offset）\nTo read more, call read with offset and limit.`, path);
    expect(header.length).toBeLessThanOrEqual(RECEIPT_NOTE_MAX);
    expect(header).toMatch(/Full content/i);
  });

  it("keeps the preview on the first outbound request, then leaves only the receipt after the model replies", () => {
    const preview = [
      "1\tfirst",
      "2\tsecond",
      "80\tlast-preview",
      "Read: a.txt（上方是 1–80/100 行预览，往后看用 offset）",
      "returned absolute lines 1-80 of 100 lines; continue offset=81",
      "To read more, call read with offset and limit (e.g. offset=81).",
      "",
      "Tool rounds left: 7 of 8. Further calls are optional; do not reread a range already shown.",
    ].join("\n");
    const call: ToolCall = {
      id: "call_read",
      type: "function",
      function: { name: "read", arguments: JSON.stringify({ path: "a.txt" }) },
    };
    const assistant = msg({
      id: "a1",
      role: "assistant",
      content: "",
      tool_calls: [call],
    });
    const tool = msg({
      id: "r1",
      role: "tool",
      name: "read",
      tool_call_id: "call_read",
      content: preview,
      tool_call_arguments: JSON.stringify({ path: "a.txt" }),
    });
    const first = assembleContext({
      systemPrompt: "sys",
      history: [msg({ id: "u1", role: "user", content: "read it" }), assistant],
      currentUser: tool,
      budget: { historyTokenLimit: 100_000, toolResultKeepTokens: 50_000 },
    });
    expect(first.messages.find((m) => m.tool_call_id === "call_read")?.content).toBe(preview);

    const later = assembleContext({
      systemPrompt: "sys",
      history: [
        msg({ id: "u1", role: "user", content: "read it" }),
        assistant,
        tool,
        msg({ id: "a2", role: "assistant", content: "I saw the first 80 lines." }),
      ],
      currentUser: msg({ id: "u2", role: "user", turn_id: "t2", content: "continue" }),
      budget: { historyTokenLimit: 100_000, toolResultKeepTokens: 50_000 },
    });
    const stub = String(later.messages.find((m) => m.tool_call_id === "call_read")?.content ?? "");
    expect(stub).toContain("a.txt");
    expect(stub).toMatch(/offset/i);
    expect(stub).toContain("Tool rounds left: 7 of 8");
    expect(stub).not.toContain("1\tfirst");
    expect(stub).not.toContain("80\tlast-preview");
    expect(tool.content).toBe(preview);
  });
});
