import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listTool, LISTING_RECEIPT_MAX_CHARS, LISTING_RECEIPT_MAX_ENTRIES } from "../src/tools/list.js";
import { globTool, GLOB_RECEIPT_MAX_ENTRIES } from "../src/tools/glob.js";
import { readTool } from "../src/tools/read.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx(toolCallId = "call_list") {
  const ws = await mkdtemp(join(tmpdir(), "listing-receipt-"));
  return {
    workspacePath: ws,
    pathPolicy: createPathPolicy({ workspacePath: ws }),
    bashTimeoutMs: 1000,
    maxToolOutputChars: 10000,
    maxReadChars: 50000,
    maxSearchResults: 50,
    sessionId: "sess-list",
    toolCallId,
  };
}

function savedPath(content: string): string {
  const pathMatch = content.match(/Full listing saved at: (\S+)/);
  expect(pathMatch?.[1]).toBeTruthy();
  const rel = pathMatch![1]!.trim();
  expect(rel.startsWith(".agent/sessions/")).toBe(true);
  expect(rel.includes("\\")).toBe(false);
  expect(rel).not.toMatch(/^[A-Za-z]:/);
  return rel;
}

describe("list and glob receipts", () => {
  it("uses a list threshold of 50 entries or 2000 characters, and a glob threshold of 20 entries", () => {
    expect(LISTING_RECEIPT_MAX_ENTRIES).toBe(50);
    expect(LISTING_RECEIPT_MAX_CHARS).toBe(2000);
    expect(GLOB_RECEIPT_MAX_ENTRIES).toBe(20);
  });

  it("returns a short listing directly when under the list threshold", async () => {
    const c = await ctx();
    await writeFile(join(c.workspacePath, "a.txt"), "a");
    await writeFile(join(c.workspacePath, "b.txt"), "b");
    const r = await listTool.execute({ path: "." }, c as never);
    expect(r.is_error).toBe(false);
    expect(r.content).toContain("a.txt");
    expect(r.content).toContain("b.txt");
    expect(r.content).not.toMatch(/Full listing saved at:/);
  });

  it("writes the full list and returns only the count plus a relative path when there are more than 50 entries", async () => {
    const c = await ctx("call_list60");
    for (let i = 0; i < 60; i++) {
      const name = `f${String(i).padStart(3, "0")}.txt`;
      await writeFile(join(c.workspacePath, name), "x");
    }
    const r = await listTool.execute({ path: "." }, c as never);
    expect(r.is_error).toBe(false);
    expect(r.content).toMatch(/60/);
    expect(r.content).not.toContain("f000.txt");
    const rel = savedPath(r.content);
    expect(rel).toContain("list-call_list60.txt");
    const body = await readFile(join(c.workspacePath, rel), "utf8");
    expect(body).toContain("f000.txt");
    expect(body).toContain("f059.txt");
    const rec = await readTool.execute({ path: rel, offset: 1, limit: 10 }, c as never);
    expect(rec.is_error).toBe(false);
    expect(rec.content).toMatch(/1\t/);
    expect(rec.content).toContain("f000.txt");
  });

  it("also uses a receipt when fewer than 50 names still exceed 2000 characters", async () => {
    const c = await ctx("call_list_long");
    await mkdir(join(c.workspacePath, "dir"), { recursive: true });
    const longName = `${"n".repeat(80)}.txt`;
    for (let i = 0; i < 30; i++) {
      await writeFile(join(c.workspacePath, "dir", `${String(i).padStart(2, "0")}-${longName}`), "x");
    }
    const r = await listTool.execute({ path: "dir" }, c as never);
    expect(r.is_error).toBe(false);
    expect(r.content).toMatch(/30/);
    expect(r.content).toMatch(/Full listing saved at:/);
    expect(r.content).not.toContain(longName);
    savedPath(r.content);
  });

  it("returns a glob receipt with the first 20 paths when matches exceed 20 entries", async () => {
    const c = await ctx("call_glob");
    for (let i = 0; i < 25; i++) {
      await writeFile(join(c.workspacePath, `g${String(i).padStart(3, "0")}.ts`), "");
    }
    const r = await globTool.execute({ path: ".", pattern: "*.ts" }, c as never);
    expect(r.is_error).toBe(false);
    expect(r.content).toMatch(/25/);
    expect(r.content).toContain("g000.ts");
    expect(r.content).toContain("g019.ts");
    expect(r.content).not.toContain("g020.ts");
    expect(r.content).not.toContain("g024.ts");
    const rel = savedPath(r.content);
    expect(rel).toContain("glob-call_glob.txt");
    const body = await readFile(join(c.workspacePath, rel), "utf8");
    expect(body).toContain("g000.ts");
    expect(body).toContain("g024.ts");
    const rec = await readTool.execute({ path: rel, offset: 1, limit: 8 }, c as never);
    expect(rec.is_error).toBe(false);
    expect(rec.content).toContain("g000.ts");
  });

  it("overwrites the same glob dump when the same tool_call_id is retried", async () => {
    const c = await ctx("call_retry");
    for (let i = 0; i < 21; i++) {
      await writeFile(join(c.workspacePath, `g${String(i).padStart(3, "0")}.ts`), "");
    }
    const first = await globTool.execute({ path: ".", pattern: "*.ts" }, c as never);
    const rel = savedPath(first.content);
    await writeFile(join(c.workspacePath, "g021.ts"), "");
    const second = await globTool.execute({ path: ".", pattern: "*.ts" }, c as never);
    expect(savedPath(second.content)).toBe(rel);
    const body = await readFile(join(c.workspacePath, rel), "utf8");
    expect(body).toContain("g021.ts");
  });
});
