import type { RetentionSink } from "./assemble.js";
import { prepareContext, type SummaryFn, type SummaryResponse } from "./lifecycle.js";
import { createRetentionLedger } from "./retentionLedger.js";
import type { SummaryRecord, SummaryStore } from "./summaryStore.js";
import { resolveTokenLimits } from "./tokenBudget.js";
import { createReadGuard } from "../runtime/readGuard.js";
import type { Message, ToolCall } from "../types.js";

export interface LifecycleFixtureInput {
  turns: number;
  summary: () => Promise<SummaryResponse>;
}

export interface LifecycleFixtureMetrics {
  /** Turns whose prepareContext level was summary or fallback. */
  compactions: number;
  /**
   * Max postTokens among summary / fallback / digest turns.
   * Normal and microcompact turns may sit between the 30% target and the 90%
   * trigger; those sizes are not a post-compaction failure.
   */
  maxPostTokens: number;
  /** resolveTokenLimits(...).postCompactTargetTokens */
  postTarget: number;
  /** Full re-reads of a summarized path that the read guard still allowed. */
  fullReReads: number;
  /** Sum of prepareContext.summaryTokens across turns. */
  summaryTokens: number;
}

const SESSION = "eval";
const CREATED = "2026-11-30T00:00:00.000Z";
const READ_PATH = "notes.ts";
const USER_BODY = "x".repeat(800);
const TOOL_BODY = "x".repeat(1_200);

export async function runLifecycleFixture(input: LifecycleFixtureInput): Promise<LifecycleFixtureMetrics> {
  const summary: SummaryFn = async () => input.summary();
  const resolved = resolveTokenLimits({
    model: { contextWindowTokens: 8_000 },
    fixed: { systemTokens: 20, toolSchemaTokens: 0, mediaTokenEstimate: 0, currentMessageTokens: 0 },
    mode: "normal",
  });
  if (!resolved.ok) throw new Error(resolved.message);
  const limits = resolved.limits;
  const ledger = createRetentionLedger();
  const guard = createReadGuard({ ledger });
  const readKey = ledger.key({ path: READ_PATH });
  const retention = ledgerSink(ledger);
  const summaryStore = memorySummaryStore();

  let history: Message[] = [];
  let compactions = 0;
  let maxPostTokens = 0;
  let fullReReads = 0;
  let summaryTokens = 0;
  let compactedTurns = 0;

  for (let i = 1; i <= input.turns; i += 1) {
    const turnId = `t${i}`;
    guard.resetTurn();
    const currentUser = message(`u${i}`, turnId, "user", `task ${i} ${USER_BODY}`);
    const prepared = await prepareContext({
      history,
      currentUser,
      fixedTokens: 20,
      limits,
      currentTurnId: turnId,
      compactAttempts: 0,
      summary,
      summaryStore,
      retention,
    });

    if (prepared.level === "summary" || prepared.level === "fallback") compactions += 1;
    if (prepared.level === "summary" || prepared.level === "fallback" || prepared.level === "digest") {
      compactedTurns += 1;
      if (prepared.postTokens > maxPostTokens) maxPostTokens = prepared.postTokens;
    }
    summaryTokens += prepared.summaryTokens;

    const first = guard.beforeRead({ key: readKey, fullRead: true, step: i });
    if (first.allow) {
      guard.afterResult({
        key: readKey,
        callId: `c${i}`,
        fullRead: true,
        estimatedTokens: 300,
        keepTokens: limits.toolResultKeepTokens,
        isError: false,
        step: i,
        chars: TOOL_BODY.length,
      });
    }

    if (ledger.state(readKey) === "summarized") {
      const again = guard.beforeRead({ key: readKey, fullRead: true, step: i });
      if (again.allow) fullReReads += 1;
    }

    const call = toolCall(`c${i}`, "read", { path: READ_PATH });
    history = [
      ...prepared.history,
      currentUser,
      message(`a${i}`, turnId, "assistant", "", { tool_calls: [call] }),
      message(`r${i}`, turnId, "tool", TOOL_BODY, {
        name: "read",
        tool_call_id: call.id,
        tool_call_arguments: call.function.arguments,
      }),
    ];
  }

  if (compactedTurns === 0) maxPostTokens = 0;

  return {
    compactions,
    maxPostTokens,
    postTarget: limits.postCompactTargetTokens,
    fullReReads,
    summaryTokens,
  };
}

function message(
  id: string,
  turnId: string,
  role: Message["role"],
  content: string,
  extra: Partial<Message> = {},
): Message {
  return {
    id,
    session_id: SESSION,
    turn_id: turnId,
    role,
    content,
    created_at: CREATED,
    ...extra,
  };
}

function toolCall(id: string, name: string, args: Record<string, unknown>): ToolCall {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function ledgerSink(ledger: ReturnType<typeof createRetentionLedger>): RetentionSink {
  return {
    onElided(toolName, target, callId, turnId, reason) {
      ledger.onElided(toolName, target, callId, turnId, reason);
    },
    onDropped(_toolName, target) {
      if (target) ledger.onDropped(ledger.key(target));
    },
    onForcedSummary(toolName, target, callId, turnId) {
      ledger.onElided(toolName, target, callId, turnId, "compacted");
    },
    onOffloaded(_toolName, target) {
      if (target) ledger.onOffloaded(ledger.key(target));
    },
  };
}

function memorySummaryStore(): SummaryStore {
  const records: SummaryRecord[] = [];
  return {
    async loadLatest(sessionId) {
      for (let i = records.length - 1; i >= 0; i -= 1) {
        if (records[i]?.sessionId === sessionId) return records[i]!;
      }
      return null;
    },
    async save(record) {
      records.push(record);
    },
  };
}
