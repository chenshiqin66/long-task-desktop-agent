import { open, stat } from "node:fs/promises";
import { estimateTextTokens } from "../context/tokenBudget.js";
import { createPathPolicy, type PathPolicy } from "../pathPolicy.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";
import { clampReceiptNote } from "./toolReceipt.js";

export const READ_TOOL_NAME = "read";
export const READ_MAX_TOKENS = 25_000;
export const READ_MAX_BYTES = 262_144;
export const READ_DEFAULT_LINES = 2_000;
export const READ_MAX_LINE_CHARS = 2_000;
/** Maximum numbered lines included in the first model-facing result. */
export const READ_PREVIEW_LINES = 80;
/** Maximum characters in the numbered preview body. The path header is separate. */
export const READ_PREVIEW_MAX_CHARS = 8000;

const NOTE_RESERVE_TOKENS = 120;

function policyOf(ctx: ToolContext): PathPolicy {
  return (
    ctx.pathPolicy ??
    createPathPolicy({
      workspacePath: ctx.workspacePath,
      additionalRoots: ctx.additionalRoots?.map((path) => ({ path })),
    })
  );
}

function splitCompleteLines(buffer: string): { lines: string[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  return { lines: parts, rest };
}

async function collectReadWindow(
  abs: string,
  offset: number,
  limit: number,
): Promise<{ selected: { n: number; text: string }[]; totalLines: number; largerThanMaxBytes: boolean }> {
  const info = await stat(abs);
  const largerThanMaxBytes = info.size > READ_MAX_BYTES;
  const handle = await open(abs, "r");
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let leftover = "";
  let lineNo = 0;
  const selected: { n: number; text: string }[] = [];
  let windowBytes = 0;
  let stopCollecting = false;

  const takeLine = (text: string) => {
    const body = text.endsWith("\r") ? text.slice(0, -1) : text;
    lineNo += 1;
    if (lineNo < offset || stopCollecting || selected.length >= limit) return;
    const bytes = Buffer.byteLength(body, "utf8");
    if (windowBytes > 0 && windowBytes + bytes > READ_MAX_BYTES) {
      stopCollecting = true;
      return;
    }
    if (windowBytes === 0 && bytes > READ_MAX_BYTES) {
      let cut = body;
      while (Buffer.byteLength(cut, "utf8") > READ_MAX_BYTES && cut.length > 0) {
        cut = cut.slice(0, Math.max(0, cut.length - 1));
      }
      selected.push({ n: lineNo, text: cut });
      stopCollecting = true;
      return;
    }
    selected.push({ n: lineNo, text: body });
    windowBytes += bytes;
    if (windowBytes >= READ_MAX_BYTES) stopCollecting = true;
  };

  try {
    const buf = Buffer.alloc(64 * 1024);
    let pos = 0;
    const size = Number(info.size);
    while (pos < size) {
      const { bytesRead } = await handle.read(buf, 0, Math.min(buf.length, size - pos), pos);
      if (bytesRead <= 0) break;
      pos += bytesRead;
      leftover += decoder.decode(buf.subarray(0, bytesRead), { stream: true });
      const split = splitCompleteLines(leftover);
      leftover = split.rest;
      for (const line of split.lines) takeLine(line);
    }
    leftover += decoder.decode();
    if (leftover.length > 0) takeLine(leftover);
    return { selected, totalLines: lineNo, largerThanMaxBytes };
  } finally {
    await handle.close();
  }
}

/** True when a read result is a preview window, not the whole file. */
export function isIncompleteReadPreview(content: string): boolean {
  return /To read more, call read with offset/i.test(content) || /continue offset=/.test(content);
}

function formatReadTitle(
  displayPath: string,
  started: boolean,
  offset: number,
  lastIncluded: number,
  totalLines: number,
  complete: boolean,
): string {
  if (started && complete) {
    return `Read: ${displayPath}（${offset}–${lastIncluded}/${totalLines}，已完整）`;
  }
  if (started) {
    return `Read: ${displayPath}（上方是 ${offset}–${lastIncluded}/${totalLines} 行预览，往后看用 offset）`;
  }
  return `Read: ${displayPath}（${totalLines} 行）`;
}

export const readTool: Tool = {
  definition: {
    name: READ_TOOL_NAME,
    description:
      "Read a file under a workspace or additional root. The first result includes the requested lines and a path header: a complete short file, or a preview of at most 80 lines (and at most 8000 characters of preview text). It is not a receipt-only response. Use offset and limit to read the next range when the header says to continue. Caps are 80 lines, 8000 characters, 25k tokens, and 256KB.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File to read, relative to an allowed root or absolute." },
        offset: { type: "number", description: "1-based absolute start line. Default 1." },
        limit: { type: "number", description: "Maximum lines to preview. Default and cap is 80. Preview text is also capped at 8000 characters." },
        allow_large: { type: "boolean", description: "Reserved for an explicit large-file request. Token, byte, and line caps still apply." },
      },
      required: ["path"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const pathArg = typeof args.path === "string" ? args.path.trim() : "";
    if (!pathArg) return { content: "Missing path", is_error: true };
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };

    const offset =
      typeof args.offset === "number" && Number.isFinite(args.offset) ? Math.max(1, Math.floor(args.offset)) : 1;
    const requestedLimit =
      typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.max(0, Math.floor(args.limit))
        : READ_PREVIEW_LINES;
    const limit = Math.min(requestedLimit, READ_PREVIEW_LINES);
    const isRange = typeof args.offset === "number" || typeof args.limit === "number";

    const policy = policyOf(ctx);
    const resolved = await policy.resolveExisting(pathArg);
    if ("error" in resolved) return { content: resolved.error, is_error: true };

    let info;
    try {
      info = await stat(resolved.real);
    } catch {
      return { content: `Unable to read ${pathArg}`, is_error: true };
    }
    if (!info.isFile()) return { content: `Not a file: ${resolved.displayPath}`, is_error: true };

    const window = await collectReadWindow(resolved.real, offset, limit);
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };

    const tokenBudget = READ_MAX_TOKENS - NOTE_RESERVE_TOKENS;
    const formatted: string[] = [];
    const notes: string[] = [];
    let lastIncluded = offset - 1;
    let tokenTruncated = false;
    let charTruncated = false;
    let longerLine = false;

    for (const row of window.selected) {
      let body = row.text;
      if (body.length > READ_MAX_LINE_CHARS) {
        body = body.slice(0, READ_MAX_LINE_CHARS);
        longerLine = true;
      }
      const out = `${row.n}\t${body}`;
      if (formatted.length === 0 && estimateTextTokens(out) > tokenBudget) {
        let cutBody = body;
        let cut = out;
        while (cutBody.length > 0 && estimateTextTokens(`${row.n}\t${cutBody}`) > tokenBudget) {
          cutBody = cutBody.slice(0, Math.max(0, cutBody.length - 1));
        }
        cut = `${row.n}\t${cutBody}`;
        formatted.push(cut);
        lastIncluded = row.n;
        notes.push(`line ${row.n} exceeded the token cap and was truncated`);
        tokenTruncated = true;
        break;
      }
      const candidate = [...formatted, out].join("\n");
      if (estimateTextTokens(candidate) > tokenBudget) {
        tokenTruncated = true;
        break;
      }
      if (candidate.length > READ_PREVIEW_MAX_CHARS) {
        charTruncated = true;
        break;
      }
      formatted.push(out);
      lastIncluded = row.n;
    }

    const totalLines = window.totalLines;
    const requestedEnd = Math.min(offset + Math.max(limit, 0) - 1, totalLines);
    const started = formatted.length > 0;
    const y = started ? lastIncluded : offset - 1;
    const moreInFile = y < totalLines;
    const moreInRange = started ? y < requestedEnd : limit > 0 && offset <= totalLines;
    const truncated = tokenTruncated || charTruncated || moreInRange || (window.largerThanMaxBytes && moreInFile);

    const complete = started && y === totalLines && !tokenTruncated && !charTruncated;
    notes.unshift(formatReadTitle(resolved.displayPath, started, offset, y, totalLines, complete));
    if (longerLine) {
      notes.push(`one or more lines are longer than ${READ_MAX_LINE_CHARS} characters; truncated`);
    }
    if (window.largerThanMaxBytes) {
      notes.push("file is larger than 256KB; use offset/limit");
    }

    if (started && truncated) {
      if (isRange) {
        notes.push(
          `returned absolute lines ${offset}-${y} of requested range ${offset}-${requestedEnd} (file has ${totalLines} lines); continue offset=${y + 1}, or narrow the range`,
        );
      } else {
        notes.push(`returned absolute lines ${offset}-${y} of ${totalLines} lines; continue offset=${y + 1}`);
      }
      notes.push(`To read more, call read with offset and limit (e.g. offset=${y + 1}).`);
    } else if (started) {
      notes.push(`returned absolute lines ${offset}-${y} of ${totalLines} lines`);
      if (moreInFile) {
        notes.push(`To read more, call read with offset and limit (e.g. offset=${y + 1}).`);
      }
    } else if (offset > totalLines) {
      notes.push(`offset ${offset} is past the end of the file (${totalLines} lines)`);
    }

    const header = clampReceiptNote(notes.join("\n"), resolved.displayPath);
    const content = formatted.length ? `${formatted.join("\n")}\n${header}` : header;
    return { content, is_error: false };
  },
};
