import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CALIBRATION_MAX,
  CALIBRATION_MIN,
  EWMA_ALPHA,
  calibrationKey,
  createCalibrationStore,
} from "../src/context/tokenCalibration.js";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempFile(): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), "tokencal-"));
  dirs.push(dir);
  return { dir, file: join(dir, "token-calibration.json") };
}

describe("token calibration", () => {
  it("returns 1.0 when the file or entry is missing", async () => {
    const { file } = await tempFile();
    const store = createCalibrationStore({ filePath: file, waitMs: 0 });
    expect(store.factorFor("https://a", "m")).toBe(CALIBRATION_MIN);
  });

  it("uses the first sample directly and then EWMA", async () => {
    const { file } = await tempFile();
    const store = createCalibrationStore({ filePath: file, waitMs: 0 });
    await store.update("https://a", "m", 150, 100);
    expect(store.factorFor("https://a", "m")).toBeCloseTo(1.5);
    await store.update("https://a", "m", 200, 100);
    expect(store.factorFor("https://a", "m")).toBeCloseTo(1.5 * (1 - EWMA_ALPHA) + 2 * EWMA_ALPHA);

    const parsed = JSON.parse(await readFile(file, "utf8")) as {
      version: number;
      models: Record<string, { factor: number; samples: number }>;
    };
    expect(parsed.version).toBe(1);
    const entry = parsed.models[calibrationKey("https://a", "m")];
    expect(entry?.factor).toBeCloseTo(1.5 * (1 - EWMA_ALPHA) + 2 * EWMA_ALPHA);
    expect(entry?.samples).toBe(2);
  });

  it("clamps to the 1.0–3.0 range", async () => {
    const low = await tempFile();
    const lowStore = createCalibrationStore({ filePath: low.file, waitMs: 0 });
    await lowStore.update("https://a", "m", 50, 100);
    expect(lowStore.factorFor("https://a", "m")).toBe(CALIBRATION_MIN);

    const high = await tempFile();
    const highStore = createCalibrationStore({ filePath: high.file, waitMs: 0 });
    await highStore.update("https://a", "m", 500, 100);
    expect(highStore.factorFor("https://a", "m")).toBe(CALIBRATION_MAX);
  });

  it("persists across store instances", async () => {
    const { file } = await tempFile();
    const first = createCalibrationStore({ filePath: file, waitMs: 0 });
    await first.update("https://a", "m", 180, 100);
    const second = createCalibrationStore({ filePath: file, waitMs: 0 });
    expect(second.factorFor("https://a", "m")).toBeCloseTo(1.8);
  });

  it("ignores a corrupt file", async () => {
    const { file } = await tempFile();
    await writeFile(file, "{ not json", "utf8");
    const store = createCalibrationStore({ filePath: file, waitMs: 0 });
    expect(store.factorFor("https://a", "m")).toBe(CALIBRATION_MIN);
  });

  it("never blocks on a held lock", async () => {
    const { dir, file } = await tempFile();
    const store = createCalibrationStore({ filePath: file, waitMs: 0 });
    await writeFile(join(dir, ".lock"), "held", "utf8");
    await store.update("https://a", "m", 150, 100);
    // Memory is updated even when the file write is skipped.
    expect(store.factorFor("https://a", "m")).toBeCloseTo(1.5);
    await rm(join(dir, ".lock"), { force: true });
    const reloaded = createCalibrationStore({ filePath: file, waitMs: 0 });
    expect(reloaded.factorFor("https://a", "m")).toBe(CALIBRATION_MIN);
  });

  it("ignores invalid samples", async () => {
    const { file } = await tempFile();
    const store = createCalibrationStore({ filePath: file, waitMs: 0 });
    await store.update("https://a", "m", 0, 100);
    expect(store.factorFor("https://a", "m")).toBe(CALIBRATION_MIN);
  });
});
