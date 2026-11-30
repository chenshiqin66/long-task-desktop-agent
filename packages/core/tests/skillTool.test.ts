import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { skillTool } from "../src/tools/skill.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "skill-ws-"));
  const skillsRoot = await mkdtemp(join(tmpdir(), "skills-"));
  const dir = join(skillsRoot, "demo");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), "# Demo\n");
  await writeFile(join(dir, "ref.md"), "reference\n");
  return { workspacePath: ws, skillsRoot, bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("skill", () => {
  it("按名字加载 SKILL.md，按相对路径加载支持文件", async () => {
    const c = await ctx();
    expect((await skillTool.execute({ name: "demo" }, c as never)).content).toContain("# Demo");
    expect((await skillTool.execute({ name: "demo", path: "ref.md" }, c as never)).content).toContain("reference");
  });
  it("拒绝 skill root 外的路径", async () => {
    const c = await ctx();
    expect((await skillTool.execute({ name: "demo", path: "../secret" }, c as never)).is_error).toBe(true);
  });
});
