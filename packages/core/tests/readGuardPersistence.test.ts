import { describe, expect, it } from "vitest";
import { createRetentionLedger } from "../src/context/retentionLedger.js";
import { createReadGuard } from "../src/runtime/readGuard.js";

const target = { path: "src/kept.ts" };

describe("read guard state across turns", () => {
  it("keeps summarized and offloaded states after resetTurn, and resets per-turn counters", () => {
    const ledger = createRetentionLedger();
    const key = ledger.key(target);
    ledger.onFullRead(key, "c1", 1, false);
    expect(ledger.state(key)).toBe("summarized");
    expect(ledger.stats(key).fullReads).toBe(1);
    ledger.resetTurn();
    expect(ledger.state(key)).toBe("summarized");
    expect(ledger.stats(key).fullReads).toBe(0);

    const guard = createReadGuard({ ledger });
    expect(guard.beforeRead({ key, fullRead: true, step: 1 })).toMatchObject({
      allow: false,
      reason: "summarized",
    });
    expect(guard.beforeRead({ key, fullRead: false, step: 2 }).allow).toBe(true);
  });

  it("keeps offloaded state across resetTurn", () => {
    const ledger = createRetentionLedger();
    const key = ledger.key(target);
    ledger.onOffloaded(key);
    ledger.resetTurn();
    expect(ledger.state(key)).toBe("offloaded");
    const guard = createReadGuard({ ledger });
    expect(guard.beforeRead({ key, fullRead: true, step: 1 }).allow).toBe(false);
  });

  it("still clears retained full and partial states at the turn boundary", () => {
    const ledger = createRetentionLedger();
    const fullKey = ledger.key({ path: "full.ts" });
    const partialKey = ledger.key({ path: "partial.ts" });
    ledger.onFullRead(fullKey, "c1", 1, true);
    ledger.onRangeRead(partialKey, "c2", 100, 1);
    ledger.resetTurn();
    expect(ledger.state(fullKey)).toBe("never");
    expect(ledger.state(partialKey)).toBe("never");
    expect(ledger.stats(fullKey).fullReads).toBe(0);
  });
});
