import { describe, expect, it } from "vitest";
import { runLifecycleFixture } from "../src/context/lifecycleEval.js";

describe("lifecycle long-task fixture", () => {
  it("30 轮长任务：压缩次数有界，post 不超 30%", async () => {
    const metrics = await runLifecycleFixture({ turns: 30, summary: async () => ({ text: "S" }) });
    expect(metrics.compactions).toBeGreaterThan(0);
    expect(metrics.compactions).toBeLessThanOrEqual(6);
    expect(metrics.maxPostTokens).toBeLessThanOrEqual(metrics.postTarget);
    expect(metrics.fullReReads).toBe(0);
  });
});
