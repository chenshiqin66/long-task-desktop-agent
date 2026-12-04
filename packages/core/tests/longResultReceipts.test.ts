import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPathPolicy } from "../src/pathPolicy.js";
import { McpPool } from "../src/mcp/pool.js";
import type { OpenedMcp } from "../src/mcp/connect.js";
import type { McpServerConfig } from "../src/mcp/store.js";
import { grepTool } from "../src/tools/grep.js";
import { readTool } from "../src/tools/read.js";
import { runSkillScriptTool } from "../src/tools/runSkillScript.js";
import { shellTool } from "../src/tools/shell.js";
import { installSkill } from "../src/skills/installedSkills.js";
import {
  TOOL_RESULT_RECEIPT_MAX_CHARS,
  persistLongToolResult,
} from "../src/tools/toolReceipt.js";
import type { ToolContext } from "../src/tools/types.js";
import { rmWorkspace } from "./rmWorkspace.js";

async function makeCtx(toolCallId: string, over: Partial<ToolContext> = {}): Promise<ToolContext> {
  const workspace = await mkdtemp(join(tmpdir(), "long-result-"));
  return {
    workspacePath: workspace,
    pathPolicy: createPathPolicy({ workspacePath: workspace }),
    bashTimeoutMs: 8_000,
    maxToolOutputChars: 20_000,
    maxReadChars: 50_000,
    maxSearchResults: 200,
    sessionId: "sess-long",
    toolCallId,
    ...over,
  };
}

function savedPath(content: string): string {
  const pathMatch = content.match(/Full output saved at: (\S+)/);
  expect(pathMatch?.[1]).toBeTruthy();
  const rel = pathMatch![1]!.trim();
  expect(rel.startsWith(".agent/sessions/")).toBe(true);
  expect(rel.includes("\\")).toBe(false);
  expect(rel).not.toMatch(/^[A-Za-z]:/);
  return rel;
}

describe("long tool result receipts", () => {
  const workspaces: string[] = [];

  afterEach(async () => {
    for (const ws of workspaces.splice(0)) {
      await rmWorkspace(ws);
    }
  });

  it("uses a 2000-character receipt threshold aligned with list", () => {
    expect(TOOL_RESULT_RECEIPT_MAX_CHARS).toBe(2000);
  });

  it("persists a long result and returns only a receipt", async () => {
    const ctx = await makeCtx("call_helper");
    workspaces.push(ctx.workspacePath);
    const body = "B".repeat(2001);
    const result = await persistLongToolResult(ctx, "grep", { content: body, is_error: false });
    expect(result.is_error).toBe(false);
    expect(result.content.length).toBeLessThanOrEqual(2000);
    expect(result.content).toMatch(/2001/);
    expect(result.content).toMatch(/To read more, call read with offset and limit/);
    expect(result.content).not.toContain("B".repeat(80));
    const rel = savedPath(result.content);
    expect(rel).toContain("grep-call_helper.txt");
    expect(await readFile(join(ctx.workspacePath, rel), "utf8")).toBe(body);
  });

  it("leaves short results inline and does not create a tool-results file", async () => {
    const ctx = await makeCtx("call_short");
    workspaces.push(ctx.workspacePath);
    const body = "short enough";
    const result = await persistLongToolResult(ctx, "shell", { content: body, is_error: false });
    expect(result).toEqual({ content: body, is_error: false });
    await expect(
      readFile(join(ctx.workspacePath, ".agent/sessions/sess-long/tool-results/shell-call_short.txt"), "utf8"),
    ).rejects.toThrow();
  });

  it("receipts a long grep page and keeps hits past the old token cut in the saved file", async () => {
    const ctx = await makeCtx("call_grep");
    workspaces.push(ctx.workspacePath);
    const lines: string[] = [];
    for (let i = 0; i < 80; i++) {
      lines.push(`HIT ${String(i).padStart(3, "0")} ${"w".repeat(40)}`);
    }
    await mkdir(join(ctx.workspacePath, "src"), { recursive: true });
    await writeFile(join(ctx.workspacePath, "src", "notes.txt"), lines.join("\n"), "utf8");
    const result = await grepTool.execute({ path: "src", pattern: "HIT", max_results: 80 }, ctx);
    expect(result.is_error).toBe(false);
    expect(result.content).not.toContain("w".repeat(40));
    expect(result.content).not.toMatch(/truncated; use offset or narrow pattern/);
    const rel = savedPath(result.content);
    expect(rel).toContain("grep-call_grep.txt");
    const saved = await readFile(join(ctx.workspacePath, rel), "utf8");
    expect(saved).toContain("HIT 000");
    expect(saved).toContain("HIT 079");
    expect(saved.length).toBeGreaterThan(2000);
    const rec = await readTool.execute({ path: rel, offset: 1, limit: 5 }, ctx);
    expect(rec.is_error).toBe(false);
    expect(rec.content).toContain("HIT 000");
  });

  it("returns a short grep result inline", async () => {
    const ctx = await makeCtx("call_grep_short");
    workspaces.push(ctx.workspacePath);
    await mkdir(join(ctx.workspacePath, "src"), { recursive: true });
    await writeFile(join(ctx.workspacePath, "src", "tiny.txt"), "only once\n", "utf8");
    const result = await grepTool.execute({ path: "src", pattern: "only" }, ctx);
    expect(result.is_error).toBe(false);
    expect(result.content).toContain("only once");
    expect(result.content).not.toMatch(/Full output saved at:/);
  });

  it("receipts long shell output and keeps the captured body on disk", async () => {
    const ctx = await makeCtx("call_shell");
    workspaces.push(ctx.workspacePath);
    const command =
      process.platform === "win32" ? "Write-Output ('Y' * 2500)" : "printf '%s' \"$(python3 -c 'print(\"Y\"*2500)')\"";
    const result = await shellTool.execute(
      { kind: process.platform === "win32" ? "powershell" : "bash", command },
      ctx,
    );
    expect(result.is_error).toBe(false);
    expect(result.content).toMatch(/Full output saved at:/);
    expect(result.content).toMatch(/To read more, call read with offset and limit/);
    expect(result.content).toContain("Y".repeat(80));
    expect(result.content).not.toContain("Y".repeat(2500));
    const rel = savedPath(result.content);
    expect(rel).toContain("shell-call_shell.txt");
    expect(rel.startsWith(".agent/sessions/sess-long/tool-results/")).toBe(true);
    expect(rel).not.toContain("subagents/");
    const saved = await readFile(join(ctx.workspacePath, rel), "utf8");
    expect(saved.replace(/[\r\n]/g, "")).toContain("Y".repeat(2500));
    expect(saved).not.toMatch(/\[truncated\]/);
    expect(saved.length).toBeGreaterThan(2000);
    expect(result.content.length).toBeLessThan(saved.length);
  });

  it("receipts complete long shell output with a 2000-character preview, not a truncated capture", async () => {
    const ctx = await makeCtx("call_shell_cap");
    workspaces.push(ctx.workspacePath);
    const command =
      process.platform === "win32" ? "Write-Output ('x' * 2490)" : "printf '%s' \"$(python3 -c 'print(\"x\"*2490)')\"";
    const result = await shellTool.execute(
      { kind: process.platform === "win32" ? "powershell" : "bash", command },
      ctx,
    );
    expect(result.is_error).toBe(false);
    expect(result.content).toMatch(/Full output saved at:/);
    expect(result.content).toContain("x".repeat(80));
    expect(result.content).not.toContain("x".repeat(2490));
    expect(result.content).not.toMatch(/\[truncated\]/);
    const rel = savedPath(result.content);
    expect(rel).toContain("shell-call_shell_cap.txt");
    const saved = await readFile(join(ctx.workspacePath, rel), "utf8");
    expect(saved.replace(/[\r\n]/g, "")).toContain("x".repeat(2490));
    expect(saved).not.toMatch(/\[truncated\]/);
    expect(result.content.length).toBeLessThan(saved.length);
  });

  it("receipts a long run_skill_script printout", async () => {
    const skillsRoot = await mkdtemp(join(tmpdir(), "skill-receipt-root-"));
    const source = await mkdtemp(join(tmpdir(), "skill-receipt-src-"));
    const ctx = await makeCtx("call_script", { skillsRoot, bashTimeoutMs: 15_000 });
    workspaces.push(ctx.workspacePath);
    try {
      await mkdir(join(source, "scripts"), { recursive: true });
      await writeFile(
        join(source, "SKILL.md"),
        "---\nname: demo\ndescription: Print a long line.\n---\nGo.\n",
        "utf8",
      );
      await writeFile(join(source, "scripts", "echo.js"), "console.log('Z'.repeat(2500));\n", "utf8");
      await installSkill(source, skillsRoot);
      const result = await runSkillScriptTool.execute(
        { name: "demo", path: "scripts/echo.js" },
        ctx,
      );
      expect(result.is_error).toBe(false);
      expect(result.content).not.toContain("Z".repeat(80));
      const rel = savedPath(result.content);
      expect(rel).toContain("run_skill_script-call_script.txt");
      expect(await readFile(join(ctx.workspacePath, rel), "utf8")).toContain("Z".repeat(80));
    } finally {
      await rm(skillsRoot, { recursive: true, force: true });
      await rm(source, { recursive: true, force: true });
    }
  });
});

describe("MCP long result receipts", () => {
  const pools: McpPool[] = [];
  const dirs: string[] = [];

  afterEach(async () => {
    for (const pool of pools.splice(0)) await pool.close();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  it("persists a long MCP payload instead of truncating it into the first outbound result", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-receipt-"));
    dirs.push(dir);
    const open = (_config: McpServerConfig): Promise<OpenedMcp> =>
      Promise.resolve({
        truncated: false,
        tools: [{ name: "search", description: "s", inputSchema: { type: "object", properties: {} } }],
        call: async () => ({ text: "M".repeat(5000), isError: false }),
        close: async () => undefined,
      });
    const pool = new McpPool({ path: join(dir, "mcp-servers.json"), open });
    pools.push(pool);
    await pool.add({
      name: "demo",
      transport: "http",
      url: "https://example.com/mcp",
      autoAllow: true,
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("mcp not connected")), 8_000);
      const stop = pool.onStatus((snap) => {
        if (snap.servers[0]?.state !== "connected") return;
        clearTimeout(timer);
        stop();
        resolve();
      });
      if (pool.snapshot().servers[0]?.state === "connected") {
        clearTimeout(timer);
        stop();
        resolve();
      }
    });
    const [tool] = pool.currentTools();
    const ctx = {
      workspacePath: dir,
      pathPolicy: createPathPolicy({ workspacePath: dir }),
      bashTimeoutMs: 5_000,
      maxToolOutputChars: 4_000,
      maxReadChars: 4_000,
      maxSearchResults: 8,
      sessionId: "sess-mcp",
      toolCallId: "call_mcp",
    };
    const result = await tool!.execute({}, ctx);
    expect(result.is_error).toBe(false);
    expect(result.content).not.toContain("M".repeat(80));
    expect(result.content).not.toMatch(/\[truncated\]/);
    const rel = savedPath(result.content);
    expect(rel).toContain("mcp__demo__search-call_mcp.txt");
    const saved = await readFile(join(dir, rel), "utf8");
    expect(saved).toBe("M".repeat(5000));
    expect(saved).not.toMatch(/\[truncated\]/);
  });
});
