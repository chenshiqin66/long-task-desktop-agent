import type { AudioAttachment, ImageAttachment, Message, ToolCall, VideoAttachment } from "../types.js";
import {
  readSkillHistoryStub,
  renderInstalledSkills,
  renderSkillBodies,
  type SkillBodyAttachment,
  type SkillCatalogEntry,
} from "../skills/prompt.js";
import { messageTokenCost } from "./tokenBudget.js";
import { buildOmittedResult } from "./elideSummary.js";
import {
  readTargetFromArguments,
  type ReadTarget,
} from "./readTarget.js";
import {
  SYNTHETIC_INTERRUPTED_TOOL,
  repairToolCallPairs,
  type MissingToolResult,
} from "./repairToolCalls.js";
import { newId, nowIso } from "../ids.js";
import { ASK_USER_TEXT_MAX } from "../tools/askUserTool.js";
import { TOOL_ARG_OMIT_THRESHOLD } from "../tools/toolArgs.js";

/**
 * Token limits the runtime may still pass in. Assembly no longer compresses
 * history or stubs stale tool results; prepareContext owns that work.
 * `historyTokenLimit` is ignored and kept so existing callers typecheck.
 */
export interface AssembleTokenBudget {
  toolResultKeepTokens: number;
  historyTokenLimit?: number;
}

export type { ReadTarget } from "./readTarget.js";

export type ElisionReason = "stale" | "overwritten" | "error" | "compacted";

/**
 * Reports what this request did to read bodies. The parent runtime's
 * read guard owns the ledger; subagents and the explain pane pass nothing.
 */
export interface RetentionSink {
  onElided(
    toolName: string,
    target: ReadTarget | null,
    callId: string,
    turnId: string,
    reason: ElisionReason,
  ): void;
  onDropped(
    toolName: string,
    target: ReadTarget | null,
    callId: string,
    turnId: string,
  ): void;
  onForcedSummary(
    toolName: string,
    target: ReadTarget | null,
    callId: string,
    turnId: string,
    level: "summary" | "stub",
  ): void;
  onOffloaded(toolName: string, target: ReadTarget | null, turnId: string): void;
}

export type OutboundContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
      | { type: "video_url"; video_url: { url: string } }
    >;

export interface AssembledMessage {
  role: string;
  content: OutboundContent;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  /** Present only before image bytes are inlined for the API call. */
  images?: ImageAttachment[];
  /** Present only before video bytes are inlined for the API call. */
  videos?: VideoAttachment[];
  /** Present only before path notes replace audio for the API call. Never inlined for chat. */
  audios?: AudioAttachment[];
}

export interface AssembledContext {
  messages: AssembledMessage[];
  /**
   * Parallel to messages: index into [history..., currentUser] for each row.
   * System is -1; a synthetic repair has no source and is also -1. Degradation
   * uses this to keep manifests and retention targets on the right raw message.
   */
  sourceIndices: number[];
}

export interface SystemContentInput {
  systemPrompt: string;
  /** Instruction files and memory for this turn. Between the system prompt and the skill catalog. */
  memory?: string;
  installedSkills?: SkillCatalogEntry[];
  skillBodies?: SkillBodyAttachment[];
  /** Attached for this request only. Not written into the session transcript. */
  extraSystem?: string;
}

/** The exact system string both the estimator and the request use. */
export function buildSystemContent(opts: SystemContentInput): string {
  return [
    opts.systemPrompt,
    opts.memory ?? "",
    renderInstalledSkills(opts.installedSkills ?? []),
    renderSkillBodies(opts.skillBodies ?? []),
    opts.extraSystem ?? "",
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}

export function assembleContext(
  opts: SystemContentInput & {
    history: Message[];
    currentUser: Message;
    budget: AssembleTokenBudget;
    retention?: RetentionSink;
  },
): AssembledContext {
  const systemContent = buildSystemContent(opts);
  // Outbound copy only. Disk jsonl stays complete.
  // History is already compacted by prepareContext; do not elide or drop it here.
  const prepared = elidePriorReadWindows(
    elideReturnedToolArgs(elidePriorReadSkills([...opts.history, opts.currentUser])),
  );
  // Repair after joining: orphans may sit at end of history with currentUser after them.
  const repaired = repairToolCallPairs(prepared, (info: MissingToolResult) => ({
    id: newId("msg"),
    session_id: info.session_id,
    turn_id: info.turn_id,
    role: "tool",
    name: info.name,
    tool_call_id: info.tool_call_id,
    content: SYNTHETIC_INTERRUPTED_TOOL,
    is_error: true,
    created_at: nowIso(),
  }));
  const all = [...opts.history, opts.currentUser];
  const sourceOf = new Map<string, number>();
  all.forEach((message, index) => sourceOf.set(message.id, index));
  const messages: AssembledMessage[] = [
    { role: "system", content: systemContent },
    ...repaired.map(toAssembled),
  ];
  const sourceIndices = [-1, ...repaired.map((message) => sourceOf.get(message.id) ?? -1)];
  return { messages, sourceIndices };
}

function toolWriteSucceeded(m: Message): boolean {
  if (m.role !== "tool" || !m.tool_call_id) return false;
  if (m.is_error === true) return false;
  if (m.is_error === false) return true;
  // Older rows did not store is_error. Only the success sentences this runtime writes count.
  return /^Wrote \d+ (chars|bytes)/.test(m.content) || /^Updated /.test(m.content);
}

function hasSourceRef(tc: ToolCall): boolean {
  try {
    const parsed = JSON.parse(tc.function.arguments) as unknown;
    return Boolean(
      parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        "source_ref" in (parsed as Record<string, unknown>),
    );
  } catch {
    return false;
  }
}

function argStub(note: string, tc: ToolCall): ToolCall {
  return {
    ...tc,
    function: { ...tc.function, arguments: JSON.stringify({ note }) },
  };
}

function genericArgNote(name: string, chars: number): string {
  return `此处原为 ${name} 的参数，约 ${chars} 字，已从发给模型的副本中省略。这是系统说明，不是你发出的参数，不要照这个格式调用工具。`;
}

function shrinkAskUserCall(tc: ToolCall): ToolCall {
  if (hasSourceRef(tc)) return tc;
  if (tc.function.arguments.length <= TOOL_ARG_OMIT_THRESHOLD) return tc;
  const chars = tc.function.arguments.length;
  const note = `此处原为 ask_user 的参数，共 ${chars} 字，已从发给模型的副本中省略。这是系统说明，不是你发出的参数，不要照这个格式调用工具。请把问题和选项控制在 ${ASK_USER_TEXT_MAX} 字以内后重问。`;
  return argStub(note, tc);
}

function shrinkWriteCall(tc: ToolCall, outcome: "succeeded" | "failed"): ToolCall {
  if (tc.function.name !== "write" && tc.function.name !== "edit") return tc;
  if (tc.function.arguments.length <= TOOL_ARG_OMIT_THRESHOLD) return tc;
  const failed = outcome === "failed";
  let args: Record<string, unknown> | undefined;
  try {
    args = JSON.parse(tc.function.arguments) as Record<string, unknown>;
  } catch {
    args = undefined;
  }
  const path = typeof args?.path === "string" ? args.path : "";
  if (!args || !path) {
    const note = `${genericArgNote(tc.function.name, tc.function.arguments.length)}${failed ? "这次调用失败，没有写入成功。" : ""}`;
    return argStub(note, tc);
  }
  const note = writeStubNote(tc.function.name, path, args, failed);
  // The wire format needs a JSON string here. Its one field is prose, not a parameter,
  // so the model is not shown an argument shape it could copy.
  return argStub(note, tc);
}

function shrinkGenericCall(tc: ToolCall): ToolCall {
  if (tc.function.arguments.length <= TOOL_ARG_OMIT_THRESHOLD) return tc;
  return argStub(genericArgNote(tc.function.name, tc.function.arguments.length), tc);
}

function shrinkReturnedCall(tc: ToolCall, failed: boolean): ToolCall {
  if (hasSourceRef(tc)) return tc;
  if (tc.function.name === "ask_user") return shrinkAskUserCall(tc);
  if (tc.function.name === "write" || tc.function.name === "edit") {
    return shrinkWriteCall(tc, failed ? "failed" : "succeeded");
  }
  return shrinkGenericCall(tc);
}

/**
 * The text a stubbed write leaves in the model's own call. It says what was cut and that it
 * is a note, not a parameter. The file on disk is untouched.
 */
function writeStubNote(name: string, path: string, args: Record<string, unknown>, failed: boolean): string {
  const tail = failed ? "这次调用失败，没有写入成功。" : "";
  if (name === "write") {
    const chars = typeof args.content === "string" ? args.content.length : 0;
    return `此处原为 write 写入 ${path} 的内容，共 ${chars} 字，已从发给模型的副本中省略。这是系统说明，不是你发出的参数，不要照这个格式调用工具。需要内容时用 read 读取磁盘上的文件。${tail}`;
  }
  const oldChars = typeof args.old_string === "string" ? args.old_string.length : 0;
  const newChars = typeof args.new_string === "string" ? args.new_string.length : 0;
  const all = args.replace_all === true ? "（全部替换）" : "";
  return `此处原为 edit 修改 ${path} 的参数：旧文本 ${oldChars} 字，新文本 ${newChars} 字${all}，已从发给模型的副本中省略。这是系统说明，不是你发出的参数，不要照这个格式调用工具。${tail}`;
}

/** Outbound copy only. skill results from earlier user turns become a one-line stub. */
export function elidePriorReadSkills(messages: Message[]): Message[] {
  let currentTurn = "";
  for (const message of messages) {
    if (message.role === "user") currentTurn = message.turn_id;
  }
  return messages.map((message) => {
    if (message.role !== "tool" || message.name !== "skill" || message.is_error) return message;
    if (message.turn_id === currentTurn) return message;
    return { ...message, content: stubFromToolMessage(message) };
  });
}

function stubFromToolMessage(message: Message): string {
  let name = "未知";
  let relative = "";
  if (message.tool_call_arguments) {
    try {
      const args = JSON.parse(message.tool_call_arguments) as { name?: unknown; path?: unknown };
      if (typeof args.name === "string" && args.name.trim()) name = args.name.trim();
      if (typeof args.path === "string" && args.path.trim()) relative = args.path.trim();
    } catch {
      /* keep defaults */
    }
  }
  return readSkillHistoryStub(name, relative);
}


/** Outbound copy only. Huge or invalid ask_user arguments become a short note. */
export function elideOversizedAskUserArgs(messages: Message[]): Message[] {
  return elideReturnedToolArgs(messages);
}

const NUMBERED_LINE = /^\d+\t/;

/** Keep the path header and any rounds note; drop numbered preview lines. Body may precede the header. */
export function readReceiptOnly(content: string): string {
  const lines = content.split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (NUMBERED_LINE.test(line)) continue;
    kept.push(line);
  }
  const header = kept.join("\n").trim();
  if (header) return header;
  return "Read: path header only. To read more, call read with offset and limit.";
}

/**
 * Outbound copy only. After the model has replied, a read result keeps the
 * path header and any rounds note, not the preview window. Disk jsonl stays complete.
 */
export function elidePriorReadWindows(messages: Message[]): Message[] {
  return messages.map((message, index) => {
    if (message.role !== "tool" || message.name !== "read") return message;
    const seen = messages.slice(index + 1).some((later) => later.role === "assistant");
    if (!seen) return message;
    const next = readReceiptOnly(message.content);
    if (next === message.content) return message;
    return { ...message, content: next };
  });
}

/** Outbound copy only. Successful write / edit payloads become path + sizes. */
export function elideSettledWrites(messages: Message[]): Message[] {
  return elideReturnedToolArgs(messages);
}

/** Outbound copy only. Failed write / edit payloads are stubbed as soon as the result exists. */
export function elideStaleFailedWrites(messages: Message[]): Message[] {
  return elideReturnedToolArgs(messages);
}

/**
 * Outbound copy only. Once a tool call has a result (success or failure),
 * arguments over the threshold become a short note, except when the stored
 * arguments already contain a source_ref. ask_user is also stubbed
 * when the raw arguments are already oversized, even before a result arrives.
 * Disk jsonl stays complete.
 */
export function elideReturnedToolArgs(messages: Message[]): Message[] {
  const returned = new Map<string, boolean>();
  for (const message of messages) {
    if (message.role !== "tool" || !message.tool_call_id) continue;
    returned.set(message.tool_call_id, message.is_error === true);
  }
  return messages.map((message) => {
    if (message.role !== "assistant" || !message.tool_calls?.length) return message;
    let changed = false;
    const tool_calls = message.tool_calls.map((call) => {
      const hasResult = returned.has(call.id);
      if (call.function.name === "ask_user") {
        const next = shrinkAskUserCall(call);
        if (next !== call) changed = true;
        return next;
      }
      if (!hasResult) return call;
      const next = shrinkReturnedCall(call, returned.get(call.id) === true);
      if (next !== call) changed = true;
      return next;
    });
    return changed ? { ...message, tool_calls } : message;
  });
}

/**
 * Call ids whose results stay in full:
 * - the latest batch of tool calls, always, even over budget (the model just got these);
 * - the other tool results of the current user turn, newest first, until their total
 *   would pass keepTokens. Older results in the turn are shortened like any other
 *   stale result. Without the cap, a long turn would keep every read and push the
 *   request past the context budget.
 */
export function currentTurnKeepIds(messages: Message[], keepTokens: number): Set<string> {
  let currentTurn = "";
  for (const message of messages) {
    if (message.role === "user") currentTurn = message.turn_id;
  }
  const ids = new Set<string>();
  let used = 0;
  let latest: Message | undefined;
  for (const message of messages) {
    if (message.turn_id !== currentTurn || message.role !== "assistant" || !message.tool_calls?.length) continue;
    latest = message;
  }
  const latestIds = new Set(latest?.tool_calls?.map((call) => call.id) ?? []);
  for (const message of messages) {
    if (message.role !== "tool" || !message.tool_call_id || !latestIds.has(message.tool_call_id)) continue;
    ids.add(message.tool_call_id);
    used += messageTokenCost(message);
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.turn_id !== currentTurn || message.role !== "tool" || !message.tool_call_id) continue;
    if (ids.has(message.tool_call_id)) continue;
    used += messageTokenCost(message);
    if (used > keepTokens) break;
    ids.add(message.tool_call_id);
  }
  return ids;
}

function isBulkResult(name: string): boolean {
  return (
    name === "read" ||
    name === "list" ||
    name === "glob" ||
    name === "grep" ||
    name === "web_search" ||
    name === "shell" ||
    name === "skill" ||
    name === "memory_read" ||
    name.startsWith("mcp__")
  );
}

function toolArgs(message: Message): Record<string, unknown> {
  if (!message.tool_call_arguments) return {};
  try {
    const parsed = JSON.parse(message.tool_call_arguments) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function argString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function normPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

function preview(text: string): string {
  if (text.length <= 120) return text;
  return text.slice(0, 119) + "…";
}

function successfulWritePaths(messages: Message[]): Array<{ index: number; path: string }> {
  const callPath = new Map<string, string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      if (call.function.name !== "write" && call.function.name !== "edit") continue;
      try {
        const args = JSON.parse(call.function.arguments) as { path?: unknown };
        if (typeof args.path === "string" && args.path.trim()) callPath.set(call.id, normPath(args.path));
      } catch {
        /* path stays unknown */
      }
    }
  }
  const writes: Array<{ index: number; path: string }> = [];
  messages.forEach((message, index) => {
    if (!message.tool_call_id || !toolWriteSucceeded(message)) return;
    const path = callPath.get(message.tool_call_id);
    if (path) writes.push({ index, path });
  });
  return writes;
}

function resultNote(name: string, overwritten: boolean, isError: boolean): string {
  if (name === "shell") {
    return isError ? "这次调用失败。不要为了看旧输出而重跑。" : "不要为了看旧输出而重跑。下面保留了命令和结尾结果。";
  }
  if (name === "web_search" || name === "grep") {
    if (isError) return "这次调用失败。不要为了找回这次结果再搜同一查询。";
    if (name === "grep" && overwritten) {
      return "该路径之后被改过。若需要看当前内容，派 explore，不要自己再搜或分段重读。";
    }
    if (name === "grep") {
      return "下面是查询与命中路径的摘要。若还需要更多细节，派 explore 去搜索，不要自己再搜同一范围。";
    }
    return "下面是查询与要点的摘要。不要为了找回这次结果再搜同一查询。";
  }
  if (name === "memory_read") {
    return isError ? "这次调用失败。" : "下面是要点摘要。不要为了找回全文再读同一条。";
  }
  if (name.startsWith("mcp__")) {
    return isError ? "这次调用失败。" : "下面是要点摘要。不要为了找回全文再调用同一工具。";
  }
  if (isError) return "这次调用失败。不要为了找回旧输出而再读。";
  return overwritten
    ? "该路径之后被改过。若需要看当前磁盘内容，派 explore，不要自己分段重读。"
    : "下面是从原文抽出的要点，不是全文。若还需要更多细节，派 explore 去读，不要自己分段重读。";
}

/** Outbound copy only. Tool bodies the model has already used become a short extract plus a length cap. */
export function elideStaleToolResults(
  messages: Message[],
  keepCalls: ReadonlySet<string>,
  retention?: RetentionSink,
): Message[] {
  const writes = successfulWritePaths(messages);
  return messages.map((message, index) => {
    if (message.role !== "tool" || !message.name || !isBulkResult(message.name)) return message;
    if (message.tool_call_id && keepCalls.has(message.tool_call_id)) return message;
    if (message.content.length <= TOOL_ARG_OMIT_THRESHOLD) return message;
    if (message.name === "skill" && message.is_error !== true) {
      retention?.onElided(
        message.name,
        readTargetFromArguments(message.tool_call_arguments),
        message.tool_call_id ?? "",
        message.turn_id,
        "stale",
      );
      return { ...message, content: stubFromToolMessage(message) };
    }
    const args = toolArgs(message);
    const path = normPath(argString(args, "path"));
    const overwritten = path.length > 0 && writes.some((write) => write.index > index && write.path === path);
    const reason: ElisionReason =
      message.is_error === true ? "error" : overwritten ? "overwritten" : "stale";
    retention?.onElided(
      message.name,
      readTargetFromArguments(message.tool_call_arguments),
      message.tool_call_id ?? "",
      message.turn_id,
      reason,
    );
    const detail =
      message.name === "web_search"
        ? preview(argString(args, "query"))
        : message.name === "shell"
          ? preview(argString(args, "command"))
          : message.name === "memory_read"
            ? preview(argString(args, "name"))
            : message.name.startsWith("mcp__") || message.name === "skill"
              ? ""
              : path;
    return {
      ...message,
      content: buildOmittedResult({
        name: message.name,
        detail,
        chars: message.content.length,
        content: message.content,
        note: resultNote(message.name, overwritten, message.is_error === true),
        args,
      }),
    };
  });
}

function toAssembled(m: Message): AssembledMessage {
  return {
    role: m.role,
    content: m.content,
    name: m.name,
    tool_call_id: m.tool_call_id,
    tool_calls: m.tool_calls,
    ...(m.images?.length ? { images: m.images } : {}),
    ...(m.videos?.length ? { videos: m.videos } : {}),
    ...(m.audios?.length ? { audios: m.audios } : {}),
  };
}
