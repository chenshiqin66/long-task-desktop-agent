import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { resolveWithinWorkspace } from "../pathSandbox.js";
import { storedToolCallArguments } from "./askUserTool.js";
import { sanitizeToolCallId } from "./toolReceipt.js";

/** Write `content` longer than this is persisted and replaced with a source_ref. */
export const TOOL_ARG_OMIT_THRESHOLD = 500;

export interface SourceRef {
  path: string;
  chars: number;
  sha256: string;
}

export interface ToolArgStorageContext {
  workspacePath: string;
  sessionId?: string;
  toolCallId?: string;
}

export function relativeToolArgPath(
  sessionId: string | undefined,
  toolName: string,
  toolCallId: string,
): string {
  const session = sessionId?.trim() || "_";
  const safe = sanitizeToolCallId(toolCallId);
  return `.agent/sessions/${session}/tool-args/${toolName}-${safe}.txt`;
}

export function hashToolArg(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export async function persistToolArg(
  ctx: ToolArgStorageContext,
  toolName: string,
  content: string,
): Promise<SourceRef> {
  const rel = relativeToolArgPath(ctx.sessionId, toolName, ctx.toolCallId ?? "_");
  const abs = resolve(ctx.workspacePath, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, "utf8");
  return { path: rel, chars: content.length, sha256: hashToolArg(content) };
}

function keepInlineArgValue(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "boolean" || typeof value === "number") return true;
  if (typeof value === "string") return value.length <= TOOL_ARG_OMIT_THRESHOLD;
  try {
    return JSON.stringify(value).length <= TOOL_ARG_OMIT_THRESHOLD;
  } catch {
    return false;
  }
}

export async function writeArgumentsForStorage(
  ctx: ToolArgStorageContext,
  name: string,
  raw: string,
): Promise<string> {
  if (name !== "write") return raw;
  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return raw;
    args = parsed as Record<string, unknown>;
  } catch {
    return raw;
  }
  if (typeof args.content !== "string" || args.content.length <= TOOL_ARG_OMIT_THRESHOLD) {
    return raw;
  }
  const ref = await persistToolArg(ctx, "write", args.content);
  const stored: Record<string, unknown> = { source_ref: ref };
  if (typeof args.path === "string") stored.path = args.path;
  return JSON.stringify(stored);
}

async function sourceRefArgumentsForStorage(
  ctx: ToolArgStorageContext,
  name: string,
  raw: string,
): Promise<string> {
  if (name === "write") return writeArgumentsForStorage(ctx, name, raw);
  if (name === "ask_user") return raw;
  if (raw.length <= TOOL_ARG_OMIT_THRESHOLD) return raw;
  const ref = await persistToolArg(ctx, name, raw);
  let args: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    args = null;
  }
  if (!args) return JSON.stringify({ source_ref: ref });
  return packSourceRefArgs(args, ref);
}

function jsonSize(value: unknown): number {
  try {
    return JSON.stringify(value).length;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/** Keep only short fields that still fit beside source_ref under the omit threshold. */
function packSourceRefArgs(args: Record<string, unknown>, ref: SourceRef): string {
  const stored: Record<string, unknown> = { source_ref: ref };
  const entries = Object.entries(args).filter(([, value]) => keepInlineArgValue(value));
  entries.sort((a, b) => jsonSize(a[1]) - jsonSize(b[1]));
  for (const [key, value] of entries) {
    const trial: Record<string, unknown> = { ...stored, [key]: value };
    if (JSON.stringify(trial).length <= TOOL_ARG_OMIT_THRESHOLD) stored[key] = value;
  }
  return JSON.stringify(stored);
}

export async function argumentsForStorage(
  ctx: ToolArgStorageContext,
  name: string,
  raw: string | undefined,
): Promise<string> {
  const withRef = await sourceRefArgumentsForStorage(ctx, name, raw ?? "");
  return storedToolCallArguments(name, withRef);
}

export async function toolCallsForStorage<
  T extends { id: string; function: { name: string; arguments: string } },
>(
  ctx: Omit<ToolArgStorageContext, "toolCallId">,
  calls: T[] | undefined,
): Promise<T[] | undefined> {
  if (!calls?.length) return calls;
  const out: T[] = [];
  for (const tc of calls) {
    const args = await argumentsForStorage(
      { ...ctx, toolCallId: tc.id },
      tc.function.name,
      tc.function.arguments,
    );
    if (args === tc.function.arguments) out.push(tc);
    else out.push({ ...tc, function: { ...tc.function, arguments: args } });
  }
  return out;
}

/** Persist write content for later retries, including short bodies that stay inline in messages. */
export async function ensureWriteArgPersisted(
  ctx: ToolArgStorageContext,
  raw: string,
): Promise<SourceRef | null> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const content = (parsed as Record<string, unknown>).content;
    if (typeof content !== "string") return null;
    return persistToolArg(ctx, "write", content);
  } catch {
    return null;
  }
}

export type ResolvedToolArguments =
  | { ok: true; arguments: string }
  | { ok: false; error: string };

function sourceRefFromArguments(raw: string): SourceRef | "invalid" | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (!("source_ref" in (parsed as Record<string, unknown>))) return null;
    const ref = (parsed as Record<string, unknown>).source_ref;
    if (!ref || typeof ref !== "object" || Array.isArray(ref)) return "invalid";
    const rec = ref as Record<string, unknown>;
    if (typeof rec.path !== "string" || rec.path.length === 0) return "invalid";
    if (typeof rec.chars !== "number" || !Number.isFinite(rec.chars)) return "invalid";
    if (typeof rec.sha256 !== "string" || rec.sha256.length === 0) return "invalid";
    return { path: rec.path, chars: rec.chars, sha256: rec.sha256 };
  } catch {
    return null;
  }
}

async function readStoredToolArg(
  workspacePath: string,
  ref: SourceRef,
): Promise<{ ok: true; content: string } | { ok: false; error: string }> {
  let abs: string;
  try {
    abs = resolveWithinWorkspace(workspacePath, ref.path);
  } catch {
    return { ok: false, error: "source_ref path is outside the workspace" };
  }
  let content: string;
  try {
    content = await readFile(abs, "utf8");
  } catch (err) {
    return { ok: false, error: `source_ref could not be read: ${String(err)}` };
  }
  if (content.length !== ref.chars || hashToolArg(content) !== ref.sha256) {
    return { ok: false, error: "source_ref does not match the stored tool arguments" };
  }
  return { ok: true, content };
}

/**
 * Restore original arguments from a source_ref before validation or execution.
 * Messages and later model-facing copies stay as refs.
 */
export async function argumentsForExecution(
  ctx: ToolArgStorageContext,
  name: string,
  raw: string | undefined,
): Promise<ResolvedToolArguments> {
  const input = raw ?? "";
  const ref = sourceRefFromArguments(input);
  if (ref === null) return { ok: true, arguments: input };
  if (ref === "invalid") return { ok: false, error: "source_ref is invalid" };
  const stored = await readStoredToolArg(ctx.workspacePath, ref);
  if (!stored.ok) return stored;
  if (name === "write") {
    let packed: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(input) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        packed = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      packed = {};
    }
    delete packed.source_ref;
    packed.content = stored.content;
    return { ok: true, arguments: JSON.stringify(packed) };
  }
  return { ok: true, arguments: stored.content };
}

export async function toolCallForExecution<
  T extends { id: string; function: { name: string; arguments: string } },
>(
  ctx: Omit<ToolArgStorageContext, "toolCallId">,
  tc: T,
): Promise<{ ok: true; call: T } | { ok: false; error: string }> {
  const resolved = await argumentsForExecution(
    { ...ctx, toolCallId: tc.id },
    tc.function.name,
    tc.function.arguments,
  );
  if (!resolved.ok) return resolved;
  if (resolved.arguments === tc.function.arguments) return { ok: true, call: tc };
  return { ok: true, call: { ...tc, function: { ...tc.function, arguments: resolved.arguments } } };
}
