import type { Message } from "../types.js";
import type { StoredModel } from "../config/types.js";
import type { AssembledMessage } from "./assemble.js";
import type { WireTool } from "./auditContext.js";

/** Minimum accepted context window. A model below this cannot run the engine. */
export const MIN_CONTEXT_WINDOW_TOKENS = 4_096;
/** Fallback output row must stay usable even on a tiny window. */
export const MIN_OUTPUT_TOKENS = 256;
export const OUTPUT_TOKEN_FALLBACK_RATIO = 0.05;
export const OUTPUT_TOKEN_FALLBACK_MAX = 32_000;
export const WINDOW_SAFETY_RATIO = 0.05;
export const WINDOW_SAFETY_MIN_TOKENS = 2_000;
export const MICRO_COMPACT_TRIGGER_RATIO = 0.7;
export const COMPACT_WARN_RATIO = 0.85;
export const COMPACT_TRIGGER_RATIO = 0.9;
export const POST_COMPACT_TARGET_RATIO = 0.3;
export const TURN_LIMIT_MULTIPLIER = 4;
export const TURN_WARN_RATIO = 0.75;
export const TOOL_RESULT_KEEP_RATIO = 0.5;
export const OFFLOAD_TRIGGER_RATIO = 0.7;
export const HISTORY_TOKEN_MARGIN = 100;
export const MINIMAL_OUTPUT_TOKENS = 4_000;
export const IMAGE_TOKEN_ESTIMATE = 2_000;
export const VIDEO_TOKEN_ESTIMATE = 50_000;

export const ASCII_CHARS_PER_TOKEN = 4;
export const CJK_CHARS_PER_TOKEN = 1;
export const OTHER_CHARS_PER_TOKEN = 2;
export const JSON_CHARS_PER_TOKEN = 3;
export const MESSAGE_OVERHEAD_TOKENS = 4;
export const ESTIMATE_SAFETY_FACTOR = 1.1;

export type BudgetMode = "normal" | "minimal";

export interface TokenLimits {
  contextWindowTokens: number;
  maxOutputTokens: number;
  activeOutputTokens: number;
  windowSafetyTokens: number;
  inputTokenLimit: number;
  microCompactTriggerTokens: number;
  compactWarnTokens: number;
  compactTriggerTokens: number;
  postCompactTargetTokens: number;
  normalHistoryLimit: number;
  postCompactHistoryLimit: number;
  toolResultKeepTokens: number;
  turnTokenLimit: number;
  offloadTriggerTokens: number;
  /** Same value as postCompactTargetTokens; kept for existing callers. */
  contextTargetTokens: number;
  /** Same value as postCompactHistoryLimit; kept for existing callers. */
  historyTokenLimit: number;
}

export type TokenResolutionCode = "window_missing" | "window_invalid" | "output_invalid";

export type TokenResolution =
  | { ok: true; limits: TokenLimits }
  | { ok: false; code: TokenResolutionCode; message: string };

export interface TokenBreakdown {
  systemTokens: number;
  toolSchemaTokens: number;
  mediaTokenEstimate: number;
  currentMessageTokens: number;
  historyTokens: number;
  rawRequestTokens: number;
  requestTokenEstimate: number;
  calibrationFactor: number;
  estimateSafetyFactor: number;
}

export interface EstimateRequestInput {
  /** messages[0] must be the system message; the last message is the current trigger. */
  messages: readonly AssembledMessage[];
  toolsWire: readonly WireTool[];
  media: { images: number; videos: number };
  calibrationFactor: number;
}

export interface TokenFixedParts {
  systemTokens: number;
  toolSchemaTokens: number;
  mediaTokenEstimate: number;
  currentMessageTokens: number;
}

const textCache = new Map<string, number>();
const TEXT_CACHE_MAX = 4_000;

/** Count tokens for plain text. Code points, not UTF-16 units. Conservative for CJK. */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  const cached = textCache.get(text);
  if (cached !== undefined) return cached;

  let ascii = 0;
  let cjk = 0;
  let other = 0;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp <= 0x7f) ascii += 1;
    else if (isCjk(cp)) cjk += 1;
    else other += 1;
  }
  const tokens = Math.ceil(
    ascii / ASCII_CHARS_PER_TOKEN + cjk / CJK_CHARS_PER_TOKEN + other / OTHER_CHARS_PER_TOKEN,
  );
  if (textCache.size >= TEXT_CACHE_MAX) textCache.clear();
  textCache.set(text, tokens);
  return tokens;
}

const jsonCache = new Map<string, number>();
const JSON_CACHE_MAX = 16;

export function estimateJsonTokens(json: string): number {
  if (!json) return 0;
  const cached = jsonCache.get(json);
  if (cached !== undefined) return cached;
  // JSON is mostly punctuation and short keys; 3 chars/token is conservative enough.
  const tokens = Math.ceil([...json].length / JSON_CHARS_PER_TOKEN);
  if (jsonCache.size >= JSON_CACHE_MAX) jsonCache.clear();
  jsonCache.set(json, tokens);
  return tokens;
}

/** Raw stored message: text + tool-call arguments + one message overhead. */
export function messageTokenCost(message: Message): number {
  let total = estimateTextTokens(message.content) + MESSAGE_OVERHEAD_TOKENS;
  for (const call of message.tool_calls ?? []) {
    total += estimateJsonTokens(call.function.arguments);
  }
  return total;
}

/** Outbound message: only text parts + tool-call arguments; data URLs are ignored. */
export function outboundMessageTokens(message: AssembledMessage): number {
  let total = MESSAGE_OVERHEAD_TOKENS;
  if (typeof message.content === "string") {
    total += estimateTextTokens(message.content);
  } else {
    for (const part of message.content) {
      if (part.type === "text") total += estimateTextTokens(part.text);
    }
  }
  for (const call of message.tool_calls ?? []) {
    total += estimateJsonTokens(call.function.arguments);
  }
  return total;
}

/** First-pass media estimate from the raw current-user attachments. */
export function mediaTokenEstimateOfMessage(message: Message): number {
  return (
    (message.images?.length ?? 0) * IMAGE_TOKEN_ESTIMATE +
    (message.videos?.length ?? 0) * VIDEO_TOKEN_ESTIMATE
  );
}

/** Second-pass media counts from the outbound request. Data URLs here become fixed estimates. */
export function outboundMediaCounts(
  messages: readonly AssembledMessage[],
): { images: number; videos: number } {
  let images = 0;
  let videos = 0;
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === "image_url") images += 1;
      else if (part.type === "video_url") videos += 1;
    }
  }
  return { images, videos };
}

export function estimateRequestTokens(input: EstimateRequestInput): TokenBreakdown {
  const messages = input.messages;
  const systemTokens = messages.length > 0 ? outboundMessageTokens(messages[0]!) : 0;
  const currentMessageTokens =
    messages.length > 1 ? outboundMessageTokens(messages[messages.length - 1]!) : 0;
  let historyTokens = 0;
  for (let i = 1; i < messages.length - 1; i++) {
    historyTokens += outboundMessageTokens(messages[i]!);
  }
  const toolSchemaTokens =
    input.toolsWire.length > 0 ? estimateJsonTokens(JSON.stringify(input.toolsWire)) : 0;
  const mediaTokenEstimate =
    input.media.images * IMAGE_TOKEN_ESTIMATE + input.media.videos * VIDEO_TOKEN_ESTIMATE;
  const rawRequestTokens =
    systemTokens + toolSchemaTokens + mediaTokenEstimate + currentMessageTokens + historyTokens;
  const requestTokenEstimate = Math.ceil(
    rawRequestTokens * input.calibrationFactor * ESTIMATE_SAFETY_FACTOR,
  );
  return {
    systemTokens,
    toolSchemaTokens,
    mediaTokenEstimate,
    currentMessageTokens,
    historyTokens,
    rawRequestTokens,
    requestTokenEstimate,
    calibrationFactor: input.calibrationFactor,
    estimateSafetyFactor: ESTIMATE_SAFETY_FACTOR,
  };
}

/**
 * Resolve the request budget from the model window and the fixed parts.
 * Missing numbers are not defaulted; the caller must send the user to the model page.
 */
export function resolveTokenLimits(input: {
  model: Pick<
    StoredModel,
    "contextWindowTokens" | "maxOutputTokens" | "contextTargetTokens" | "turnTokenLimit"
  >;
  fixed: TokenFixedParts;
  mode: BudgetMode;
}): TokenResolution {
  const window = input.model.contextWindowTokens;
  if (typeof window !== "number" || !Number.isFinite(window)) {
    return {
      ok: false,
      code: "window_missing",
      message: "请先配置这个模型的上下文窗口（contextWindowTokens）",
    };
  }
  if (window < MIN_CONTEXT_WINDOW_TOKENS) {
    return {
      ok: false,
      code: "window_invalid",
      message: `上下文窗口至少为 ${MIN_CONTEXT_WINDOW_TOKENS} tokens`,
    };
  }

  const fallbackOutput = Math.min(
    OUTPUT_TOKEN_FALLBACK_MAX,
    Math.max(MIN_OUTPUT_TOKENS, Math.floor(window * OUTPUT_TOKEN_FALLBACK_RATIO)),
  );
  const maxOutputTokens =
    typeof input.model.maxOutputTokens === "number" && Number.isFinite(input.model.maxOutputTokens)
      ? Math.floor(input.model.maxOutputTokens)
      : fallbackOutput;
  if (maxOutputTokens < MIN_OUTPUT_TOKENS || maxOutputTokens >= window) {
    return {
      ok: false,
      code: "output_invalid",
      message: `输出上限必须不少于 ${MIN_OUTPUT_TOKENS} 且小于上下文窗口`,
    };
  }

  const activeOutputTokens =
    input.mode === "minimal" ? Math.min(maxOutputTokens, MINIMAL_OUTPUT_TOKENS) : maxOutputTokens;
  const windowSafetyTokens = Math.max(
    WINDOW_SAFETY_MIN_TOKENS,
    Math.floor(window * WINDOW_SAFETY_RATIO),
  );
  const inputTokenLimit = Math.max(0, window - activeOutputTokens - windowSafetyTokens);
  if (inputTokenLimit <= 0) {
    return {
      ok: false,
      code: "window_invalid",
      message: "输出预留和安全余量之后没有可用的输入空间",
    };
  }

  const configuredTarget =
    typeof input.model.contextTargetTokens === "number" &&
    Number.isFinite(input.model.contextTargetTokens)
      ? Math.floor(input.model.contextTargetTokens)
      : Math.floor(window * POST_COMPACT_TARGET_RATIO);
  const postCompactTargetTokens = Math.min(configuredTarget, inputTokenLimit);
  if (postCompactTargetTokens <= 0) {
    return {
      ok: false,
      code: "window_invalid",
      message: "目标预算为 0；请调大窗口或减小固定部分",
    };
  }

  const microCompactTriggerTokens = Math.floor(inputTokenLimit * MICRO_COMPACT_TRIGGER_RATIO);
  const compactWarnTokens = Math.floor(inputTokenLimit * COMPACT_WARN_RATIO);
  const compactTriggerTokens = Math.floor(inputTokenLimit * COMPACT_TRIGGER_RATIO);
  const reserved =
    input.fixed.systemTokens +
    input.fixed.toolSchemaTokens +
    input.fixed.mediaTokenEstimate +
    input.fixed.currentMessageTokens +
    HISTORY_TOKEN_MARGIN;
  const normalHistoryLimit = Math.max(0, compactTriggerTokens - reserved);
  const postCompactHistoryLimit = Math.max(0, postCompactTargetTokens - reserved);
  const toolResultKeepTokens = Math.floor(postCompactHistoryLimit * TOOL_RESULT_KEEP_RATIO);
  const turnTokenLimit = Math.max(
    typeof input.model.turnTokenLimit === "number" && Number.isFinite(input.model.turnTokenLimit)
      ? Math.floor(input.model.turnTokenLimit)
      : TURN_LIMIT_MULTIPLIER * window,
    compactTriggerTokens,
  );

  return {
    ok: true,
    limits: {
      contextWindowTokens: window,
      maxOutputTokens,
      activeOutputTokens,
      windowSafetyTokens,
      inputTokenLimit,
      microCompactTriggerTokens,
      compactWarnTokens,
      compactTriggerTokens,
      postCompactTargetTokens,
      normalHistoryLimit,
      postCompactHistoryLimit,
      toolResultKeepTokens,
      turnTokenLimit,
      offloadTriggerTokens: Math.floor(inputTokenLimit * OFFLOAD_TRIGGER_RATIO),
      contextTargetTokens: postCompactTargetTokens,
      historyTokenLimit: postCompactHistoryLimit,
    },
  };
}

function isCjk(cp: number): boolean {
  return (
    (cp >= 0x3000 && cp <= 0x303f) ||
    (cp >= 0x3040 && cp <= 0x30ff) ||
    (cp >= 0x31f0 && cp <= 0x31ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b820 && cp <= 0x2ceaf)
  );
}
