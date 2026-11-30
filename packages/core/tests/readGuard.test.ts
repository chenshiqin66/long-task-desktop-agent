import { describe, expect, it } from "vitest";
import { readTargetKey } from "../src/context/readTarget.js";
import { createRetentionLedger } from "../src/context/retentionLedger.js";
import {
  createReadGuard,
  MAX_FULL_READS_PER_PATH_PER_TURN,
  MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN,
  MAX_RANGE_READS_PER_PATH_PER_TURN,
} from "../src/runtime/readGuard.js";
import {
  createReadThrashDetector,
  READ_THRASH_STOP_AT,
  READ_THRASH_WARN_AT,
} from "../src/runtime/readThrash.js";

const target = { path: "src/a.ts" };

describe("retention ledger", () => {
  it("marks the first full read full or summarized by whether it was retained", () => {
    const ledger = createRetentionLedger();
    const key = ledger.key(target);
    expect(ledger.state(key)).toBe("never");
    ledger.onFullRead(key, "c1", 1, true);
    expect(ledger.state(key)).toBe("full");
    expect(ledger.stats(key)).toMatchObject({ fullReads: 1, firstReadStep: 1 });

    const other = createRetentionLedger();
    const otherKey = other.key({ path: "big.ts" });
    other.onFullRead(otherKey, "c2", 2, false);
    expect(other.state(otherKey)).toBe("summarized");
  });

  it("records range reads as partial", () => {
    const ledger = createRetentionLedger();
    const key = ledger.key(target);
    ledger.onRangeRead(key, "c1", 1_000, 3);
    expect(ledger.state(key)).toBe("partial");
    expect(ledger.stats(key)).toMatchObject({ rangeReads: 1, rangeTokens: 1_000 });
  });

  it("updates states for elision, drop, offload and write", () => {
    const ledger = createRetentionLedger();
    const key = ledger.key(target);
    ledger.onFullRead(key, "c1", 1, true);
    ledger.onElided(key);
    expect(ledger.state(key)).toBe("summarized");
    ledger.onOffloaded(key);
    expect(ledger.state(key)).toBe("offloaded");
    ledger.onDropped(key);
    expect(ledger.state(key)).toBe("never");
    expect(ledger.stats(key)).toMatchObject({ fullReads: 0, rangeReads: 0 });

    ledger.onFullRead(key, "c2", 2, true);
    ledger.onModified(key);
    expect(ledger.state(key)).toBe("modified");
    expect(ledger.stats(key)).toMatchObject({ fullReads: 0, firstReadStep: null });
  });

  it("clears everything at the turn boundary", () => {
    const ledger = createRetentionLedger();
    const key = ledger.key(target);
    ledger.onFullRead(key, "c1", 1, true);
    ledger.resetTurn();
    expect(ledger.state(key)).toBe("never");
    expect(ledger.stats(key).fullReads).toBe(0);
  });

  it("normalizes workspace paths and separates skill paths", () => {
    expect(readTargetKey({ path: ".\\src\\a.ts" })).toBe("workspace:src/a.ts");
    expect(readTargetKey({ path: "a.ts", skill: "demo" })).toBe("skill:demo:a.ts");
  });
});

describe("read guard", () => {
  it("allows the first full read and refuses after it was summarized", () => {
    const guard = createReadGuard();
    const key = guard.ledger.key(target);
    expect(guard.beforeRead({ key, fullRead: true, step: 1 }).allow).toBe(true);
    expect(
      guard.afterResult({
        key,
        callId: "c1",
        fullRead: true,
        estimatedTokens: 100,
        keepTokens: 50,
        isError: false,
        step: 1,
        chars: 400,
      }).note,
    ).toContain("派 explore");
    const refused = guard.beforeRead({ key, fullRead: true, step: 2 });
    expect(refused).toMatchObject({ allow: false, reason: "summarized", trace: "refuse" });
    // Range reads are still allowed.
    expect(guard.beforeRead({ key, fullRead: false, step: 3 }).allow).toBe(true);
  });

  it("refuses an offloaded path", () => {
    const guard = createReadGuard();
    const key = guard.ledger.key(target);
    guard.ledger.onOffloaded(key);
    expect(guard.beforeRead({ key, fullRead: true, step: 1 })).toMatchObject({
      allow: false,
      reason: "offloaded",
    });
  });

  it("counts executed full reads and refuses past the per-turn cap", () => {
    const guard = createReadGuard();
    const key = guard.ledger.key(target);
    for (let i = 1; i <= MAX_FULL_READS_PER_PATH_PER_TURN; i++) {
      expect(guard.beforeRead({ key, fullRead: true, step: i }).allow).toBe(true);
      guard.afterResult({
        key,
        callId: `c${i}`,
        fullRead: true,
        estimatedTokens: 10,
        keepTokens: 100,
        isError: false,
        step: i,
        chars: 40,
      });
    }
    expect(guard.beforeRead({ key, fullRead: true, step: 3 })).toMatchObject({
      allow: false,
      reason: "full_read_limit",
    });
  });

  it("limits range reads by count and tokens", () => {
    const byCount = createReadGuard();
    const key = byCount.ledger.key(target);
    for (let i = 1; i <= MAX_RANGE_READS_PER_PATH_PER_TURN; i++) {
      byCount.ledger.onRangeRead(key, `c${i}`, 1, i);
    }
    expect(byCount.beforeRead({ key, fullRead: false, step: 9 })).toMatchObject({
      allow: false,
      reason: "range_read_limit",
    });

    const byTokens = createReadGuard();
    const tokensKey = byTokens.ledger.key({ path: "b.ts" });
    byTokens.ledger.onRangeRead(tokensKey, "c1", MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN, 1);
    expect(byTokens.beforeRead({ key: tokensKey, fullRead: false, step: 2 })).toMatchObject({
      allow: false,
      reason: "range_read_limit",
    });
  });

  it("区间读取超过 50k token 才拒绝，不再看 40k 字符", () => {
    const guard = createReadGuard();
    const key = "a.ts";
    guard.afterResult({ key, callId: "c1", fullRead: false, estimatedTokens: 20_000, keepTokens: 0, isError: false, step: 1, chars: 80_000 });
    guard.afterResult({ key, callId: "c2", fullRead: false, estimatedTokens: 20_000, keepTokens: 0, isError: false, step: 2, chars: 80_000 });
    expect(guard.beforeRead({ key, fullRead: false, step: 3 }).allow).toBe(true);
    guard.afterResult({ key, callId: "c3", fullRead: false, estimatedTokens: 15_000, keepTokens: 0, isError: false, step: 3, chars: 60_000 });
    expect(guard.beforeRead({ key, fullRead: false, step: 4 }).allow).toBe(false);
  });

  it("does not count failed reads", () => {
    const guard = createReadGuard();
    const key = guard.ledger.key(target);
    guard.afterResult({
      key,
      callId: "c1",
      fullRead: true,
      estimatedTokens: 10,
      keepTokens: 100,
      isError: true,
      step: 1,
      chars: 40,
    });
    expect(guard.ledger.stats(key).fullReads).toBe(0);
    expect(guard.ledger.state(key)).toBe("never");
  });

  it("allows a full read again after a successful write", () => {
    const guard = createReadGuard();
    const key = guard.ledger.key(target);
    guard.afterResult({
      key,
      callId: "c1",
      fullRead: true,
      estimatedTokens: 10,
      keepTokens: 100,
      isError: false,
      step: 1,
      chars: 40,
    });
    guard.onProgress(key);
    expect(guard.beforeRead({ key, fullRead: true, step: 2 }).allow).toBe(true);
    expect(guard.ledger.stats(key).fullReads).toBe(0);
  });

  it("microcompact 清理 read 结果后，整读被拒、区间读允许", () => {
    const ledger = createRetentionLedger();
    const guard = createReadGuard({ ledger });
    ledger.onElided("read", { path: "a.ts" }, "c1", "t1", "compacted");
    const key = ledger.key({ path: "a.ts" });
    expect(guard.beforeRead({ key, fullRead: true, step: 1 }).allow).toBe(false);
    expect(guard.beforeRead({ key, fullRead: false, step: 2 }).allow).toBe(true);
  });
});

describe("read thrash", () => {
  it("warns once at the threshold and stops at the cap", () => {
    const thrash = createReadThrashDetector();
    const key = "workspace:a.ts";
    for (let i = 1; i < READ_THRASH_WARN_AT; i++) {
      expect(thrash.beforeRead({ key, path: "a.ts", step: i }).warn).toBeUndefined();
    }
    const warned = thrash.beforeRead({ key, path: "a.ts", step: READ_THRASH_WARN_AT });
    expect(warned.warn).toContain("重复读同一路径");
    expect(warned.warnReads).toBe(READ_THRASH_WARN_AT);
    expect(thrash.beforeRead({ key, path: "a.ts", step: READ_THRASH_WARN_AT + 1 }).warn).toBeUndefined();
    const stopped = thrash.beforeRead({ key, path: "a.ts", step: READ_THRASH_STOP_AT });
    expect(stopped.stop?.code).toBe("read_thrash");
    expect(stopped.stop?.reads).toBe(READ_THRASH_STOP_AT);
  });

  it("counts attempts that were refused or suppressed", () => {
    const thrash = createReadThrashDetector();
    const key = "workspace:a.ts";
    for (let i = 1; i < READ_THRASH_STOP_AT; i++) {
      thrash.beforeRead({ key, path: "a.ts", step: i });
    }
    expect(thrash.beforeRead({ key, path: "a.ts", step: READ_THRASH_STOP_AT }).stop).toBeTruthy();
  });

  it("clears one path after a write, and every path after a subagent", () => {
    const thrash = createReadThrashDetector();
    for (let i = 1; i <= 2; i++) {
      thrash.beforeRead({ key: "workspace:a.ts", path: "a.ts", step: i });
      thrash.beforeRead({ key: "workspace:b.ts", path: "b.ts", step: i });
    }
    thrash.onProgress("workspace:a.ts");
    expect(thrash.beforeRead({ key: "workspace:a.ts", path: "a.ts", step: 3 }).warn).toBeUndefined();
    thrash.onProgress();
    expect(thrash.beforeRead({ key: "workspace:b.ts", path: "b.ts", step: 3 }).warn).toBeUndefined();
  });

  it("does not merge different paths", () => {
    const thrash = createReadThrashDetector();
    for (let i = 1; i < READ_THRASH_STOP_AT; i++) {
      thrash.beforeRead({ key: "workspace:a.ts", path: "a.ts", step: i });
      expect(thrash.beforeRead({ key: "workspace:b.ts", path: "b.ts", step: i }).stop).toBeUndefined();
    }
  });

  it("clears on resetTurn", () => {
    const thrash = createReadThrashDetector();
    for (let i = 1; i < READ_THRASH_STOP_AT; i++) {
      thrash.beforeRead({ key: "workspace:a.ts", path: "a.ts", step: i });
    }
    thrash.resetTurn();
    expect(thrash.beforeRead({ key: "workspace:a.ts", path: "a.ts", step: 1 }).warn).toBeUndefined();
  });
});
