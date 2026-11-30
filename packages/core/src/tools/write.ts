import { access, mkdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { createPathPolicy, type PathPolicy, type ResolvedPath } from "../pathPolicy.js";
import { isPathInside } from "../pathSandbox.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";
import { writeScopeError } from "./writeScope.js";

export const WRITE_TOOL_NAME = "write";
export const WRITE_MAX_CHARS = 500_000;

export function policyOf(ctx: ToolContext): PathPolicy {
  return (
    ctx.pathPolicy ??
    createPathPolicy({
      workspacePath: ctx.workspacePath,
      additionalRoots: ctx.additionalRoots?.map((path) => ({ path })),
    })
  );
}

export async function assertWriteScope(ctx: ToolContext, requested: string): Promise<string | null> {
  return writeScopeError({
    workspacePath: ctx.workspacePath,
    requested,
    writeRoot: ctx.writeRoot,
    blockedOutputDirs: ctx.blockedOutputDirs,
  });
}

export function countLines(content: string): number {
  if (!content) return 0;
  const lines = content.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.length;
}

export async function atomicWriteFile(abs: string, content: string): Promise<void> {
  const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content, "utf8");
  try {
    await rename(tmp, abs);
  } catch {
    await writeFile(abs, content, "utf8");
    await unlink(tmp).catch(() => undefined);
  }
}

export async function resolveForWrite(
  policy: PathPolicy,
  input: string,
): Promise<ResolvedPath | { error: string }> {
  const first = await policy.resolveWritable(input);
  if (!("error" in first)) return first;
  if (/read-only/i.test(first.error) || /symlink/i.test(first.error)) return first;

  for (const root of policy.roots) {
    if (!root.write) continue;
    let realRoot: string;
    try {
      realRoot = await realpath(root.path);
    } catch {
      continue;
    }
    const candidate = isAbsolute(input) ? resolve(input) : resolve(realRoot, input);
    let probe = dirname(candidate);
    let found = false;
    for (;;) {
      try {
        await access(probe);
        const realProbe = await realpath(probe);
        if (!isPathInside(realRoot, realProbe)) break;
        found = true;
        break;
      } catch {
        const parent = dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
    }
    if (!found) continue;
    await mkdir(dirname(candidate), { recursive: true });
    const realParent = await realpath(dirname(candidate));
    if (!isPathInside(realRoot, realParent)) {
      return { error: `Path is outside the allowed root: ${input}` };
    }
    return policy.resolveWritable(input);
  }
  return first;
}

export const writeTool: Tool = {
  definition: {
    name: WRITE_TOOL_NAME,
    description:
      "Create or overwrite a UTF-8 text file under a writable workspace or additional root. Creates missing parent directories. Refuses symlink targets.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File to write, relative to an allowed root or absolute." },
        content: { type: "string", description: "Full file contents. Pass an empty string to create an empty file." },
      },
      required: ["path", "content"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const pathArg = typeof args.path === "string" ? args.path.trim() : "";
    if (!pathArg) return { content: "Missing path", is_error: true };
    if (args.content == null) return { content: "Missing content", is_error: true };
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };
    const scoped = await assertWriteScope(ctx, pathArg);
    if (scoped) return { content: scoped, is_error: true };
    const content = String(args.content);
    if (content.length > WRITE_MAX_CHARS) {
      return {
        content: `Content too large (${content.length} chars; max ${WRITE_MAX_CHARS}). This is an I/O limit, not a context budget.`,
        is_error: true,
      };
    }

    const resolved = await resolveForWrite(policyOf(ctx), pathArg);
    if ("error" in resolved) return { content: resolved.error, is_error: true };

    try {
      await writeFile(resolved.abs, content, "utf8");
      const bytes = Buffer.byteLength(content, "utf8");
      const lines = countLines(content);
      return {
        content: `Wrote ${bytes} bytes (${lines} line${lines === 1 ? "" : "s"}) to ${resolved.displayPath}`,
        is_error: false,
      };
    } catch (err) {
      return { content: String(err), is_error: true };
    }
  },
};
