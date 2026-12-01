import { readdir, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { createPathPolicy, type PathPolicy } from "../pathPolicy.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";
import {
  GLOB_RECEIPT_MAX_ENTRIES,
  listingReceipt,
  persistToolArtifact,
  previewItems,
} from "./toolReceipt.js";

export { GLOB_RECEIPT_MAX_ENTRIES } from "./toolReceipt.js";

export const GLOB_TOOL_NAME = "glob";

export const SEARCH_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".agent",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  "vendor",
  "__pycache__",
  ".venv",
  "venv",
]);

const DEFAULT_MAX_RESULTS = 100;
const MAX_RESULTS_CAP = 500;

function policyOf(ctx: ToolContext): PathPolicy {
  return (
    ctx.pathPolicy ??
    createPathPolicy({
      workspacePath: ctx.workspacePath,
      additionalRoots: ctx.additionalRoots?.map((path) => ({ path })),
    })
  );
}

function expandBraces(pattern: string): string[] {
  const match = /\{([^{}]+)\}/.exec(pattern);
  if (!match || match.index === undefined) return [pattern];
  const out: string[] = [];
  for (const part of match[1]!.split(",")) {
    const next = pattern.slice(0, match.index) + part + pattern.slice(match.index + match[0].length);
    out.push(...expandBraces(next));
  }
  return out;
}

function globToRegexSource(pattern: string): string {
  let i = 0;
  let out = "^";
  while (i < pattern.length) {
    if (pattern.startsWith("**/", i)) {
      out += "(?:.*/)?";
      i += 3;
      continue;
    }
    if (pattern.startsWith("**", i)) {
      out += ".*";
      i += 2;
      continue;
    }
    const ch = pattern[i]!;
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else if (".+^$()|[]\\".includes(ch)) out += `\\${ch}`;
    else out += ch;
    i += 1;
  }
  return `${out}$`;
}

export function matchGlob(pattern: string, relativePath: string): boolean {
  const path = relativePath.replace(/\\/g, "/");
  return expandBraces(pattern).some((item) => new RegExp(globToRegexSource(item)).test(path));
}

function matchesPattern(pattern: string, relativePath: string): boolean {
  const path = relativePath.replace(/\\/g, "/");
  if (!pattern.includes("/")) {
    const base = path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;
    return matchGlob(pattern, base);
  }
  return matchGlob(pattern, path);
}

function clampMaxResults(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_MAX_RESULTS;
  return Math.max(0, Math.min(MAX_RESULTS_CAP, Math.floor(value)));
}

function toPosixRelative(root: string, abs: string): string {
  const rel = relative(root, abs).split(sep).join("/");
  return rel === "" ? "." : rel;
}

export const globTool: Tool = {
  definition: {
    name: GLOB_TOOL_NAME,
    description:
      "Find files by glob pattern under a workspace or additional root. A pattern without a slash matches any depth by basename; a pattern with a slash matches that relative path (* does not cross /). Skip ignored directories such as node_modules. Returns matches directly when there are at most 20 paths; otherwise returns a receipt with the count, the workspace-relative path of the saved listing, and a preview of the first 20 paths, which you can read with offset and limit. Default collection cap 100 results, at most 500.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory to search. Defaults to the workspace root." },
        pattern: { type: "string", description: "Glob pattern, for example *.ts or src/**/*.ts." },
        max_results: { type: "number", description: "Maximum paths to return. Default 100, cap 500." },
        offset: { type: "number", description: "Skip this many sorted matches. Default 0." },
        include_dirs: { type: "boolean", description: "Include directories, with a trailing slash. Default false." },
      },
      required: ["pattern"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const pattern = typeof args.pattern === "string" ? args.pattern : "";
    if (!pattern) return { content: "Missing pattern", is_error: true };
    const pathArg = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
    const includeDirs = args.include_dirs === true;
    const maxResults = clampMaxResults(args.max_results);
    const offset =
      typeof args.offset === "number" && Number.isFinite(args.offset) ? Math.max(0, Math.floor(args.offset)) : 0;

    const policy = policyOf(ctx);
    const start = await policy.resolveExisting(pathArg);
    if ("error" in start) return { content: start.error, is_error: true };

    const hits: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      if (ctx.signal?.aborted) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (ctx.signal?.aborted) return;
        if (entry.isDirectory() && SEARCH_SKIP_DIRS.has(entry.name)) continue;
        const abs = resolve(dir, entry.name);
        const rel = toPosixRelative(start.root.path, abs);
        if (rel.startsWith("..")) continue;
        if (entry.isDirectory()) {
          if (includeDirs && matchesPattern(pattern, rel)) hits.push(`${rel}/`);
          await walk(abs);
          continue;
        }
        if (entry.isFile() && matchesPattern(pattern, rel)) hits.push(rel);
      }
    };

    const info = await stat(start.real);
    if (info.isFile()) {
      const rel = toPosixRelative(start.root.path, start.real);
      if (matchesPattern(pattern, rel)) hits.push(rel);
    } else {
      await walk(start.real);
    }

    hits.sort((a, b) => a.localeCompare(b));
    const sliced = hits.slice(offset);
    const shown = sliced.slice(0, maxResults);
    if (shown.length > GLOB_RECEIPT_MAX_ENTRIES || hits.length > GLOB_RECEIPT_MAX_ENTRIES) {
      const dump = await persistToolArtifact(ctx, "glob", hits.join("\n"));
      const note = listingReceipt(hits.length, dump);
      const { preview } = previewItems(shown, GLOB_RECEIPT_MAX_ENTRIES);
      return { content: preview ? `${note}\n${preview}` : note, is_error: false };
    }
    const truncated = sliced.length > shown.length;
    let content = shown.join("\n");
    if (truncated) {
      content = `${content}${content ? "\n" : ""}... truncated; narrow pattern or path`;
    }
    return { content, is_error: false };
  },
};
