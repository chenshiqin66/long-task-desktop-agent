import { describe, expect, it } from "vitest";
import { buildDefaultSystemPrompt } from "../src/runtime/agentRuntime.js";
import { exploreSystemPrompt, workerSystemPrompt } from "../src/tools/agentTool.js";
import { readTool } from "../src/tools/read.js";
import { webSearchTool } from "../src/tools/webSearch.js";
import { listTool } from "../src/tools/list.js";
import { globTool } from "../src/tools/glob.js";
import { askUserTool } from "../src/tools/askUserTool.js";

describe("tool receipt prompts", () => {
  it("tells the parent model that read, web_search, list, and glob return receipts", () => {
    const prompt = buildDefaultSystemPrompt("/tmp/demo");
    expect(prompt).toMatch(/receipt/i);
    expect(prompt).toContain("web_search");
    expect(prompt).toMatch(/offset/i);
    expect(prompt).toContain("300");
    expect(prompt).not.toContain("read, web_search, list, and glob return a receipt, not the full body");
    expect(prompt).toMatch(/first read result already includes a preview/i);
    expect(prompt).toMatch(/do not reread that same range/i);
    expect(prompt).toMatch(/just a path\/line header/i);
  });

  it("documents the receipt contract on the tool definitions", () => {
    const texts = [
      readTool.definition.description,
      webSearchTool.definition.description,
      listTool.definition.description,
      globTool.definition.description,
      askUserTool.definition.description,
    ].join("\n");
    expect(texts).toMatch(/receipt/i);
    expect(texts).toMatch(/offset/i);
    expect(texts).toContain("300");
    expect(String(readTool.definition.description)).not.toMatch(/Returns a receipt/i);
    expect(String(readTool.definition.description)).toMatch(/first result includes the requested lines/i);
    expect(String(readTool.definition.description)).toMatch(/not a receipt-only response/i);
  });

  it("tells explore and worker subagents that listings and reads may be receipts", () => {
    const explore = exploreSystemPrompt("/tmp/demo", 8);
    const worker = workerSystemPrompt("/tmp/demo", "out", 16);
    expect(explore).toMatch(/receipt/i);
    expect(explore).toMatch(/offset/i);
    expect(worker).toMatch(/receipt/i);
    expect(worker).toMatch(/offset/i);
    expect(explore).toMatch(/first read result already includes a preview/i);
    expect(explore).toMatch(/do not reread that same range because of a title or header/i);
    expect(explore).toMatch(/already read in full, do not read that range again/i);
    expect(worker).toMatch(/first read result already includes a preview/i);
    expect(worker).toMatch(/do not reread that same range because of a title or header/i);
  });
});
