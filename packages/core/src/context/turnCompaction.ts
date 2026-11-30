import type { Message } from "../types.js";

export interface TurnGroup {
  turnId: string;
  messages: Message[];
}

export function groupTurns(messages: readonly Message[]): TurnGroup[] {
  const groups: TurnGroup[] = [];
  const byTurn = new Map<string, TurnGroup>();
  for (const message of messages) {
    const turnId = message.turn_id;
    let group = byTurn.get(turnId);
    if (!group) {
      group = { turnId, messages: [] };
      byTurn.set(turnId, group);
      groups.push(group);
    }
    group.messages.push(message);
  }
  attachOrphanToolResults(groups);
  return groups.filter((group) => group.messages.length > 0);
}

export function selectCompactionBoundary(
  groups: readonly TurnGroup[],
  opts: {
    currentTurnId: string;
    keepUserTurns: number;
    keepMessages: number;
    protectedIds: ReadonlySet<string>;
  },
): { old: TurnGroup[]; recent: TurnGroup[] } {
  if (groups.length === 0) return { old: [], recent: [] };

  let start = groups.length;
  const currentIndex = groups.findIndex(
    (group) => group.turnId === opts.currentTurnId || group.messages.some((message) => message.turn_id === opts.currentTurnId),
  );
  if (currentIndex >= 0) start = Math.min(start, currentIndex);

  const userTurnIndexes: number[] = [];
  groups.forEach((group, index) => {
    if (group.messages.some((message) => message.role === "user")) userTurnIndexes.push(index);
  });
  if (opts.keepUserTurns > 0) {
    for (const index of userTurnIndexes.slice(-opts.keepUserTurns)) {
      start = Math.min(start, index);
    }
  }

  const flat: Array<{ groupIndex: number; message: Message }> = [];
  groups.forEach((group, groupIndex) => {
    for (const message of group.messages) flat.push({ groupIndex, message });
  });
  if (opts.keepMessages > 0 && flat.length > 0) {
    const from = Math.max(0, flat.length - opts.keepMessages);
    start = Math.min(start, flat[from]!.groupIndex);
    start = snapPairsIntoRecent(flat, from, start);
  }

  groups.forEach((group, index) => {
    if (group.messages.some((message) => opts.protectedIds.has(message.id))) {
      start = Math.min(start, index);
    }
  });

  return { old: groups.slice(0, start), recent: groups.slice(start) };
}

export function buildTurnDigest(old: readonly TurnGroup[]): string {
  const sections = ["不是全文"];
  for (const group of old) sections.push(formatTurn(group));
  return sections.join("\n");
}

function attachOrphanToolResults(groups: TurnGroup[]): void {
  const callHome = new Map<string, TurnGroup>();
  for (const group of groups) {
    for (const message of group.messages) {
      if (message.role !== "assistant" || !message.tool_calls) continue;
      for (const call of message.tool_calls) callHome.set(call.id, group);
    }
  }
  for (const group of groups) {
    const staying: Message[] = [];
    for (const message of group.messages) {
      if (message.role === "tool" && message.tool_call_id) {
        const home = callHome.get(message.tool_call_id);
        if (home && home !== group) {
          const insertAt = insertIndexAfterCall(home, message.tool_call_id);
          home.messages.splice(insertAt, 0, message);
          continue;
        }
      }
      staying.push(message);
    }
    group.messages = staying;
  }
}

function insertIndexAfterCall(group: TurnGroup, callId: string): number {
  const callIndex = group.messages.findIndex(
    (message) => message.role === "assistant" && message.tool_calls?.some((call) => call.id === callId),
  );
  if (callIndex < 0) return group.messages.length;
  let index = callIndex + 1;
  while (index < group.messages.length && group.messages[index]?.role === "tool") index += 1;
  return index;
}

function snapPairsIntoRecent(
  flat: Array<{ groupIndex: number; message: Message }>,
  from: number,
  start: number,
): number {
  let next = start;
  for (let index = from; index < flat.length; index += 1) {
    const message = flat[index]!.message;
    if (message.role !== "tool" || !message.tool_call_id) continue;
    const callPos = flat.findIndex(
      (entry) =>
        entry.message.role === "assistant" &&
        entry.message.tool_calls?.some((call) => call.id === message.tool_call_id),
    );
    if (callPos >= 0 && callPos < from) next = Math.min(next, flat[callPos]!.groupIndex);
  }
  return next;
}

function formatTurn(group: TurnGroup): string {
  const lines = [`# ${group.turnId}`];
  const userText = group.messages
    .filter((message) => message.role === "user")
    .map((message) => message.content)
    .filter((content) => content.trim())
    .join("\n");
  if (userText) lines.push(`用户：${clip(userText)}`);

  const conclusions = group.messages.filter((message) => message.role === "assistant" && message.content.trim());
  const conclusion = conclusions[conclusions.length - 1];
  if (conclusion) lines.push(`助手：${clip(conclusion.content)}`);

  const fileChanges: string[] = [];
  const errors: string[] = [];
  const todos: string[] = [];

  for (const message of group.messages) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    for (const call of message.tool_calls) {
      const result = group.messages.find((entry) => entry.role === "tool" && entry.tool_call_id === call.id);
      const args = parseArgs(call.function.arguments);
      const target = describeTarget(args);
      const failed = result?.is_error === true;
      const name = call.function.name;
      lines.push(`工具：${name}${target ? ` ${target}` : ""} ${failed ? "失败" : "成功"}`);
      if (name === "write" || name === "edit" || name === "delete") {
        const path = typeof args.path === "string" ? args.path : target;
        if (path) fileChanges.push(`${name} ${path}`);
      }
      if (failed) errors.push(`${name}${target ? ` ${target}` : ""}`);
      if (name.startsWith("task_") || name === "claim_task" || name === "complete_task") {
        todos.push(name);
      }
    }
  }

  if (fileChanges.length) lines.push(`文件：${fileChanges.join("、")}`);
  if (errors.length) lines.push(`错误：${errors.join("、")}`);
  if (todos.length) lines.push(`待办：${todos.join("、")}`);
  return lines.join("\n");
}

function clip(text: string, max = 400): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max)}…`;
}

function describeTarget(args: Record<string, unknown>): string {
  return firstArg(args, "path") || firstArg(args, "command") || firstArg(args, "cmd") || firstArg(args, "pattern") || firstArg(args, "query");
}

function firstArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value : "";
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}
