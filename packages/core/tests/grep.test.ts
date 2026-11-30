import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { grepTool } from "../src/tools/grep.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "grep-"));
  await mkdir(join(ws, "src"), { recursive: true });
  await writeFile(join(ws, "src/a.ts"), "const foo = 1;\nconst bar = 2;\nconst foo = 3;\n");
  await writeFile(join(ws, "src/b.ts"), "const baz = 4;\n");
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("grep", () => {
  it("返回 path:line:text，同一行只算一条", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "foo", path: "src" }, c as never);
    expect(r.content).toContain("src/a.ts:1:const foo = 1;");
    expect(r.content).toContain("src/a.ts:3:const foo = 3;");
    expect((r.content.match(/src\/a\.ts:1:/g) ?? []).length).toBe(1);
  });
  it("用 offset 和 max_results 分页", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "foo", path: "src", max_results: 1, offset: 1 }, c as never);
    expect(r.content).toContain("src/a.ts:3:");
    expect(r.content).not.toContain("src/a.ts:1:");
  });
  it("支持 context_lines 和 regex", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "^const", path: "src", regex: true, context_lines: 1 }, c as never);
    expect(r.content).toContain("src/a.ts:1:");
    expect(r.content).toContain("--");
  });
  it("跳过默认忽略目录", async () => {
    const c = await ctx();
    await mkdir(join(c.workspacePath, "node_modules"), { recursive: true });
    await writeFile(join(c.workspacePath, "node_modules/x.ts"), "foo\n");
    const r = await grepTool.execute({ pattern: "foo", path: "." }, c as never);
    expect(r.content).not.toContain("node_modules");
  });
  it("拒绝 root 外路径", async () => {
    const c = await ctx();
    const r = await grepTool.execute({ pattern: "x", path: "../outside" }, c as never);
    expect(r.is_error).toBe(true);
  });
});
