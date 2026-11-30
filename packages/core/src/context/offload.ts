import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Message } from "../types.js";
import type { AssembledMessage } from "./assemble.js";
import type { SentImage } from "./images.js";

/** When layer 1 offloads history, this many trailing messages stay in the request. */
export const OFFLOAD_KEEP_RECENT_MESSAGES = 4;

export function overflowDir(
  workspacePath: string,
  sessionId: string,
  turnId: string,
  requestId: string,
): string {
  return join(
    workspacePath,
    ".agent",
    "sessions",
    sessionId,
    "overflow",
    turnId,
    requestId,
  );
}

/** Text the provider would read for this outbound message. Images and video URLs are bytes. */
export function preparedText(message: AssembledMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

export function firstUserIndex(messages: readonly AssembledMessage[]): number {
  for (let i = 1; i < messages.length; i++) {
    if (messages[i]?.role === "user") return i;
  }
  return -1;
}

export function lastUserIndex(messages: readonly AssembledMessage[]): number {
  for (let i = messages.length - 1; i > 0; i--) {
    if (messages[i]?.role === "user") return i;
  }
  return 0;
}

export function latestBatchCallIds(messages: readonly AssembledMessage[]): Set<string> {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === "assistant" && message.tool_calls?.length) {
      return new Set(message.tool_calls.map((call) => call.id));
    }
  }
  return new Set();
}

/**
 * Removing half of a tool call pair would let the provider reject the request.
 * Keep pairs together: an offloaded assistant takes its results, and an offloaded
 * result takes its assistant call.
 */
export function expandOffloadIndices(
  messages: readonly AssembledMessage[],
  indices: ReadonlySet<number>,
): Set<number> {
  const out = new Set(indices);
  out.delete(0);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < messages.length; i++) {
      if (!out.has(i)) continue;
      const message = messages[i]!;
      if (message.role === "assistant" && message.tool_calls?.length) {
        const ids = new Set(message.tool_calls.map((call) => call.id));
        for (let j = i + 1; j < messages.length; j++) {
          const next = messages[j]!;
          if (next.role !== "tool" || !next.tool_call_id || !ids.has(next.tool_call_id)) continue;
          if (!out.has(j)) {
            out.add(j);
            changed = true;
          }
        }
      }
      if (message.role === "tool" && message.tool_call_id) {
        for (let j = i - 1; j >= 1; j--) {
          const prev = messages[j]!;
          if (prev.role === "user") break;
          if (
            prev.role === "assistant" &&
            prev.tool_calls?.some((call) => call.id === message.tool_call_id)
          ) {
            if (!out.has(j)) {
              out.add(j);
              changed = true;
            }
            break;
          }
        }
      }
    }
  }
  out.delete(0);
  return out;
}

/** History the first overflow pass replaces with a manifest pointer. */
export function pickOffloadIndices(messages: readonly AssembledMessage[]): Set<number> {
  if (messages.length <= 2) return new Set();
  const keep = new Set<number>([0, messages.length - 1]);
  const first = firstUserIndex(messages);
  if (first >= 0) keep.add(first);
  const batch = latestBatchCallIds(messages);
  for (let i = 1; i < messages.length; i++) {
    const message = messages[i]!;
    if (
      message.role === "assistant" &&
      message.tool_calls?.some((call) => batch.has(call.id))
    ) {
      keep.add(i);
    }
    if (message.role === "tool" && message.tool_call_id && batch.has(message.tool_call_id)) {
      keep.add(i);
    }
  }
  for (
    let i = Math.max(1, messages.length - OFFLOAD_KEEP_RECENT_MESSAGES);
    i < messages.length;
    i++
  ) {
    keep.add(i);
  }
  const offload = new Set<number>();
  for (let i = 1; i < messages.length; i++) {
    if (!keep.has(i)) offload.add(i);
  }
  return expandOffloadIndices(messages, offload);
}

export interface OffloadInput {
  workspacePath: string;
  sessionId: string;
  turnId: string;
  requestId: string;
  rawMessages: readonly Message[];
  prepared: {
    messages: readonly AssembledMessage[];
    sentImages: readonly SentImage[][];
  };
  /** Indices into prepared.messages. System (0) is never removed. */
  offloadIndices: ReadonlySet<number>;
  /**
   * Maps a prepared index to the rawMessages index. Identity minus one by default;
   * a previous offload pass can shift the outbound copy away from the raw array.
   */
  rawIndex?: (preparedIndex: number) => number;
  heading: string;
  /** Appended to the system message after removed rows are gone. */
  note: string;
}

export interface OffloadResult {
  messages: AssembledMessage[];
  sentImages: SentImage[][];
  manifestPath: string;
  dir: string;
  offloadedIndices: number[];
  /** Input indices that survived, in order. Lets a later pass keep raw-message alignment. */
  keptIndices: number[];
}

/**
 * Write the offloaded material to `.agent/sessions/<session>/overflow/...` and
 * return the outbound copy without those rows. Disk transcripts are untouched.
 */
export async function offloadMessages(input: OffloadInput): Promise<OffloadResult> {
  const dir = overflowDir(input.workspacePath, input.sessionId, input.turnId, input.requestId);
  const indices = expandOffloadIndices(input.prepared.messages, input.offloadIndices);
  if (indices.size === 0) {
    return {
      messages: [...input.prepared.messages],
      sentImages: input.prepared.sentImages.map((row) => [...row]),
      manifestPath: "",
      dir,
      offloadedIndices: [],
      keptIndices: input.prepared.messages.map((_, i) => i),
    };
  }
  await mkdir(join(dir, "results"), { recursive: true });

  const transcript = transcriptText(input.rawMessages);
  await writeFile(join(dir, "transcript.txt"), transcript, "utf8");
  const lineStarts = transcriptLineStarts(input.rawMessages);

  const rows: string[] = [];
  let offloadedChars = 0;
  const lastIndex = input.prepared.messages.length - 1;
  for (const i of [...indices].sort((a, b) => a - b)) {
    const message = input.prepared.messages[i];
    if (!message) continue;
    const text = preparedText(message);
    offloadedChars += text.length;
    const rawIndex = input.rawIndex ? input.rawIndex(i) : i - 1;
    const raw = rawIndex >= 0 ? input.rawMessages[rawIndex] : undefined;
    const label = raw?.id ? `message ${raw.id}` : `prepared#${i}`;
    const lines =
      raw && lineStarts[rawIndex] != null
        ? `, transcript 行 ${lineStarts[rawIndex]}-${lineStarts[rawIndex]! + transcriptBlock(raw).split("\n").length - 1}`
        : "";
    if (message.role === "tool" && message.tool_call_id) {
      const file = `results/${safeName(message.tool_call_id)}.txt`;
      await writeFile(join(dir, file), text, "utf8");
      rows.push(
        `- ${file} — ${message.name ?? "tool"}, ${text.length} 字, ${label}${lines}`,
      );
    } else {
      rows.push(`- ${label} — ${message.role}, ${text.length} 字${lines}`);
    }
  }

  const current = input.prepared.messages[lastIndex];
  const currentOffloaded = indices.has(lastIndex) && current != null;
  if (currentOffloaded) {
    await writeFile(
      join(dir, "current-message.txt"),
      preparedText(current),
      "utf8",
    );
  }

  const manifest = [
    `# ${input.heading}`,
    "",
    `Session: ${input.sessionId}`,
    `Turn: ${input.turnId}`,
    `Request: ${input.requestId}`,
    `Offloaded messages: ${indices.size}; ${offloadedChars} 字`,
    "",
    "## Files",
    `- transcript.txt — full session text, ${transcript.length} 字`,
    ...rows,
    ...(currentOffloaded
      ? [`- current-message.txt — current message, ${preparedText(current).length} 字`]
      : []),
    "",
    "## How to read",
    "Use read_file with offset/limit for a range, or keyword_search for a term.",
    "Do not reload the whole file when a range is enough.",
    "",
  ].join("\n");
  await writeFile(join(dir, "manifest.md"), manifest, "utf8");

  const messages: AssembledMessage[] = [];
  const sentImages: SentImage[][] = [];
  input.prepared.messages.forEach((message, i) => {
    if (indices.has(i)) return;
    messages.push(message);
    sentImages.push([...(input.prepared.sentImages[i] ?? [])]);
  });
  if (input.note && messages[0]) {
    messages[0] = {
      ...messages[0],
      content: `${preparedText(messages[0])}\n\n${input.note}`,
    };
  }

  return {
    messages,
    sentImages,
    manifestPath: relativePath(input.workspacePath, join(dir, "manifest.md")),
    dir,
    offloadedIndices: [...indices],
    keptIndices: input.prepared.messages
      .map((_, i) => i)
      .filter((i) => !indices.has(i)),
  };
}

export function transcriptBlock(message: Message): string {
  const head = `[${message.role} turn=${message.turn_id} id=${message.id} ${message.created_at}]`;
  const calls = message.tool_calls?.length
    ? `\n工具调用：${message.tool_calls
        .map((call) => `${call.function.name} ${call.function.arguments}`)
        .join("\n")}`
    : "";
  return `${head}\n${message.content}${calls}`;
}

export function transcriptText(messages: readonly Message[]): string {
  return messages.map(transcriptBlock).join("\n\n");
}

/** 1-based transcript line where each raw message block starts. */
function transcriptLineStarts(messages: readonly Message[]): number[] {
  const starts: number[] = [];
  let line = 1;
  for (const message of messages) {
    starts.push(line);
    line += transcriptBlock(message).split("\n").length + 2;
  }
  return starts;
}

function safeName(value: string): string {
  return value.replace(/[^\w.-]+/g, "_").slice(0, 120);
}

export function relativePath(workspacePath: string, absPath: string): string {
  return relative(workspacePath, absPath).replace(/\\/g, "/");
}
