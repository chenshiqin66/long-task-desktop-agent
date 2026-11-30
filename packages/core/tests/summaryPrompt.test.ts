import { describe, expect, it } from "vitest";
import {
  SUMMARY_MAX_TOKENS,
  SUMMARY_PROMPT_VERSION,
  buildSummaryPrompt,
  stripAnalysis,
} from "../src/context/summaryPrompt.js";
import type { Message } from "../src/types.js";

const created = "2026-11-30T00:00:00.000Z";

function user(id: string, turn: string, content = "go"): Message {
  return { id, session_id: "s", turn_id: turn, role: "user", content, created_at: created };
}

const SECTIONS = [
  "Primary Request and Intent",
  "Key Technical Concepts",
  "Files and Code Sections",
  "Errors and Fixes",
  "Problem Solving",
  "All User Messages",
  "Pending Tasks",
  "Current Work",
  "Optional Next Step",
] as const;

describe("buildSummaryPrompt", () => {
  it("包含 9 段并要求所有 user 消息逐条保留", () => {
    const prompt = buildSummaryPrompt([user("u1", "t1"), user("u2", "t2")]);
    for (const heading of SECTIONS) {
      expect(prompt).toContain(heading);
    }
    expect(prompt).toContain("u1");
    expect(prompt).toContain("u2");
    expect(prompt).toContain("Do NOT call any tools");
    expect(prompt).toContain("TEXT ONLY");
    expect(prompt).toContain("<analysis>");
    expect(prompt).toContain("<summary>");
  });

  it("lists every user message verbatim and keeps a previous summary as background", () => {
    const prompt = buildSummaryPrompt(
      [user("u1", "t1", "please fix the parser"), user("u2", "t2", "also run the tests")],
      "earlier background summary",
    );
    expect(prompt).toContain("please fix the parser");
    expect(prompt).toContain("also run the tests");
    expect(prompt).toContain("earlier background summary");
    const verbatim = prompt.slice(prompt.lastIndexOf("All User Messages"));
    expect(verbatim).toContain("please fix the parser");
    expect(verbatim).not.toContain("earlier background summary");
  });

  it("includes a focus instruction when one is provided", () => {
    const prompt = buildSummaryPrompt([user("u1", "t1")], undefined, "keep the path policy details");
    expect(prompt).toContain("keep the path policy details");
    expect(SUMMARY_PROMPT_VERSION).toBe("1");
    expect(SUMMARY_MAX_TOKENS).toBe(4_000);
  });
});

describe("stripAnalysis", () => {
  it("剥离 analysis，只保留 summary", () => {
    expect(stripAnalysis("<analysis>x</analysis><summary>ok</summary>")).toBe("ok");
  });

  it("returns the original text when no summary tag is present", () => {
    const raw = "<analysis>x</analysis>just prose";
    expect(stripAnalysis(raw)).toBe(raw);
  });
});
