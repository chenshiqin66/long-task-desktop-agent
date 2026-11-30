import {
  createRetentionLedger,
  type PathReadStats,
  type RetentionLedger,
  type RetentionState,
} from "../context/retentionLedger.js";

export const MAX_FULL_READS_PER_PATH_PER_TURN = 2;
export const MAX_RANGE_READS_PER_PATH_PER_TURN = 4;
export const MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN = 50_000;

export type ReadGuardReason =
  | "summarized"
  | "offloaded"
  | "full_read_limit"
  | "range_read_limit";

export interface ReadGuardInput {
  key: string;
  fullRead: boolean;
  step: number;
}

export interface ReadGuardDecision {
  allow: boolean;
  code?: "read_guard";
  reason?: ReadGuardReason;
  note?: string;
  trace: "allow" | "refuse";
  state: RetentionState;
  stats: PathReadStats;
}

export interface ReadGuardAfterResult {
  key: string;
  callId: string;
  fullRead: boolean;
  estimatedTokens: number;
  keepTokens: number;
  isError: boolean;
  step: number;
  chars: number;
}

export interface ReadGuard {
  ledger: RetentionLedger;
  beforeRead(input: ReadGuardInput): ReadGuardDecision;
  afterResult(input: ReadGuardAfterResult): { note?: string };
  /** A successful write clears this path. No key means a subagent switch and no ledger change. */
  onProgress(key?: string): void;
  resetTurn(): void;
}

const GONE_NOTE =
  "这个路径的正文已不在上下文里。再读一次也不会留住。\n请派 explore/worker，或只读小区间并把结论写进笔记。";
const RANGE_NOTE =
  "这个路径的区间读取次数/token 数已到本轮上限。\n请派 explore/worker，或把已读内容写成笔记后再继续。";

export function createReadGuard(opts: { ledger?: RetentionLedger } = {}): ReadGuard {
  const ledger = opts.ledger ?? createRetentionLedger();

  return {
    ledger,
    beforeRead(input) {
      const state = ledger.state(input.key);
      const stats = ledger.stats(input.key);
      // A summarized or offloaded file can still be read by range; only the
      // whole-file re-read would pretend the full body is back in context.
      if (input.fullRead && (state === "summarized" || state === "offloaded")) {
        return {
          allow: false,
          code: "read_guard",
          reason: state,
          note: GONE_NOTE,
          trace: "refuse",
          state,
          stats,
        };
      }
      if (input.fullRead && stats.fullReads >= MAX_FULL_READS_PER_PATH_PER_TURN) {
        return {
          allow: false,
          code: "read_guard",
          reason: "full_read_limit",
          note: GONE_NOTE,
          trace: "refuse",
          state,
          stats,
        };
      }
      if (
        !input.fullRead &&
        (stats.rangeReads >= MAX_RANGE_READS_PER_PATH_PER_TURN ||
          stats.rangeTokens >= MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN)
      ) {
        return {
          allow: false,
          code: "read_guard",
          reason: "range_read_limit",
          note: RANGE_NOTE,
          trace: "refuse",
          state,
          stats,
        };
      }
      return { allow: true, trace: "allow", state, stats };
    },
    afterResult(input) {
      if (input.isError) return {};
      if (input.fullRead) {
        const retained = input.estimatedTokens <= input.keepTokens;
        ledger.onFullRead(input.key, input.callId, input.step, retained);
        return retained
          ? {}
          : { note: "这次全文只在本次响应里可见；后续请派 explore。" };
      }
      ledger.onRangeRead(input.key, input.callId, input.estimatedTokens, input.step, input.chars);
      return {};
    },
    onProgress(key) {
      if (key) ledger.onModified(key);
    },
    resetTurn() {
      ledger.resetTurn();
    },
  };
}
