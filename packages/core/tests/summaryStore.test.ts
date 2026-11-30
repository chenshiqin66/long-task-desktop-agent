import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSummaryStore, type SummaryRecord } from "../src/context/summaryStore.js";

const created = "2026-11-30T00:00:00.000Z";
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function tempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "summary-store-"));
  dirs.push(dir);
  return dir;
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

describe("createSummaryStore", () => {
  it("存储并读回最新摘要", async () => {
    const store = createSummaryStore(tempWorkspace(), "s1");
    await store.save(record("hello"));
    expect((await store.loadLatest("s1"))?.text).toBe("hello");
  });

  it("returns the latest saved record and null when none exist", async () => {
    const store = createSummaryStore(tempWorkspace(), "s1");
    expect(await store.loadLatest("s1")).toBeNull();
    await store.save(record("first", { createdAt: "2026-11-30T00:00:01.000Z" }));
    await store.save(record("second", { createdAt: "2026-11-30T00:00:02.000Z", tokens: 20 }));
    const latest = await store.loadLatest("s1");
    expect(latest?.text).toBe("second");
    expect(latest?.tokens).toBe(20);
    expect(latest?.sourceTurnIds).toEqual(["t0"]);
    expect(latest?.model).toBe("test-model");
    expect(latest?.promptVersion).toBe("1");
  });
});
