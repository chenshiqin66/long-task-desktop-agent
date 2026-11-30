import { isTaskTool } from "../tools/taskTools.js";
import type { Message } from "../types.js";
import type { RetentionSink } from "./assemble.js";
import { readTargetFromArguments } from "./readTarget.js";

export const MICROCOMPACT_KEEP_RESULTS = 5;

export interface MicrocompactResult {
  messages: Message[];
  changed: boolean;
  clearedCalls: string[];
}

export function microcompactToolResults(input: {
  messages: readonly Message[];
  currentTurnId: string;
  retention?: RetentionSink;
}): MicrocompactResult {
  const { messages, currentTurnId, retention } = input;
  const latestBatchIds = currentTurnLatestBatchIds(messages, currentTurnId);
  const recentIds = currentTurnRecentResultIds(messages, currentTurnId);
  const callMeta = indexToolCalls(messages);
  const clearedCalls: string[] = [];
  const next = messages.map((message) => {
    if (message.role !== "tool") return message;
    const callId = message.tool_call_id;
    const meta = callId ? callMeta.get(callId) : undefined;
    const name = message.name ?? meta?.name ?? "tool";
    if (isProtectedTool(name)) return message;
    if (callId && latestBatchIds.has(callId)) return message;
    if (callId && recentIds.has(callId)) return message;
    const args = parseArgs(message.tool_call_arguments) ?? meta?.args ?? {};
    const stub = buildClearedStub(name, args, message.content.length);
    if (message.content === stub) return message;
    if (callId) clearedCalls.push(callId);
    if (name === "read") {
      const target =
        readTargetFromArguments(JSON.stringify(args)) ??
        (typeof args.path === "string" && args.path.trim() ? { path: String(args.path).trim() } : null);
      retention?.onElided("read", target, callId ?? "", message.turn_id, "compacted");
    }
    return { ...message, content: stub };
  });
  return { messages: next, changed: clearedCalls.length > 0, clearedCalls };
}

function isProtectedTool(name: string): boolean {
  return name === "ask_user" || name === "subagent" || isTaskTool(name);
}

function currentTurnLatestBatchIds(messages: readonly Message[], currentTurnId: string): Set<string> {
  let ids: string[] = [];
  for (const message of messages) {
    if (message.turn_id !== currentTurnId) continue;
    if (message.role !== "assistant" || !message.tool_calls?.length) continue;
    ids = message.tool_calls.map((call) => call.id);
  }
  return new Set(ids);
}

function currentTurnRecentResultIds(messages: readonly Message[], currentTurnId: string): Set<string> {
  const recent = messages.filter((message) => message.role === "tool" && message.turn_id === currentTurnId).slice(
    -MICROCOMPACT_KEEP_RESULTS,
  );
  const ids = new Set<string>();
  for (const message of recent) {
    if (message.tool_call_id) ids.add(message.tool_call_id);
  }
  return ids;
}

function indexToolCalls(messages: readonly Message[]): Map<string, { name: string; args: Record<string, unknown> }> {
  const index = new Map<string, { name: string; args: Record<string, unknown> }>();
  for (const message of messages) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      index.set(call.id, { name: call.function.name, args: parseArgs(call.function.arguments) ?? {} });
    }
  }
  return index;
}

function buildClearedStub(name: string, args: Record<string, unknown>, chars: number): string {
  const detail = describeTarget(args);
  const inside = detail ? `${detail}，${chars} 字` : `${chars} 字`;
  return `此前 ${name} 的结果已 cleared（${inside}）。若还需要更多细节，用 read / grep，或派 explore。`;
}

function describeTarget(args: Record<string, unknown>): string {
  return firstArg(args, "path") || firstArg(args, "command") || firstArg(args, "cmd") || firstArg(args, "pattern") || firstArg(args, "query");
}

function firstArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value : "";
}

function parseArgs(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
