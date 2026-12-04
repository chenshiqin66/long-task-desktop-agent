import { describe, expect, it } from "vitest";
import { buildDefaultSystemPrompt } from "../src/runtime/agentRuntime.js";
import { exploreSystemPrompt, workerSystemPrompt } from "../src/tools/agentTool.js";
import { readTool } from "../src/tools/read.js";
import { webSearchTool } from "../src/tools/webSearch.js";
import { listTool } from "../src/tools/list.js";
import { globTool } from "../src/tools/glob.js";
import { grepTool } from "../src/tools/grep.js";
import { shellTool } from "../src/tools/shell.js";
import { runSkillScriptTool } from "../src/tools/runSkillScript.js";
import { askUserTool } from "../src/tools/askUserTool.js";

describe("tool receipt prompts", () => {
  it("tells the parent model that long results return receipts with workspace-relative paths", () => {
    const prompt = buildDefaultSystemPrompt("/tmp/demo");
    expect(prompt).toMatch(/receipt/i);
    expect(prompt).toContain("web_search");
    expect(prompt).toContain("grep");
    expect(prompt).toContain("shell");
    expect(prompt).toContain("run_skill_script");
    expect(prompt).toContain("mcp__");
    expect(prompt).toMatch(/workspace-relative path/i);
    expect(prompt).not.toContain("absolute path of the file on disk");
    expect(prompt).toMatch(/offset/i);
    expect(prompt).toContain("300");
    expect(prompt).toContain("2000");
    expect(prompt).toContain("20,000");
    expect(prompt).toMatch(/truncated capture/i);
    expect(prompt).toContain("50 MB");
    expect(prompt).toMatch(/does not apply to shell/i);
    expect(prompt).toMatch(/20% from the start/i);
    expect(prompt).not.toContain("read, web_search, list, and glob return a receipt, not the full body");
    expect(prompt).toMatch(/first read result already includes a preview/i);
    expect(prompt).toMatch(/do not reread that same range/i);
    expect(prompt).toMatch(/just a path\/line header/i);
  });

  it("distinguishes grep hit pagination from a saved result body", () => {
    const prompt = buildDefaultSystemPrompt("/tmp/demo");
    expect(prompt).not.toContain("When a search is truncated, narrow path or include, or page with offset.");
    expect(prompt).toContain("more matches exist");
    expect(prompt).toMatch(/do not grep again/i);
  });

  it("documents the receipt contract on the tool definitions", () => {
    const texts = [
      readTool.definition.description,
      webSearchTool.definition.description,
      listTool.definition.description,
      globTool.definition.description,
      grepTool.definition.description,
      shellTool.definition.description,
      runSkillScriptTool.definition.description,
      askUserTool.definition.description,
    ].join("\n");
    expect(texts).toMatch(/receipt/i);
    expect(texts).toMatch(/offset/i);
    expect(texts).toContain("300");
    expect(shellTool.definition.description).not.toMatch(/truncated capture/i);
    expect(shellTool.definition.description).toMatch(/not limited by the 20,000-character tool output cap/i);
    expect(shellTool.definition.description).toContain("50 MB");
    expect(shellTool.definition.description).toMatch(/complete stdout and stderr/i);
    expect(shellTool.definition.description).toMatch(/20% from the start/i);
    expect(runSkillScriptTool.definition.description).toMatch(/truncated capture/i);
    expect(runSkillScriptTool.definition.description).toContain("20,000");
    expect(runSkillScriptTool.definition.description).not.toContain("the full output is saved on disk");
    expect(String(readTool.definition.description)).not.toMatch(/Returns a receipt/i);
    expect(String(readTool.definition.description)).toMatch(/first result includes the requested lines/i);
    expect(String(readTool.definition.description)).toMatch(/not a receipt-only response/i);
  });

  it("tells explore and worker subagents that listings and reads may be receipts", () => {
    const explore = exploreSystemPrompt("/tmp/demo", 8);
    const worker = workerSystemPrompt("/tmp/demo", "out", 16);
    expect(explore).toMatch(/receipt/i);
    expect(explore).toMatch(/offset/i);
    expect(explore).toContain("web_search");
    expect(explore).toMatch(/workspace-relative path/i);
    expect(explore).not.toContain("run_skill_script");
    expect(worker).toMatch(/receipt/i);
    expect(worker).toMatch(/offset/i);
    expect(worker).toContain("web_search");
    expect(worker).toMatch(/workspace-relative path/i);
    expect(worker).not.toContain("run_skill_script");
    expect(worker).not.toContain("subagents/");
    expect(worker).toContain("source_ref");
    expect(worker).toContain("read the path in that ref");
    expect(worker).toContain("the Runtime retries first (no model call)");
    expect(worker).toContain("edit is not retried automatically");
    expect(explore).not.toContain("To see more text, call read on that path with offset and limit.");
    expect(explore).toMatch(/first read result already includes a preview/i);
    expect(explore).toMatch(/do not reread that same range because of a title or header/i);
    expect(explore).toMatch(/already read in full, do not read that range again/i);
    expect(worker).toMatch(/first read result already includes a preview/i);
    expect(worker).toMatch(/do not reread that same range because of a title or header/i);
  });

  it("tells the model that write failures are retried by the runtime and to read source_ref fragments", () => {
    const prompt = buildDefaultSystemPrompt("/tmp/demo");
    expect(prompt).toContain("write 失败时优先由 Runtime 自己重试（过程不调模型）。只对可重试的 I/O 类失败重试，加上第一次共最多 4 次。重试耗尽后，才把失败交给你。edit 不会自动重试。");
    expect(prompt).toContain("对带 source_ref 的工具调用，读引用里的 path，不要要求或重新输出全文。");
    expect(prompt).toContain("原始 arguments 超过 500 字才落入 tool-args/");
    expect(prompt).toContain("ask_user 不走这套");
    expect(prompt).toContain("再次 write 仍需完整 content");
    expect(prompt).not.toContain("对 write 决策时读 source_ref 指向的片段");
    expect(prompt).not.toContain("工具失败时优先由 Runtime 自己重试");
    expect(prompt).not.toContain("Wright");
    expect(prompt).not.toContain("读引用指向的片段");
  });
});
