import { join } from "node:path";
import type { Message } from "../types.js";
import { isSummaryContent } from "./summaryInjection.js";
import type { StoredModel } from "../config/types.js";
import type { ToolDefinition } from "../tools/types.js";
import type { AssembledMessage, RetentionSink } from "./assemble.js";
import { buildOmittedResult, OMITTED_RESULT_MAX } from "./elideSummary.js";
import { toolsFingerprint, type WireTool } from "./auditContext.js";
import {
  estimateJsonTokens,
  estimateRequestTokens,
  estimateTextTokens,
  outboundMediaCounts,
  resolveTokenLimits,
  type TokenBreakdown,
  type TokenLimits,
} from "./tokenBudget.js";
import { readTargetFromArguments } from "./readTarget.js";
import {
  lastUserIndex,
  latestBatchCallIds,
  offloadMessages,
  overflowDir,
  pickOffloadIndices,
  preparedText,
  relativePath,
} from "./offload.js";
import { MINIMAL_TOOL_NAMES, minimalSystemPrompt, minimalUserContent } from "./minimalPrompt.js";
import type { SentImage } from "./images.js";

export type DegradeLevel = "normal" | "offload" | "content" | "minimal" | "no-tools" | "blocked";

export interface DegradeInput {
  sessionId: string;
  turnId: string;
  requestId: string;
  workspacePath: string;
  /** Stored messages (history + current). Used for manifests and turn ids. */
  rawMessages: readonly Message[];
  /** Parallel to prepared.messages: index into rawMessages, or -1. Defaults to i - 1. */
  sourceIndices?: readonly number[];
  /** prepareOutbound output. */
  prepared: {
    messages: AssembledMessage[];
    sentImages: SentImage[][];
    media: { images: number; videos: number };
  };
  tools: ToolDefinition[];
  toolsWire: WireTool[];
  model: Pick<
    StoredModel,
    "contextWindowTokens" | "maxOutputTokens" | "contextTargetTokens" | "turnTokenLimit"
  >;
  limits: TokenLimits;
  calibrationFactor: number;
  retention?: RetentionSink;
}

export type DegradeResult =
  | {
      kind: "send";
      messages: AssembledMessage[];
      tools: ToolDefinition[];
      system: string;
      level: DegradeLevel;
      breakdown: TokenBreakdown;
      sentImages: SentImage[][];
      media: { images: number; videos: number };
      limits: TokenLimits;
    }
  | {
      kind: "blocked";
      breakdown: TokenBreakdown;
      level: "blocked";
      reason: string;
      limits: TokenLimits;
    };

/**
 * Apply the four recovery layers. Each layer re-estimates. The request is sent
 * as soon as it fits inputTokenLimit; contextTargetTokens is a soft goal and is
 * not required to be reached.
 */
export async function runFourLayerDegradation(input: DegradeInput): Promise<DegradeResult> {
  let messages = [...input.prepared.messages];
  let sentImages = input.prepared.sentImages.map((row) => [...row]);
  let tools = [...input.tools];
  let toolsWire = input.toolsWire;
  let limits = input.limits;
  let breakdown = estimate(messages, toolsWire, input.calibrationFactor);
  /** Current index → rawMessages index. An offload pass compacts the outbound copy. */
  let source = messages.map((_, i) => input.sourceIndices?.[i] ?? i - 1);
  const rawAt = (preparedIndex: number): Message | undefined => {
    const rawIndex = source[preparedIndex];
    return rawIndex == null || rawIndex < 0 ? undefined : input.rawMessages[rawIndex];
  };

  const send = (level: DegradeLevel): DegradeResult => ({
    kind: "send",
    messages,
    tools,
    system: messages[0] ? preparedText(messages[0]) : "",
    level,
    breakdown,
    sentImages,
    media: outboundMediaCounts(messages),
    limits,
  });

  if (breakdown.requestTokenEstimate <= limits.offloadTriggerTokens) return send("normal");

  // Layer 1: move older history out of the request and point at the manifest.
  const manifestPath = relativePath(
    input.workspacePath,
    join(
      overflowDir(input.workspacePath, input.sessionId, input.turnId, input.requestId),
      "manifest.md",
    ),
  );
  const offloadSet = pickOffloadIndices(messages);
  if (offloadSet.size > 0) {
    const original = messages;
    const sourceBefore = source;
    const result = await offloadMessages({
      workspacePath: input.workspacePath,
      sessionId: input.sessionId,
      turnId: input.turnId,
      requestId: input.requestId,
      rawMessages: input.rawMessages,
      prepared: { messages, sentImages },
      offloadIndices: offloadSet,
      rawIndex: (i) => sourceBefore[i] ?? -1,
      heading: "Overflow: history moved out",
      note: `较早的会话内容已外置到 ${manifestPath}。需要时用 read 读取清单或其中文件；不要假设这里仍能看到全文。`,
    });
    reportOffloaded(input, original, result.offloadedIndices, sourceBefore);
    messages = result.messages;
    sentImages = result.sentImages;
    source = result.keptIndices.map((i) => sourceBefore[i] ?? -1);
    breakdown = estimate(messages, toolsWire, input.calibrationFactor);
    if (breakdown.requestTokenEstimate <= limits.inputTokenLimit) return send("offload");
  }

  // Layer 2a-1: current-turn kept results outside the latest batch become summaries.
  const turnStart = lastUserIndex(messages);
  const batch = latestBatchCallIds(messages);
  let changed = false;
  for (let i = turnStart + 1; i < messages.length; i++) {
    const message = messages[i];
    if (!message || message.role !== "tool" || !message.tool_call_id) continue;
    if (batch.has(message.tool_call_id)) continue;
    if (preparedText(message).length <= OMITTED_RESULT_MAX) continue;
    messages[i] = { ...message, content: forcedSummary(message, rawAt(i), "summary") };
    reportForced(input, message, rawAt(i), "summary");
    changed = true;
  }
  if (changed) {
    breakdown = estimate(messages, toolsWire, input.calibrationFactor);
    if (breakdown.requestTokenEstimate <= limits.inputTokenLimit) return send("content");
  }

  // Layer 2a-2: latest batch results, largest first, become summaries.
  const batchIndices = indicesForBatch(messages, batch).sort(
    (a, b) => preparedText(messages[b]!).length - preparedText(messages[a]!).length,
  );
  for (const i of batchIndices) {
    const message = messages[i]!;
    if (preparedText(message).length <= OMITTED_RESULT_MAX) continue;
    messages[i] = { ...message, content: forcedSummary(message, rawAt(i), "summary") };
    reportForced(input, message, rawAt(i), "summary");
    breakdown = estimate(messages, toolsWire, input.calibrationFactor);
    if (breakdown.requestTokenEstimate <= limits.inputTokenLimit) return send("content");
  }

  // Layer 2a-3: latest batch results become one-line stubs.
  for (const i of batchIndices) {
    const message = messages[i]!;
    const stub = forcedSummary(message, rawAt(i), "stub");
    if (preparedText(message).length <= stub.length) continue;
    messages[i] = { ...message, content: stub };
    reportForced(input, message, rawAt(i), "stub");
    breakdown = estimate(messages, toolsWire, input.calibrationFactor);
    if (breakdown.requestTokenEstimate <= limits.inputTokenLimit) return send("content");
  }

  // Layer 2b: minimal request. All history and the current message go to files.
  const allHistory = new Set<number>();
  for (let i = 1; i < messages.length; i++) allHistory.add(i);
  const minimalOffload = await offloadMessages({
    workspacePath: input.workspacePath,
    sessionId: input.sessionId,
    turnId: input.turnId,
    requestId: input.requestId,
    rawMessages: input.rawMessages,
    prepared: { messages, sentImages },
    offloadIndices: allHistory,
    rawIndex: (i) => source[i] ?? -1,
    heading: "Minimal request overflow",
    note: "",
  });
  reportOffloaded(input, messages, minimalOffload.offloadedIndices, source);
  const minimalManifest = minimalOffload.manifestPath || manifestPath;

  tools = input.tools.filter((tool) =>
    (MINIMAL_TOOL_NAMES as readonly string[]).includes(tool.name),
  );
  const removedTools = input.tools
    .filter((tool) => !tools.some((kept) => kept.name === tool.name))
    .map((tool) => tool.name);
  toolsWire = toolsFingerprint(tools).tools;
  const userContent = minimalUserContentFor(input, minimalManifest);
  const minimalSystem = minimalSystemPrompt({ manifestPath: minimalManifest, removedTools });
  messages = [
    { role: "system", content: minimalSystem },
    { role: "user", content: userContent },
  ];
  sentImages = [[], []];
  limits = minimalLimits(input, messages, toolsWire);
  breakdown = estimate(messages, toolsWire, input.calibrationFactor);
  if (breakdown.requestTokenEstimate <= limits.inputTokenLimit) return send("minimal");

  // Layer 2c: no tools at all.
  const noToolsSystem = minimalSystemPrompt({
    manifestPath: minimalManifest,
    removedTools: input.tools.map((tool) => tool.name),
    noTools: true,
  });
  tools = [];
  toolsWire = [];
  messages = [
    { role: "system", content: noToolsSystem },
    { role: "user", content: userContent },
  ];
  sentImages = [[], []];
  limits = minimalLimits(input, messages, toolsWire);
  breakdown = estimate(messages, toolsWire, input.calibrationFactor);
  if (breakdown.requestTokenEstimate <= limits.inputTokenLimit) return send("no-tools");

  return {
    kind: "blocked",
    breakdown,
    level: "blocked",
    reason: "minimal and no-tools requests still exceed the input limit",
    limits,
  };
}

function estimate(
  messages: readonly AssembledMessage[],
  toolsWire: readonly WireTool[],
  calibrationFactor: number,
): TokenBreakdown {
  return estimateRequestTokens({
    messages,
    toolsWire,
    media: outboundMediaCounts(messages),
    calibrationFactor,
  });
}

function indicesForBatch(
  messages: readonly AssembledMessage[],
  batch: ReadonlySet<string>,
): number[] {
  const out: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === "tool" && message.tool_call_id && batch.has(message.tool_call_id)) {
      out.push(index);
    }
  });
  return out;
}

function forcedSummary(
  message: AssembledMessage,
  raw: Message | undefined,
  level: "summary" | "stub",
): string {
  const name = message.name ?? "tool";
  const text = preparedText(message);
  const args = parseArgs(raw?.tool_call_arguments);
  const detail = detailOf(name, args);
  if (level === "summary") {
    return buildOmittedResult({
      name,
      detail,
      chars: text.length,
      content: text,
      note: "本轮超出窗口，已强制摘要。",
      args,
    });
  }
  const inside = detail ? `${detail}，${text.length} 字` : `${text.length} 字`;
  return `此前 ${name} 的结果已换成存根（${inside}）。本轮超出窗口；需要内容请派 explore 或读更小范围。`;
}

function reportForced(
  input: DegradeInput,
  message: AssembledMessage,
  raw: Message | undefined,
  level: "summary" | "stub",
): void {
  if (!input.retention || message.role !== "tool" || message.name !== "read") return;
  if (!raw) return;
  const target = readTargetFromArguments(raw.tool_call_arguments);
  if (!target) return;
  input.retention.onForcedSummary(message.name, target, message.tool_call_id ?? "", raw.turn_id, level);
}

function reportOffloaded(
  input: DegradeInput,
  messagesBefore: readonly AssembledMessage[],
  indices: readonly number[],
  source: readonly number[],
): void {
  if (!input.retention) return;
  for (const index of indices) {
    const message = messagesBefore[index];
    if (!message || message.role !== "tool" || message.name !== "read") continue;
    const rawIndex = source[index];
    const raw = rawIndex == null || rawIndex < 0 ? undefined : input.rawMessages[rawIndex];
    if (!raw) continue;
    const target = readTargetFromArguments(raw.tool_call_arguments);
    if (!target) continue;
    input.retention.onOffloaded(message.name, target, raw.turn_id);
  }
}

function parseArgs(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function detailOf(name: string, args: Record<string, unknown>): string {
  const stringOf = (key: string): string => {
    const value = args[key];
    return typeof value === "string" ? value.trim() : "";
  };
  if (name === "web_search") return stringOf("query");
  if (name === "shell" || name === "powershell" || name === "bash") return stringOf("command");
  if (name === "memory_read") return stringOf("name");
  if (name.startsWith("mcp__")) return "";
  return stringOf("path");
}

function minimalUserContentFor(input: DegradeInput, manifestPath: string): string {
  const users = input.rawMessages.filter(
    (message) => message.role === "user" && !isSummaryContent(message.content),
  );
  const firstUser = users[0];
  const lastAssistant = [...input.rawMessages]
    .reverse()
    .find((message) => message.role === "assistant" && message.content.trim());
  const current = input.rawMessages[input.rawMessages.length - 1];
  const currentText = current
    ? current.role === "tool"
      ? `工具 ${current.name ?? ""} 的结果 ${current.content.length} 字，已外置。`
      : current.content.slice(0, 500)
    : "";
  const mediaPaths = [
    ...(current?.images ?? []).map((image) => image.path),
    ...(current?.videos ?? []).map((video) => video.path),
  ];
  return minimalUserContent({
    taskExcerpt: firstUser?.content.slice(0, 300) ?? "",
    lastAssistant: lastAssistant?.content.slice(0, 200) ?? "",
    currentMessage: currentText,
    manifestPath,
    mediaPaths,
  });
}

function minimalLimits(
  input: DegradeInput,
  messages: readonly AssembledMessage[],
  toolsWire: readonly WireTool[],
): TokenLimits {
  const resolution = resolveTokenLimits({
    model: input.model,
    fixed: {
      systemTokens: messages[0] ? estimateTextTokens(preparedText(messages[0])) : 0,
      toolSchemaTokens: toolsWire.length ? estimateJsonTokens(JSON.stringify(toolsWire)) : 0,
      mediaTokenEstimate: 0,
      currentMessageTokens: messages[1] ? estimateTextTokens(preparedText(messages[1])) : 0,
    },
    mode: "minimal",
  });
  return resolution.ok ? resolution.limits : input.limits;
}
