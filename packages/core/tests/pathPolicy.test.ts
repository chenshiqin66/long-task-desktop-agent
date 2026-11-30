import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPathPolicy } from "../src/pathPolicy.js";

describe("PathPolicy", () => {
  it("能解析工作区相对路径和绝对路径", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    await writeFile(join(ws, "a.txt"), "x");
    const p = createPathPolicy({ workspacePath: ws });
    const rel = await p.resolveExisting("a.txt");
    const abs = await p.resolveExisting(join(ws, "a.txt"));
    expect(rel).toMatchObject({ displayPath: "a.txt" });
    expect(abs).toMatchObject({ displayPath: "a.txt" });
  });

  it("拒绝父目录越界和兄弟目录前缀", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    const sibling = `${ws}-sibling`;
    await mkdir(sibling);
    const p = createPathPolicy({ workspacePath: ws });
    expect(await p.resolveExisting("../x")).toEqual({ error: expect.stringContaining("outside") });
    expect(await p.resolveExisting(sibling)).toEqual({ error: expect.stringContaining("outside") });
  });

  it("支持只读和可写的 additional root", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    const extra = await mkdtemp(join(tmpdir(), "pp-extra-"));
    await writeFile(join(extra, "b.txt"), "x");
    const p = createPathPolicy({ workspacePath: ws, additionalRoots: [{ path: extra }] });
    expect(await p.resolveExisting(join(extra, "b.txt"))).toMatchObject({ displayPath: "b.txt" });
    expect(await p.resolveWritable(join(extra, "new.txt"))).toEqual({ error: expect.stringContaining("read-only") });
  });

  it("拒绝逃出 root 的 symlink", async () => {
    const ws = await mkdtemp(join(tmpdir(), "pp-"));
    const outside = await mkdtemp(join(tmpdir(), "pp-out-"));
    await writeFile(join(outside, "secret.txt"), "x");
    try {
      await symlink(outside, join(ws, "link"));
    } catch {
      return; // Windows 没有 symlink 权限时跳过
    }
    const p = createPathPolicy({ workspacePath: ws });
    expect(await p.resolveExisting("link/secret.txt")).toEqual({ error: expect.stringContaining("outside") });
  });
});
