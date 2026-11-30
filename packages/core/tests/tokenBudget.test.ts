import { describe, expect, it } from "vitest";
import type { AssembledMessage } from "../src/context/assemble.js";
import type { Message } from "../src/types.js";
import {
  ESTIMATE_SAFETY_FACTOR,
  estimateJsonTokens,
  estimateRequestTokens,
  estimateTextTokens,
  messageTokenCost,
  outboundMessageTokens,
  resolveTokenLimits,
} from "../src/context/tokenBudget.js";

function msg(role: Message["role"], content: string, turn = "t1"): Message {
  return {
    id: `${role}-${content.slice(0, 4)}`,
    session_id: "s1",
    turn_id: turn,
    role,
    content,
    created_at: "2026-11-30T00:00:00.000Z",
  };
}

function out(role: AssembledMessage["role"], content: AssembledMessage["content"]): AssembledMessage {
  return { role, content };
}

describe("estimateTextTokens", () => {
  it("counts ASCII, CJK and other code points", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("abcdefgh")).toBe(2);
    expect(estimateTextTokens("汉字")).toBe(2);
    expect(estimateTextTokens("a汉")).toBe(2);
    expect(estimateTextTokens("😀")).toBe(1);
  });

  it("counts JSON at three characters per token", () => {
    expect(estimateJsonTokens("{}")).toBe(1);
    expect(estimateJsonTokens("abcdef")).toBe(2);
  });
});

describe("message costs", () => {
  it("adds tool arguments and message overhead", () => {
    const message: Message = {
      ...msg("assistant", "abcd"),
      tool_calls: [{ id: "c1", type: "function", function: { name: "x", arguments: "{}" } }],
    };
    expect(messageTokenCost(message)).toBe(6);
  });

  it("ignores image data URLs in outbound messages", () => {
    const message = out("user", [
      { type: "text", text: "abcd" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ]);
    expect(outboundMessageTokens(message)).toBe(5);
  });
});

describe("estimateRequestTokens", () => {
  it("sums system, history, current, tools and media", () => {
    const breakdown = estimateRequestTokens({
      messages: [out("system", "abcd"), out("user", "abcd"), out("user", "abcd")],
      toolsWire: [],
      media: { images: 1, videos: 0 },
      calibrationFactor: 1,
    });
    expect(breakdown.systemTokens).toBe(5);
    expect(breakdown.historyTokens).toBe(5);
    expect(breakdown.currentMessageTokens).toBe(5);
    expect(breakdown.mediaTokenEstimate).toBe(2000);
    expect(breakdown.rawRequestTokens).toBe(2015);
    expect(breakdown.requestTokenEstimate).toBe(Math.ceil(2015 * ESTIMATE_SAFETY_FACTOR));
  });
});

describe("resolveTokenLimits", () => {
  it("derives the 1M defaults", () => {
    const result = resolveTokenLimits({
      model: { contextWindowTokens: 1_000_000 },
      fixed: { systemTokens: 0, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
      mode: "normal",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.limits.maxOutputTokens).toBe(32_000);
    expect(result.limits.inputTokenLimit).toBe(918_000);
    expect(result.limits.postCompactTargetTokens).toBe(300_000);
    expect(result.limits.compactTriggerTokens).toBe(826_200);
    expect(result.limits.normalHistoryLimit).toBe(826_100);
    expect(result.limits.postCompactHistoryLimit).toBe(299_900);
    expect(result.limits.toolResultKeepTokens).toBe(149_950);
    expect(result.limits.turnTokenLimit).toBe(4_000_000);
    expect(result.limits.offloadTriggerTokens).toBe(642_600);
  });

  it("derives the 128k defaults", () => {
    const result = resolveTokenLimits({
      model: { contextWindowTokens: 128_000 },
      fixed: { systemTokens: 0, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
      mode: "normal",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.limits.maxOutputTokens).toBe(6_400);
    expect(result.limits.inputTokenLimit).toBe(115_200);
    expect(result.limits.postCompactTargetTokens).toBe(38_400);
    expect(result.limits.compactTriggerTokens).toBe(103_680);
    expect(result.limits.normalHistoryLimit).toBe(103_580);
    expect(result.limits.postCompactHistoryLimit).toBe(38_300);
    expect(result.limits.toolResultKeepTokens).toBe(19_150);
    expect(result.limits.turnTokenLimit).toBe(512_000);
  });

  it("keeps the minimum window usable", () => {
    const result = resolveTokenLimits({
      model: { contextWindowTokens: 4_096 },
      fixed: { systemTokens: 0, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
      mode: "normal",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.limits.maxOutputTokens).toBe(256);
    expect(result.limits.inputTokenLimit).toBe(1_840);
    expect(result.limits.postCompactTargetTokens).toBe(1_228);
    expect(result.limits.compactTriggerTokens).toBe(1_656);
    expect(result.limits.normalHistoryLimit).toBe(1_556);
    expect(result.limits.postCompactHistoryLimit).toBe(1_128);
    expect(result.limits.toolResultKeepTokens).toBe(564);
  });

  it("uses MINIMAL_OUTPUT_TOKENS in minimal mode", () => {
    const result = resolveTokenLimits({
      model: { contextWindowTokens: 1_000_000 },
      fixed: { systemTokens: 0, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
      mode: "minimal",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.limits.activeOutputTokens).toBe(4_000);
    expect(result.limits.inputTokenLimit).toBe(946_000);
  });

  it("subtracts fixed parts from the history limit", () => {
    const result = resolveTokenLimits({
      model: { contextWindowTokens: 128_000 },
      fixed: {
        systemTokens: 1_000,
        toolSchemaTokens: 2_000,
        mediaTokenEstimate: 3_000,
        currentMessageTokens: 4_000,
      },
      mode: "normal",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.limits.normalHistoryLimit).toBe(93_580);
    expect(result.limits.postCompactHistoryLimit).toBe(28_300);
  });

  it("rejects a missing or too-small window", () => {
    expect(
      resolveTokenLimits({
        model: {},
        fixed: { systemTokens: 0, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
        mode: "normal",
      }),
    ).toMatchObject({ ok: false, code: "window_missing" });
    expect(
      resolveTokenLimits({
        model: { contextWindowTokens: 1_000 },
        fixed: { systemTokens: 0, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
        mode: "normal",
      }),
    ).toMatchObject({ ok: false, code: "window_invalid" });
  });

  it("按 70/85/90/30 计算生命周期阈值", () => {
    const r = resolveTokenLimits({
      model: { contextWindowTokens: 128_000, maxOutputTokens: 8_000 },
      fixed: { systemTokens: 1_000, toolSchemaTokens: 2_000, mediaTokenEstimate: 0, currentMessageTokens: 1_000 },
      mode: "normal",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.limits.inputTokenLimit).toBe(113_600);
    expect(r.limits.microCompactTriggerTokens).toBe(79_520);
    expect(r.limits.compactWarnTokens).toBe(96_560);
    expect(r.limits.compactTriggerTokens).toBe(102_240);
    expect(r.limits.postCompactTargetTokens).toBe(38_400);
    expect(r.limits.normalHistoryLimit).toBe(98_140);
    expect(r.limits.turnTokenLimit).toBe(512_000);
  });

  it("rejects an impossible output cap", () => {
    expect(
      resolveTokenLimits({
        model: { contextWindowTokens: 128_000, maxOutputTokens: 100 },
        fixed: { systemTokens: 0, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
        mode: "normal",
      }),
    ).toMatchObject({ ok: false, code: "output_invalid" });
  });
});
