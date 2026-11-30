import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readTool, READ_MAX_TOKENS } from "../src/tools/read.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx(content: string) {
  const ws = await mkdtemp(join(tmpdir(), "read-"));
  await writeFile(join(ws, "a.txt"), content);
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 1000000, maxReadChars: 1, maxSearchResults: 50 };
}

describe("read", () => {
  it("返回带编号的区间，并报告绝对行号", async () => {
    const c = await ctx("a\nb\nc\n");
    const r = await readTool.execute({ path: "a.txt", offset: 2, limit: 1 }, c as never);
    expect(r.content).toContain("2\tb");
    expect(r.content).toContain("lines 2-2 of 3");
  });
  it("按 25k token 截断，并给出 offset=Y+1", async () => {
    const line = "x".repeat(4000);
    const c = await ctx(Array.from({ length: 300 }, () => line).join("\n"));
    const r = await readTool.execute({ path: "a.txt" }, c as never);
    expect(r.content).toContain("continue");
    expect(r.content).toMatch(/offset=\d+/);
    expect(r.content.length).toBeLessThan(READ_MAX_TOKENS * 4 + 500);
  });
  it("截断超长单行", async () => {
    const c = await ctx("a".repeat(5000));
    const r = await readTool.execute({ path: "a.txt" }, c as never);
    expect(r.content).toContain("longer than");
  });
  it("拒绝 root 外路径", async () => {
    const c = await ctx("x");
    const r = await readTool.execute({ path: "../x" }, c as never);
    expect(r.is_error).toBe(true);
  });
});
