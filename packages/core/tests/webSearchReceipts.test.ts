import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ToolHost, createBuiltinTools } from "../src/tools/host.js";
import { readTool } from "../src/tools/read.js";
import { createPathPolicy } from "../src/pathPolicy.js";
import { RECEIPT_NOTE_MAX } from "../src/tools/toolReceipt.js";
import type { ToolContext } from "../src/tools/types.js";

async function baseCtx(over: Partial<ToolContext> = {}): Promise<ToolContext> {
  const ws = await mkdtemp(join(tmpdir(), "web-receipt-"));
  return {
    workspacePath: ws,
    pathPolicy: createPathPolicy({ workspacePath: ws }),
    bashTimeoutMs: 5_000,
    maxToolOutputChars: 20_000,
    maxReadChars: 50,
    maxSearchResults: 10,
    searchApiKey: "sk-test",
    sessionId: "sess-search",
    toolCallId: "call_search",
    ...over,
  };
}

function results(count: number, title = (i: number) => `Title ${i + 1}`) {
  return Array.from({ length: count }, (_, i) => ({
    title: title(i),
    url: `https://example.com/${i + 1}`,
    summary: `UNIQUE_SUMMARY_BODY_${i + 1} with a long excerpt that must not enter the model receipt.`,
    snippet: "short",
  }));
}

describe("web_search receipts", () => {
  it("returns only 3 titles and URLs, and writes the full results to a relative path read can open", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ results: results(6) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const host = new ToolHost(createBuiltinTools());
    const ctx = await baseCtx({ fetchImpl });
    const r = await host.execute("web_search", JSON.stringify({ query: "LangGraph MVP" }), ctx);
    expect(r.is_error).toBe(false);
    expect(r.content).toContain("Title 1");
    expect(r.content).toContain("https://example.com/1");
    expect(r.content).toContain("Title 3");
    expect(r.content).toContain("https://example.com/3");
    expect(r.content).not.toContain("Title 4");
    expect(r.content).not.toContain("UNIQUE_SUMMARY_BODY_1");
    expect(r.content).not.toContain("UNIQUE_SUMMARY_BODY_4");

    const pathMatch = r.content.match(/Full results saved at: (\S+)/);
    expect(pathMatch?.[1]).toBeTruthy();
    const rel = pathMatch![1]!.trim();
    expect(rel).toBe(".agent/sessions/sess-search/tool-results/web_search-call_search.txt");
    expect(rel.includes("\\")).toBe(false);
    const body = await readFile(join(ctx.workspacePath, rel), "utf8");
    expect(body).toContain("Title 6");
    expect(body).toContain("UNIQUE_SUMMARY_BODY_1");
    expect(body).toContain("UNIQUE_SUMMARY_BODY_6");
    expect(body).toContain("https://example.com/6");

    const rec = await readTool.execute({ path: rel, offset: 1, limit: 20 }, ctx);
    expect(rec.is_error).toBe(false);
    expect(rec.content).toMatch(/1\t/);
    expect(rec.content).toContain("Title 1");
  });

  it("caps an oversized title preview and points at the saved file", async () => {
    const longTitle = "T".repeat(400);
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ results: results(3, (i) => `${longTitle}-${i + 1}`) }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const host = new ToolHost(createBuiltinTools());
    const ctx = await baseCtx({ fetchImpl, toolCallId: "call_long" });
    const r = await host.execute("web_search", JSON.stringify({ query: "q" }), ctx);
    expect(r.is_error).toBe(false);
    const pathMatch = r.content.match(/Full results saved at: (\S+)/);
    const rel = pathMatch![1]!.trim();
    const noteEnd = r.content.indexOf(rel) + rel.length;
    // The receipt note (before or around the path) and the title preview are each capped.
    expect(r.content).toMatch(/Full content/i);
    const preview = r.content.slice(noteEnd);
    expect(preview.length).toBeLessThanOrEqual(RECEIPT_NOTE_MAX + 80);
    const body = await readFile(join(ctx.workspacePath, rel), "utf8");
    expect(body).toContain(`${longTitle}-1`);
    expect(body).toContain(`${longTitle}-3`);
  });

  it("does not write a dump file when search returns no hits", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ results: [] }), { status: 200 });
    const host = new ToolHost(createBuiltinTools());
    const ctx = await baseCtx({ fetchImpl });
    const r = await host.execute("web_search", JSON.stringify({ query: "nothing" }), ctx);
    expect(r.is_error).toBe(false);
    expect(r.content).toMatch(/No search results/i);
    expect(r.content).not.toMatch(/Full results saved at:/);
  });
});
