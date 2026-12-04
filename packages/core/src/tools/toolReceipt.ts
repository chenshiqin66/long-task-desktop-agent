import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ToolContext, ToolResult } from "./types.js";

/** Receipt notes (path, counts, hints) are capped at this length. Preview bodies are separate. */
export const RECEIPT_NOTE_MAX = 500;
/** list stays inline only when it is at most this many names and this many characters. */
export const LISTING_RECEIPT_MAX_ENTRIES = 50;
export const LISTING_RECEIPT_MAX_CHARS = 2000;
/** glob switches to a receipt plus a short preview once it exceeds this many matches. */
export const GLOB_RECEIPT_MAX_ENTRIES = 20;

export function sanitizeToolCallId(id: string): string {
  const cleaned = id.trim() || "_";
  return cleaned.replace(/[\\/]/g, "_").replace(/[^\w.-]+/g, "_").slice(0, 120) || "_";
}

export function relativeToolResultPath(ctx: ToolContext, toolName: string): string {
  const session = ctx.sessionId?.trim() || "_";
  const safe = sanitizeToolCallId(ctx.toolCallId ?? "_");
  return `.agent/sessions/${session}/tool-results/${toolName}-${safe}.txt`;
}

/** Write the full tool body under the workspace and return a posix workspace-relative path. */
export async function persistToolArtifact(
  ctx: ToolContext,
  toolName: string,
  content: string,
): Promise<string> {
  const rel = relativeToolResultPath(ctx, toolName);
  const abs = resolve(ctx.workspacePath, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, "utf8");
  return rel;
}

export function clampReceiptNote(note: string, savedPath?: string): string {
  if (note.length <= RECEIPT_NOTE_MAX) return note;
  const pointer = savedPath ? `Full content is at: ${savedPath}` : "Full content is at the saved path.";
  const suffix = `… ${pointer}`;
  if (suffix.length >= RECEIPT_NOTE_MAX) return suffix.slice(0, RECEIPT_NOTE_MAX);
  return note.slice(0, RECEIPT_NOTE_MAX - suffix.length) + suffix;
}

export function clampPreview(text: string, savedPath: string, max = RECEIPT_NOTE_MAX): string {
  if (text.length <= max) return text;
  const suffix = `\n… Full content is at: ${savedPath}`;
  if (suffix.length >= max) return suffix.slice(0, max);
  return text.slice(0, max - suffix.length) + suffix;
}

export function previewItems(
  items: readonly string[],
  maxItems: number,
  maxChars: number = RECEIPT_NOTE_MAX,
): { preview: string; truncated: boolean } {
  const out: string[] = [];
  let chars = 0;
  for (const item of items) {
    if (out.length >= maxItems) return { preview: out.join("\n"), truncated: true };
    const extra = out.length === 0 ? item.length : item.length + 1;
    if (out.length > 0 && chars + extra > maxChars) {
      return { preview: out.join("\n"), truncated: true };
    }
    if (out.length === 0 && item.length > maxChars) {
      return { preview: item.slice(0, maxChars), truncated: true };
    }
    out.push(item);
    chars += extra;
  }
  return { preview: out.join("\n"), truncated: false };
}

export function shouldReceiptListing(entries: readonly string[]): boolean {
  if (entries.length > LISTING_RECEIPT_MAX_ENTRIES) return true;
  return entries.join("\n").length > LISTING_RECEIPT_MAX_CHARS;
}

export function listingReceipt(count: number, relPath: string): string {
  return clampReceiptNote(
    `${count} entries. Full listing saved at: ${relPath}\nTo read more, call read with offset and limit.`,
    relPath,
  );
}

export function composeReceipt(note: string, preview: string, savedPath: string): string {
  const head = clampReceiptNote(note, savedPath);
  if (!preview) return head;
  return `${head}\n${clampPreview(preview, savedPath)}`;
}


/** Long tool results switch to a receipt at the same character budget as a large list. */
export const TOOL_RESULT_RECEIPT_MAX_CHARS = LISTING_RECEIPT_MAX_CHARS;

export function shouldReceiptToolResult(content: string): boolean {
  return content.length > TOOL_RESULT_RECEIPT_MAX_CHARS;
}

export async function persistLongToolResult(
  ctx: ToolContext,
  toolName: string,
  result: ToolResult,
  opts?: { preview?: string; extraNote?: string },
): Promise<ToolResult> {
  if (!shouldReceiptToolResult(result.content)) return result;
  const rel = await persistToolArtifact(ctx, toolName, result.content);
  const note = [
    `${toolName} receipt. ${result.content.length} characters.`,
    `Full output saved at: ${rel}`,
    "To read more, call read with offset and limit.",
    opts?.extraNote ?? "",
  ]
    .filter(Boolean)
    .join("\n");
  return {
    content: composeReceipt(note, opts?.preview ?? "", rel),
    is_error: result.is_error,
    ...(result.map ? { map: result.map } : {}),
  };
}
