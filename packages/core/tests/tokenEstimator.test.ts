import { describe, expect, it } from "vitest";
import type { AssembledMessage } from "../src/context/assemble.js";
import {
  ESTIMATE_SAFETY_FACTOR,
  IMAGE_TOKEN_ESTIMATE,
  VIDEO_TOKEN_ESTIMATE,
  estimateJsonTokens,
  estimateRequestTokens,
  estimateTextTokens,
  messageTokenCost,
  outboundMessageTokens,
} from "../src/context/tokenBudget.js";
import type { Message } from "../src/types.js";

function message(content: string, extra: Partial<Message> = {}): Message {
  return {
    id: "m",
    session_id: "s",
    turn_id: "t",
    role: "user",
    content,
    created_at: "2026-11-30T00:00:00.000Z",
    ...extra,
  };
}

function outbound(content: AssembledMessage["content"]): AssembledMessage {
  return { role: "user", content };
}

describe("token estimator", () => {
  it("counts ASCII, CJK and other code points", () => {
    expect(estimateTextTokens("")).toBe(0);
    expect(estimateTextTokens("abcd")).toBe(1);
    expect(estimateTextTokens("abcdefgh")).toBe(2);
    expect(estimateTextTokens("汉字")).toBe(2);
    expect(estimateTextTokens("a汉")).toBe(2);
    expect(estimateTextTokens("😀")).toBe(1);
    expect(estimateTextTokens("é")).toBe(1);
  });

  it("counts JSON at three characters per token", () => {
    expect(estimateJsonTokens("")).toBe(0);
    expect(estimateJsonTokens("{}")).toBe(1);
    expect(estimateJsonTokens("abcdef")).toBe(2);
  });

  it("adds message overhead and tool call arguments", () => {
    const withCall = message("abcd", {
      role: "assistant",
      tool_calls: [
        { id: "c1", type: "function", function: { name: "x", arguments: "{}" } },
      ],
    });
    expect(messageTokenCost(withCall)).toBe(6);
    expect(messageTokenCost(message("abcd"))).toBe(5);
  });

  it("ignores image and video data URLs in outbound text cost", () => {
    expect(
      outboundMessageTokens(
        outbound([
          { type: "text", text: "abcd" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          { type: "video_url", video_url: { url: "data:video/mp4;base64,BBBB" } },
        ]),
      ),
    ).toBe(5);
  });

  it("counts media by fixed estimates and applies the safety factor", () => {
    const breakdown = estimateRequestTokens({
      messages: [outbound("system"), outbound("user"), outbound("now")],
      toolsWire: [],
      media: { images: 2, videos: 1 },
      calibrationFactor: 1,
    });
    expect(breakdown.mediaTokenEstimate).toBe(2 * IMAGE_TOKEN_ESTIMATE + VIDEO_TOKEN_ESTIMATE);
    expect(breakdown.requestTokenEstimate).toBe(
      Math.ceil(breakdown.rawRequestTokens * ESTIMATE_SAFETY_FACTOR),
    );
  });
});
