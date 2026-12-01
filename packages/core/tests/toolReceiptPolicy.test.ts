import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPathPolicy } from "../src/pathPolicy.js";
import {
  RECEIPT_NOTE_MAX,
  clampReceiptNote,
  persistToolArtifact,
  relativeToolResultPath,
} from "../src/tools/toolReceipt.js";
import { readTool } from "../src/tools/read.js";
import type { ToolContext } from "../src/tools/types.js";

async function ctx(over: Partial<ToolContext> = {}): Promise<ToolContext> {
  const ws = await mkdtemp(join(tmpdir(), "receipt-policy-"));
  return {
    workspacePath: ws,
    pathPolicy: createPathPolicy({ workspacePath: ws }),
    bashTimeoutMs: 1000,
    maxToolOutputChars: 10_000,
    maxReadChars: 50_000,
    maxSearchResults: 50,
    sessionId: "sess-policy",
    toolCallId: "call/abc",
    ...over,
  };
}

describe("tool receipt policy", () => {
  it("caps receipt notes at 500 characters and keeps a pointer to the saved path", () => {
    expect(RECEIPT_NOTE_MAX).toBe(500);
    const path = ".agent/sessions/sess-policy/tool-results/list-call_abc.txt";
    const note = clampReceiptNote(`N results. ${"x".repeat(600)} saved at: ${path}`, path);
    expect(note.length).toBeLessThanOrEqual(500);
    expect(note).toContain(path);
    expect(note).toMatch(/Full content/i);
  });

  it("names the dump file from a sanitized tool_call_id and overwrites on retry", async () => {
    const c = await ctx({ toolCallId: "call/../weird" });
    const rel = relativeToolResultPath(c, "list");
    expect(rel).toBe(".agent/sessions/sess-policy/tool-results/list-call_.._weird.txt");
    expect(rel.includes("\\")).toBe(false);
    expect(rel).not.toMatch(/^[A-Za-z]:/);

    const first = await persistToolArtifact(c, "list", "one");
    expect(first).toBe(rel);
    const second = await persistToolArtifact(c, "list", "two");
    expect(second).toBe(rel);
    const body = await readFile(join(c.workspacePath, rel), "utf8");
    expect(body).toBe("two");

    const rec = await readTool.execute({ path: rel, offset: 1, limit: 5 }, c);
    expect(rec.is_error).toBe(false);
    expect(rec.content).toContain("two");
  });

  it("lets read open a workspace-relative receipt path", async () => {
    const c = await ctx({ toolCallId: "call_readback" });
    await writeFile(join(c.workspacePath, "src.txt"), "hello-receipt");
    const rel = await persistToolArtifact(c, "web_search", "saved body");
    const rec = await readTool.execute({ path: rel }, c);
    expect(rec.is_error).toBe(false);
    expect(rec.content).toContain(rel.replace(/\\/g, "/"));
    expect(rec.content).toContain("saved body");
    expect(rec.content).not.toMatch(/^[A-Za-z]:/m);
  });
});
