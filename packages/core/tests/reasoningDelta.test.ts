import { describe, it, expect } from "vitest";
import { reasoningTextFromDelta } from "../src/provider/reasoningDelta.js";

describe("reasoningTextFromDelta", () => {
  it("reads reasoning_content, reasoning, then thinking", () => {
    expect(reasoningTextFromDelta({ reasoning_content: "a" })).toBe("a");
    expect(reasoningTextFromDelta({ reasoning: "b" })).toBe("b");
    expect(reasoningTextFromDelta({ thinking: "c" })).toBe("c");
  });

  it("prefers reasoning_content when several fields are present", () => {
    expect(
      reasoningTextFromDelta({
        reasoning_content: "first",
        reasoning: "second",
        thinking: "third",
      }),
    ).toBe("first");
  });

  it("skips empty and null fields and uses the next one", () => {
    expect(reasoningTextFromDelta({ reasoning_content: "", thinking: "later" })).toBe("later");
    expect(reasoningTextFromDelta({ reasoning_content: null, reasoning: "kept" })).toBe("kept");
  });

  it("joins array and object fragments", () => {
    expect(reasoningTextFromDelta({ reasoning: ["hel", "lo"] })).toBe("hello");
    expect(reasoningTextFromDelta({ reasoning: [{ text: "foo" }, { content: "bar" }] })).toBe("foobar");
  });

  it("returns empty for missing or unknown shapes", () => {
    expect(reasoningTextFromDelta(undefined)).toBe("");
    expect(reasoningTextFromDelta(null)).toBe("");
    expect(reasoningTextFromDelta("nope")).toBe("");
    expect(reasoningTextFromDelta({ content: "not reasoning" })).toBe("");
  });
});
