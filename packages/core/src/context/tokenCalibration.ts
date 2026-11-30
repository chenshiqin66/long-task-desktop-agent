import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentHome } from "../config/agentHome.js";
import { LockTimeoutError, replaceFile, withDirLock } from "../store/fileLock.js";

export const CALIBRATION_MIN = 1.0;
export const CALIBRATION_MAX = 3.0;
export const EWMA_ALPHA = 0.3;

export interface CalibrationEntry {
  factor: number;
  samples: number;
  updatedAt: string;
}

interface CalibrationFile {
  version: 1;
  models: Record<string, CalibrationEntry>;
}

export interface CalibrationStoreOptions {
  /** Full path to token-calibration.json. Defaults to agent home. */
  filePath?: string;
  /** Lock wait. Defaults to 0 so an update never blocks a send. */
  waitMs?: number;
}

export interface CalibrationStore {
  /** Sync cache read. Missing or corrupt entries return 1.0. */
  factorFor(baseUrl: string, model: string): number;
  /** Best-effort async write. Callers use `void store.update(...)`. */
  update(
    baseUrl: string,
    model: string,
    actualPromptTokens: number,
    rawRequestTokens: number,
  ): Promise<void>;
}

export function calibrationKey(baseUrl: string, model: string): string {
  return `${baseUrl}|${model}`;
}

export function createCalibrationStore(opts: CalibrationStoreOptions = {}): CalibrationStore {
  const filePath = opts.filePath ?? join(getAgentHome(), "token-calibration.json");
  const waitMs = opts.waitMs ?? 0;
  const entries = new Map<string, CalibrationEntry>();
  loadInto(entries, filePath);

  return {
    factorFor(baseUrl, model) {
      return entries.get(calibrationKey(baseUrl, model))?.factor ?? CALIBRATION_MIN;
    },

    async update(baseUrl, model, actualPromptTokens, rawRequestTokens) {
      if (
        !Number.isFinite(actualPromptTokens) ||
        !Number.isFinite(rawRequestTokens) ||
        actualPromptTokens <= 0 ||
        rawRequestTokens <= 0
      ) {
        return;
      }
      const key = calibrationKey(baseUrl, model);
      const ratio = actualPromptTokens / rawRequestTokens;
      const previous = entries.get(key);
      const factor = clampFactor(
        previous ? previous.factor * (1 - EWMA_ALPHA) + ratio * EWMA_ALPHA : ratio,
      );
      entries.set(key, {
        factor,
        samples: (previous?.samples ?? 0) + 1,
        updatedAt: new Date().toISOString(),
      });

      try {
        await withDirLock(
          dirname(filePath),
          "token-calibration",
          async () => {
            const onDisk = new Map<string, CalibrationEntry>();
            loadInto(onDisk, filePath);
            const latest = onDisk.get(key);
            const samples = Math.max(latest?.samples ?? 0, previous?.samples ?? 0) + 1;
            onDisk.set(key, {
              factor,
              samples,
              updatedAt: new Date().toISOString(),
            });
            await replaceFile(filePath, JSON.stringify(toFile(onDisk), null, 2), { mode: 0o600 });
          },
          { waitMs },
        );
      } catch (err) {
        if (err instanceof LockTimeoutError) return;
        // Calibration is best-effort; a bad file must not fail the send.
        return;
      }
    },
  };
}

function loadInto(entries: Map<string, CalibrationEntry>, filePath: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object") return;
  const models = (parsed as { models?: unknown }).models;
  if (!models || typeof models !== "object") return;
  for (const [key, value] of Object.entries(models as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const row = value as Record<string, unknown>;
    const factor = typeof row.factor === "number" ? row.factor : NaN;
    if (!Number.isFinite(factor)) continue;
    entries.set(key, {
      factor: clampFactor(factor),
      samples: typeof row.samples === "number" ? Math.max(0, Math.floor(row.samples)) : 0,
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
    });
  }
}

function toFile(entries: Map<string, CalibrationEntry>): CalibrationFile {
  const models: Record<string, CalibrationEntry> = {};
  for (const [key, entry] of entries) models[key] = entry;
  return { version: 1, models };
}

function clampFactor(value: number): number {
  return Math.min(CALIBRATION_MAX, Math.max(CALIBRATION_MIN, value));
}
