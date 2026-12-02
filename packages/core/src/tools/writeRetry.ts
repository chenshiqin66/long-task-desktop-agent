import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { relativeToolArgPath, type ToolArgStorageContext } from "./toolArgs.js";
import type { ToolResult } from "./types.js";

/** Retries after the first failed write, not including that first attempt. */
export const WRITE_MAX_RETRIES = 3;
export const WRITE_RETRY_BASE_MS = 100;

const RETRYABLE =
  /EACCES|EPERM|EBUSY|EAGAIN|EIO|EMFILE|ENFILE|ETIMEDOUT|permission denied|operation not permitted|resource busy|resource temporarily unavailable|sharing violation|too many open files|i\/o error/i;

export function isRetryableWriteFailure(content: string): boolean {
  return RETRYABLE.test(content);
}

export function writeRetryDelayMs(retryIndex: number): number {
  return WRITE_RETRY_BASE_MS * 2 ** (retryIndex - 1);
}

export function pathFromWriteArguments(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { path?: unknown };
    return typeof parsed.path === "string" ? parsed.path : "";
  } catch {
    return "";
  }
}

export async function readPersistedWriteContent(ctx: ToolArgStorageContext): Promise<string> {
  const rel = relativeToolArgPath(ctx.sessionId, "write", ctx.toolCallId ?? "_");
  return readFile(resolve(ctx.workspacePath, rel), "utf8");
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
  });
}

export async function retryFailedWrite(opts: {
  workspacePath: string;
  sessionId?: string;
  toolCallId: string;
  path: string;
  firstResult: ToolResult;
  execute: (argsJson: string) => Promise<ToolResult>;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ result: ToolResult; retries: number; delays: number[] }> {
  const delays: number[] = [];
  if (!opts.firstResult.is_error || !isRetryableWriteFailure(opts.firstResult.content)) {
    return { result: opts.firstResult, retries: 0, delays };
  }
  const sleep = opts.sleep ?? defaultSleep;
  let last = opts.firstResult;
  for (let attempt = 1; attempt <= WRITE_MAX_RETRIES; attempt++) {
    if (opts.signal?.aborted) return { result: last, retries: attempt - 1, delays };
    const delay = writeRetryDelayMs(attempt);
    delays.push(delay);
    await sleep(delay);
    if (opts.signal?.aborted) return { result: last, retries: attempt - 1, delays };
    const content = await readPersistedWriteContent({
      workspacePath: opts.workspacePath,
      sessionId: opts.sessionId,
      toolCallId: opts.toolCallId,
    });
    last = await opts.execute(JSON.stringify({ path: opts.path, content }));
    if (!last.is_error || !isRetryableWriteFailure(last.content)) {
      return { result: last, retries: attempt, delays };
    }
  }
  return { result: last, retries: WRITE_MAX_RETRIES, delays };
}
