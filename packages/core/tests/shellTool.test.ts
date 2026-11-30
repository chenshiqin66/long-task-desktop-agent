import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shellTool } from "../src/tools/shell.js";
import { createPathPolicy } from "../src/pathPolicy.js";

async function ctx() {
  const ws = await mkdtemp(join(tmpdir(), "shell-"));
  return { workspacePath: ws, pathPolicy: createPathPolicy({ workspacePath: ws }), bashTimeoutMs: 1000, maxToolOutputChars: 10000, maxReadChars: 50000, maxSearchResults: 50 };
}

describe("shell", () => {
  it("在工作区运行并返回输出", async () => {
    const c = await ctx();
    const kind = process.platform === "win32" ? "powershell" : "bash";
    const command = process.platform === "win32" ? "Write-Output ok" : "printf ok";
    const r = await shellTool.execute({ kind, command }, c as never);
    expect(r.content).toContain("ok");
  });
  it("拒绝可写 root 外的 cwd", async () => {
    const c = await ctx();
    const kind = process.platform === "win32" ? "powershell" : "bash";
    const r = await shellTool.execute({ kind, command: "pwd", cwd: "../outside" }, c as never);
    expect(r.is_error).toBe(true);
  });
  it("拒绝平台不支持的 kind", async () => {
    const c = await ctx();
    const bad = process.platform === "win32" ? "bash" : "powershell";
    const r = await shellTool.execute({ kind: bad, command: "pwd" }, c as never);
    expect(r.is_error).toBe(true);
  });
});
