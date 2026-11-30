import type { Message } from "../types.js";
import type { RetentionSink } from "./assemble.js";
import { readTargetFromArguments } from "./readTarget.js";
import { compressMessages } from "./compress.js";
import { microcompactToolResults } from "./microcompact.js";
import { injectSummary, isSummaryContent } from "./summaryInjection.js";
import {
  SUMMARY_MAX_TOKENS,
  SUMMARY_PROMPT_VERSION,
  buildSummaryPrompt,
  stripAnalysis,
} from "./summaryPrompt.js";
import type { SummaryRecord, SummaryStore } from "./summaryStore.js";
import { estimateTextTokens, messageTokenCost, type TokenLimits } from "./tokenBudget.js";
import { buildTurnDigest, groupTurns, selectCompactionBoundary } from "./turnCompaction.js";

const KEEP_USER_TURNS = 2;
const KEEP_MESSAGES = 10;

export interface SummaryRequest {
  prompt: string;
  maxTokens: number;
  signal?: AbortSignal;
}

export interface SummaryResponse {
  text: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export type SummaryFn = (req: SummaryRequest) => Promise<SummaryResponse>;

export interface PrepareContextInput {
  history: Message[];
  currentUser: Message;
  fixedTokens: number;
  limits: TokenLimits;
  currentTurnId: string;
  summary?: SummaryFn;
  summaryStore: SummaryStore;
  retention?: RetentionSink;
  signal?: AbortSignal;
  /** Successful LLM summaries already done in this turn. */
  compactAttempts?: number;
}

export interface PrepareContextResult {
  history: Message[];
  level: "normal" | "microcompact" | "digest" | "summary" | "fallback";
  preTokens: number;
  postTokens: number;
  summaryTokens: number;
  traceReason?: "compact_thrash";
}

export async function prepareContext(input: PrepareContextInput): Promise<PrepareContextResult> {
  const { currentUser, fixedTokens, limits, currentTurnId, summary, summaryStore, retention, signal } = input;
  const preTokens = tokenTotal(input.history, currentUser, fixedTokens);

  if (preTokens <= limits.microCompactTriggerTokens) {
    return { history: input.history, level: "normal", preTokens, postTokens: preTokens, summaryTokens: 0 };
  }

  const micro = microcompactToolResults({ messages: input.history, currentTurnId, retention });
  const microHistory = micro.changed ? micro.messages : input.history;
  const afterMicro = tokenTotal(microHistory, currentUser, fixedTokens);
  if (afterMicro <= limits.compactTriggerTokens) {
    return {
      history: microHistory,
      level: micro.changed ? "microcompact" : "normal",
      preTokens,
      postTokens: afterMicro,
      summaryTokens: 0,
    };
  }

  const groups = groupTurns(microHistory);
  const protectedIds = new Set(
    microHistory.filter((message) => isSummaryContent(message.content)).map((message) => message.id),
  );
  const { old, recent } = selectCompactionBoundary(groups, {
    currentTurnId,
    keepUserTurns: KEEP_USER_TURNS,
    keepMessages: KEEP_MESSAGES,
    protectedIds,
  });
  const recentMessages = recent.flatMap((group) => group.messages);
  const oldMessages = old.flatMap((group) => group.messages);
  if ((input.compactAttempts ?? 0) >= 2) {
    markSummarizedReads(oldMessages, microHistory, retention);
    const trimmed = trimToLimit(recentMessages, currentUser, fixedTokens, limits.compactTriggerTokens, retention);
    return finish("fallback", trimmed, currentUser, fixedTokens, preTokens, "compact_thrash");
  }
  const digestText = buildTurnDigest(old);
  const sessionId = currentUser.session_id || microHistory[0]?.session_id || "s";
  const previous = await summaryStore.loadLatest(sessionId);
  const digestRecord = makeRecord({
    sessionId,
    text: digestText,
    oldTurnIds: old.map((group) => group.turnId),
  });
  const digestHistory = injectSummary(recentMessages, digestRecord);
  const digestPost = tokenTotal(digestHistory, currentUser, fixedTokens);
  markSummarizedReads(oldMessages, microHistory, retention);

  if (old.length > 0 && digestPost <= limits.postCompactTargetTokens) {
    await summaryStore.save(digestRecord);
    return finish("digest", digestHistory, currentUser, fixedTokens, preTokens);
  }

  const summaryFloor = tokenTotal(
    injectSummary(
      recentMessages,
      makeRecord({ sessionId, text: "s", oldTurnIds: old.map((group) => group.turnId) }),
    ),
    currentUser,
    fixedTokens,
  );
  if (summary && summaryFloor <= limits.postCompactTargetTokens) {
    try {
      const prompt = buildSummaryPrompt(oldMessages, previous?.text);
      const response = await summary({ prompt, maxTokens: SUMMARY_MAX_TOKENS, signal });
      const text = stripAnalysis(response.text ?? "").trim();
      if (text) {
        const record = makeRecord({
          sessionId,
          text,
          oldTurnIds: old.map((group) => group.turnId),
          tokens: response.usage?.completionTokens,
        });
        const summarized = injectSummary(recentMessages, record);
        const post = tokenTotal(summarized, currentUser, fixedTokens);
        if (post <= limits.postCompactTargetTokens) {
          await summaryStore.save(record);
          return finish("summary", summarized, currentUser, fixedTokens, preTokens);
        }
      }
    } catch {
      // Fall back to digest or deterministic deletion.
    }
  }

  if (digestPost <= limits.compactTriggerTokens) {
    await summaryStore.save(digestRecord);
    return finish("fallback", digestHistory, currentUser, fixedTokens, preTokens);
  }

  const trimmed = trimToLimit(recentMessages, currentUser, fixedTokens, limits.compactTriggerTokens, retention);
  return finish("fallback", trimmed, currentUser, fixedTokens, preTokens);
}

function finish(
  level: PrepareContextResult["level"],
  history: Message[],
  currentUser: Message,
  fixedTokens: number,
  preTokens: number,
  traceReason?: PrepareContextResult["traceReason"],
): PrepareContextResult {
  const summaryMessage = history.find((message) => isSummaryContent(message.content));
  return {
    history,
    level,
    preTokens,
    postTokens: tokenTotal(history, currentUser, fixedTokens),
    summaryTokens: summaryMessage ? messageTokenCost(summaryMessage) : 0,
    ...(traceReason ? { traceReason } : {}),
  };
}

function tokenTotal(history: readonly Message[], currentUser: Message, fixedTokens: number): number {
  let total = fixedTokens + messageTokenCost(currentUser);
  for (const message of history) total += messageTokenCost(message);
  return total;
}

function trimToLimit(
  messages: Message[],
  currentUser: Message,
  fixedTokens: number,
  limit: number,
  retention?: RetentionSink,
): Message[] {
  const budget = Math.max(0, limit - fixedTokens - messageTokenCost(currentUser));
  const protectIds = new Set(
    messages
      .filter((message) => message.turn_id === currentUser.turn_id || isSummaryContent(message.content))
      .map((message) => message.id),
  );
  return compressMessages(messages, { tokenLimit: budget, protectIds, retention });
}

function makeRecord(opts: {
  sessionId: string;
  text: string;
  oldTurnIds: string[];
  tokens?: number;
}): SummaryRecord {
  return {
    sessionId: opts.sessionId,
    text: opts.text,
    sourceTurnIds: opts.oldTurnIds,
    tokens: opts.tokens ?? estimateTextTokens(opts.text),
    model: "",
    promptVersion: SUMMARY_PROMPT_VERSION,
    createdAt: new Date().toISOString(),
  };
}

function markSummarizedReads(
  messages: readonly Message[],
  history: readonly Message[],
  retention?: RetentionSink,
): void {
  if (!retention) return;
  const targets = new Map<string, { path: string; skill?: string }>();
  for (const message of history) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      const target = readTargetFromArguments(call.function.arguments);
      if (target) targets.set(call.id, target);
    }
  }
  for (const message of messages) {
    if (message.role !== "tool" || message.name !== "read") continue;
    const target =
      readTargetFromArguments(message.tool_call_arguments) ??
      (message.tool_call_id ? targets.get(message.tool_call_id) ?? null : null);
    retention.onForcedSummary("read", target, message.tool_call_id ?? "", message.turn_id, "summary");
  }
}
