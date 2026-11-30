import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeTool } from "../src/tools/write.js";
import { editTool } from "../src/tools/edit.js";
import { listTool } from "../src/tools/list.js";
import { deleteTool } from "../src/tools/delete.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "files-"));
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("file tools", () => {
  it("通过 PathPolicy 写入、编辑、列出、删除", async () => {
    const c = await ctx();
    expect((await writeTool.execute({ path: "a.txt", content: "hello" }, c as never)).is_error).toBe(false);
    expect((await editTool.execute({ path: "a.txt", old_string: "hello", new_string: "hi" }, c as never)).is_error).toBe(false);
    expect(await readFile(join(c.workspacePath, "a.txt"), "utf8")).toBe("hi");
    expect((await listTool.execute({ path: "." }, c as never)).content).toContain("a.txt");
    expect((await deleteTool.execute({ path: "a.txt" }, c as never)).is_error).toBe(false);
  });
  it("拒绝 symlink 写入目标", async () => {
    const c = await ctx();
    await writeFile(join(c.workspacePath, "real.txt"), "x");
    try { await symlink("real.txt", join(c.workspacePath, "link.txt")); } catch { return; }
    expect((await writeTool.execute({ path: "link.txt", content: "y" }, c as never)).is_error).toBe(true);
  });
  it("拒绝 root 外路径", async () => {
    const c = await ctx();
    expect((await writeTool.execute({ path: "../x", content: "x" }, c as never)).is_error).toBe(true);
  });
});
