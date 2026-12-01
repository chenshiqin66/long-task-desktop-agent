import type { ElisionReason } from "./assemble.js";
import { readTargetKey, type ReadTarget } from "./readTarget.js";

export type RetentionState =
  | "never"
  | "full"
  | "partial"
  | "summarized"
  | "offloaded"
  | "modified";

export interface PathReadStats {
  fullReads: number;
  rangeReads: number;
  rangeChars: number;
  rangeTokens: number;
  firstReadStep: number | null;
}

/**
 * What the runtime knows about each path: whether its bytes are in context,
 * and how often it has been read this turn. resetTurn keeps summarized and
 * offloaded states so a later turn cannot re-load a full body, and clears the rest.
 */
export interface RetentionLedger {
  key(target: ReadTarget): string;
  state(key: string): RetentionState;
  stats(key: string): PathReadStats;

  /** retained=false means the first full result is already too large to keep. */
  onFullRead(key: string, callId: string, step: number, retained: boolean): void;
  onRangeRead(key: string, callId: string, tokens: number, step: number, chars?: number): void;
  onElided(key: string): void;
  onElided(
    toolName: string,
    target: ReadTarget | null,
    callId: string,
    turnId: string,
    reason: ElisionReason,
  ): void;
  onDropped(key: string): void;
  onOffloaded(key: string): void;
  onModified(key: string): void;
  resetTurn(): void;
}

export function createRetentionLedger(): RetentionLedger {
  const states = new Map<string, RetentionState>();
  const stats = new Map<string, PathReadStats>();

  const empty = (): PathReadStats => ({
    fullReads: 0,
    rangeReads: 0,
    rangeChars: 0,
    rangeTokens: 0,
    firstReadStep: null,
  });
  const statOf = (key: string): PathReadStats => {
    let row = stats.get(key);
    if (!row) {
      row = empty();
      stats.set(key, row);
    }
    return row;
  };

  return {
    key: readTargetKey,
    state(key) {
      return states.get(key) ?? "never";
    },
    stats(key) {
      return { ...statOf(key) };
    },
    onFullRead(key, _callId, step, retained) {
      states.set(key, retained ? "full" : "summarized");
      const row = statOf(key);
      row.fullReads += 1;
      if (row.firstReadStep === null) row.firstReadStep = step;
    },
    onRangeRead(key, _callId, tokens, step, chars = 0) {
      const current = states.get(key) ?? "never";
      if (current === "never" || current === "partial") states.set(key, "partial");
      const row = statOf(key);
      row.rangeReads += 1;
      row.rangeTokens += tokens;
      row.rangeChars += chars;
      if (row.firstReadStep === null) row.firstReadStep = step;
    },
    onElided(keyOrToolName: string, target?: ReadTarget | null, _callId?: string, _turnId?: string, _reason?: ElisionReason) {
      const key = elidedKey(keyOrToolName, target);
      if (!key) return;
      states.set(key, "summarized");
    },
    onDropped(key) {
      states.set(key, "never");
      stats.set(key, empty());
    },
    onOffloaded(key) {
      states.set(key, "offloaded");
    },
    onModified(key) {
      states.set(key, "modified");
      stats.set(key, empty());
    },
    resetTurn() {
      for (const [key, state] of [...states.entries()]) {
        if (state === "summarized" || state === "offloaded") {
          stats.set(key, empty());
          continue;
        }
        states.delete(key);
        stats.delete(key);
      }
    },
  };
}

function elidedKey(keyOrToolName: string, target?: ReadTarget | null): string | undefined {
  if (target && typeof target.path === "string" && target.path.trim()) {
    if (keyOrToolName !== "read") return undefined;
    return readTargetKey(target);
  }
  return keyOrToolName;
}
