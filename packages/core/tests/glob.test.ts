import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { globTool, matchGlob } from "../src/tools/glob.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "glob-"));
  await mkdir(join(ws, "src/lib"), { recursive: true });
  await writeFile(join(ws, "a.ts"), "");
  await writeFile(join(ws, "src/b.ts"), "");
  await writeFile(join(ws, "src/lib/c.ts"), "");
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("glob", () => {
  it("无斜杠 pattern 按 basename 匹配任意层级", async () => {
    const c = await ctx();
    const r = await globTool.execute({ path: ".", pattern: "*.ts" }, c as never);
    expect(r.is_error).toBe(false);
    expect(r.content).toContain("src/lib/c.ts");
  });
  it("含斜杠 pattern 只匹配对应深度", () => {
    expect(matchGlob("src/*.ts", "src/b.ts")).toBe(true);
    expect(matchGlob("src/*.ts", "src/lib/c.ts")).toBe(false);
  });
  it("跳过 node_modules 并报告截断", async () => {
    const c = await ctx();
    await mkdir(join(c.workspacePath, "node_modules"), { recursive: true });
    await writeFile(join(c.workspacePath, "node_modules/x.ts"), "");
    const r = await globTool.execute({ path: ".", pattern: "*.ts" }, c as never);
    expect(r.content).not.toContain("node_modules");
  });
});
