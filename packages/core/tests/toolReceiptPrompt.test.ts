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
  });

  it("tells explore and worker subagents that listings and reads may be receipts", () => {
    const explore = exploreSystemPrompt("/tmp/demo", 8);
    const worker = workerSystemPrompt("/tmp/demo", "out", 16);
    expect(explore).toMatch(/receipt/i);
    expect(explore).toMatch(/offset/i);
    expect(worker).toMatch(/receipt/i);
    expect(worker).toMatch(/offset/i);
  });
});
