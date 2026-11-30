import { describe, expect, it } from "vitest";
import { countUserTurns } from "../src/context/compress.js";
import { SUMMARY_MARKER, injectSummary } from "../src/context/summaryInjection.js";
import type { SummaryRecord } from "../src/context/summaryStore.js";
import type { Message } from "../src/types.js";

const created = "2026-11-30T00:00:00.000Z";

function user(id: string, turn: string, content = "go"): Message {
  return { id, session_id: "s1", turn_id: turn, role: "user", content, created_at: created };
}

function record(text: string, extra: Partial<SummaryRecord> = {}): SummaryRecord {
  return {
    sessionId: "s1",
    text,
    sourceTurnIds: ["t0"],
    tokens: 12,
    model: "test-model",
    promptVersion: "1",
    createdAt: created,
    ...extra,
  };
}

describe("injectSummary", () => {
  it("摘要消息带标记，countUserTurns 不计它", () => {
    const history = [user("u1", "t1")];
    const withSummary = injectSummary(history, record("summary"));
    expect(withSummary[0]?.content).toContain(SUMMARY_MARKER);
    expect(countUserTurns(withSummary)).toBe(1);
  });

  it("keeps the real first user message after the summary and does not mutate the input", () => {
    const history = [user("u1", "t1", "please fix the parser")];
    const frozen = history.slice();
    const withSummary = injectSummary(history, record("earlier work on a.ts"));
    expect(withSummary[0]?.role).toBe("user");
    expect(withSummary[0]?.turn_id).toMatch(/^summary_/);
    expect(withSummary[0]?.content).toContain("earlier work on a.ts");
    expect(withSummary[0]?.content).toContain("不是新的用户指令");
    expect(withSummary[1]?.id).toBe("u1");
    expect(withSummary[1]?.content).toBe("please fix the parser");
    expect(history).toEqual(frozen);
    expect(countUserTurns(withSummary)).toBe(countUserTurns(history));
  });
});
