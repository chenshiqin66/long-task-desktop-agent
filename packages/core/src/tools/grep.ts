import { execFile, type ExecFileException } from "node:child_process";
import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { estimateTextTokens } from "../context/tokenBudget.js";
import { createPathPolicy, type PathPolicy } from "../pathPolicy.js";
import { isPathInside } from "../pathSandbox.js";
import { matchGlob, SEARCH_SKIP_DIRS } from "./glob.js";
import { buildRgArgs, parseRgOutput } from "./grepRg.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";

export const GREP_TOOL_NAME = "grep";
export const GREP_RESULT_MAX_TOKENS = 6_000;

export interface GrepHit {
  path: string;
  line: number;
  text: string;
}

const MAX_RESULTS_CAP = 200;
const MAX_REGEX_LENGTH = 200;
const MAX_LINE_CHARS = 500;
const MAX_FILE_BYTES = 1024 * 1024;
const SNIFF_BYTES = 8 * 1024;
const MAX_CONTEXT = 5;
const TOKEN_TRUNCATE_HINT = "... truncated; use offset or narrow pattern";
const MORE_MATCHES_HINT = "... more matches exist";

function policyOf(ctx: ToolContext): PathPolicy {
  return (
    ctx.pathPolicy ??
    createPathPolicy({
      workspacePath: ctx.workspacePath,
      additionalRoots: ctx.additionalRoots?.map((path) => ({ path })),
    })
  );
}

function toPosixRelative(root: string, abs: string): string {
  const rel = relative(root, abs).split(sep).join("/");
  return rel === "" ? "." : rel;
}

function matchesGlobPattern(pattern: string, relativePath: string): boolean {
  const path = relativePath.replace(/\\/g, "/");
  if (!pattern.includes("/")) {
    const base = path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : path;
    return matchGlob(pattern, base);
  }
  return matchGlob(pattern, path);
}

function asStringList(value: unknown): string[] {
  if (typeof value === "string" && value) return [value];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return [];
}

function clampMaxResults(value: unknown, ctx: ToolContext): number {
  const hard = Math.max(0, Math.min(MAX_RESULTS_CAP, Math.floor(ctx.maxSearchResults)));
  if (typeof value !== "number" || !Number.isFinite(value)) return hard;
  return Math.max(0, Math.min(hard, Math.floor(value)));
}

function clampContext(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_CONTEXT, Math.floor(value)));
}

function clipLine(text: string): string {
  return text.length <= MAX_LINE_CHARS ? text : text.slice(0, MAX_LINE_CHARS);
}

function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function compileMatcher(
  pattern: string,
  regex: boolean,
  ignoreCase: boolean,
): { test(line: string): boolean } | { error: string } {
  if (regex) {
    if (pattern.length > MAX_REGEX_LENGTH) return { error: "Regex pattern is too long" };
    try {
      const re = new RegExp(pattern, ignoreCase ? "i" : "");
      return {
        test(line: string) {
          re.lastIndex = 0;
          return re.test(line);
        },
      };
    } catch {
      return { error: `Invalid regex: ${pattern}` };
    }
  }
  if (ignoreCase) {
    const needle = pattern.toLowerCase();
    return { test: (line) => line.toLowerCase().includes(needle) };
  }
  return { test: (line) => line.includes(pattern) };
}

async function isSkippedFile(abs: string, size: number): Promise<boolean> {
  if (size > MAX_FILE_BYTES) return true;
  const handle = await open(abs, "r");
  try {
    const length = Math.min(SNIFF_BYTES, size);
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } finally {
    await handle.close();
  }
}

interface Block {
  path: string;
  start: number;
  end: number;
  hits: Set<number>;
}

function mergeBlocks(hits: GrepHit[], context: number, fileLines: Map<string, string[]>): Block[] {
  const merged: Block[] = [];
  for (const hit of hits) {
    const lines = fileLines.get(hit.path) ?? [];
    const start = Math.max(1, hit.line - context);
    const end = Math.min(lines.length, hit.line + context);
    const last = merged[merged.length - 1];
    if (last && last.path === hit.path && start <= last.end + 1) {
      last.start = Math.min(last.start, start);
      last.end = Math.max(last.end, end);
      last.hits.add(hit.line);
    } else {
      merged.push({ path: hit.path, start, end, hits: new Set([hit.line]) });
    }
  }
  return merged;
}

function renderBlocks(blocks: Block[], fileLines: Map<string, string[]>): string[] {
  const out: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    if (i > 0) out.push("--");
    const block = blocks[i]!;
    const lines = fileLines.get(block.path) ?? [];
    for (let n = block.start; n <= block.end; n++) {
      const text = clipLine(lines[n - 1] ?? "");
      const sep = block.hits.has(n) ? ":" : "-";
      out.push(`${block.path}${sep}${n}${sep}${text}`);
    }
  }
  return out;
}

function truncateCompleteBlocks(lines: string[], maxTokens: number): { lines: string[]; truncated: boolean } {
  const groups: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line === "--") {
      groups.push(current);
      current = [];
    } else {
      current.push(line);
    }
  }
  groups.push(current);

  const kept: string[] = [];
  for (let i = 0; i < groups.length; i++) {
    const chunk = i === 0 ? groups[i]! : ["--", ...groups[i]!];
    const candidate = [...kept, ...chunk].join("\n");
    if (estimateTextTokens(candidate) > maxTokens) {
      return { lines: kept, truncated: true };
    }
    kept.push(...chunk);
  }
  return { lines: kept, truncated: false };
}


let rgVersionCheck: Promise<boolean> | undefined;

function detectRg(): Promise<boolean> {
  rgVersionCheck ??= new Promise((resolve) => {
    execFile("rg", ["--version"], { encoding: "utf8", timeout: 3000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
  return rgVersionCheck;
}

function runRg(args: string[], cwd: string, opts: { signal?: AbortSignal; timeoutMs?: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "rg",
      args,
      {
        cwd,
        encoding: "utf8",
        timeout: opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : 30_000,
        windowsHide: true,
        signal: opts.signal,
      },
      (err, stdout) => {
        if (!err) {
          resolve(stdout);
          return;
        }
        const code = (err as ExecFileException).code;
        if (code === 1) {
          resolve(stdout ?? "");
          return;
        }
        reject(err);
      },
    );
  });
}

function remapRgPath(rgPath: string, dirDisplay: string, fileDisplay?: string): string {
  if (fileDisplay) return fileDisplay;
  const cleaned = rgPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || cleaned === ".") return dirDisplay === "." ? "." : dirDisplay;
  if (!dirDisplay || dirDisplay === ".") return cleaned;
  return `${dirDisplay}/${cleaned}`;
}

function parseContextLine(line: string): GrepHit | undefined {
  const match = /^(.*)-(\d+)-(.*)$/.exec(line);
  if (!match) return undefined;
  return { path: match[1]!, line: Number(match[2]), text: match[3]! };
}

async function collectHitsWithRg(input: {
  pattern: string;
  path: string;
  include?: string[];
  exclude?: string[];
  ignoreCase?: boolean;
  regex?: boolean;
  contextLines?: number;
  searchRoot: string;
  dirDisplay: string;
  fileDisplay?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ hits: GrepHit[]; fileLines: Map<string, string[]> }> {
  const stdout = await runRg(
    buildRgArgs({
      pattern: input.pattern,
      path: input.path,
      include: input.include,
      exclude: input.exclude,
      ignoreCase: input.ignoreCase,
      regex: input.regex,
      contextLines: input.contextLines,
    }),
    input.searchRoot,
    { signal: input.signal, timeoutMs: input.timeoutMs },
  );
  const parsed = parseRgOutput(stdout);
  const hits: GrepHit[] = [];
  const fileLines = new Map<string, string[]>();
  const setLine = (path: string, line: number, text: string) => {
    let lines = fileLines.get(path);
    if (!lines) {
      lines = [];
      fileLines.set(path, lines);
    }
    lines[line - 1] = text;
  };
  for (const hit of parsed.hits) {
    const path = remapRgPath(hit.path, input.dirDisplay, input.fileDisplay);
    hits.push({ path, line: hit.line, text: hit.text });
    setLine(path, hit.line, hit.text);
  }
  for (const raw of parsed.context) {
    const item = parseContextLine(raw);
    if (!item) continue;
    const path = remapRgPath(item.path, input.dirDisplay, input.fileDisplay);
    setLine(path, item.line, item.text);
  }
  return { hits, fileLines };
}

export const grepTool: Tool = {
  definition: {
    name: GREP_TOOL_NAME,
    description:
      "Search file contents under a workspace or additional root and return path:line hits. Default is literal, case-sensitive match. Optional regex, context lines, include/exclude globs, and offset pagination. Skip ignored directories, binaries, and files larger than 1MB.",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Literal text to find, or a regex when regex is true." },
        path: { type: "string", description: "Directory or file to search. Defaults to the workspace root." },
        include: { description: "Only search paths matching these globs, relative to the search root." },
        exclude: { description: "Skip paths matching these globs, relative to the search root." },
        ignore_case: { type: "boolean", description: "Case-insensitive search. Default false." },
        regex: { type: "boolean", description: "Treat pattern as a regular expression. Default false." },
        context_lines: { type: "number", description: "Context lines around each hit, 0-5. Default 0." },
        max_results: { type: "number", description: "Maximum hits to return. Default is the context limit, cap 200." },
        offset: { type: "number", description: "Skip this many sorted hits. Default 0." },
        output_mode: {
          type: "string",
          description: "content, files_with_matches, or count. Default content.",
        },
      },
      required: ["pattern"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const pattern = typeof args.pattern === "string" ? args.pattern : "";
    if (!pattern) return { content: "Missing pattern", is_error: true };
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };

    const matcher = compileMatcher(pattern, args.regex === true, args.ignore_case === true);
    if ("error" in matcher) return { content: matcher.error, is_error: true };

    const pathArg = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
    const include = asStringList(args.include);
    const exclude = asStringList(args.exclude);
    const contextLines = clampContext(args.context_lines);
    const maxResults = clampMaxResults(args.max_results, ctx);
    const offset =
      typeof args.offset === "number" && Number.isFinite(args.offset) ? Math.max(0, Math.floor(args.offset)) : 0;
    const outputMode =
      args.output_mode === "files_with_matches" || args.output_mode === "count" ? args.output_mode : "content";

    const policy = policyOf(ctx);
    const start = await policy.resolveExisting(pathArg);
    if ("error" in start) return { content: start.error, is_error: true };

    const startInfo = await stat(start.real);
    const searchRoot = startInfo.isFile() ? dirname(start.real) : start.real;
    let hits: GrepHit[] = [];
    const seen = new Set<string>();
    let fileLines = new Map<string, string[]>();
    let usedRg = false;
    if (await detectRg()) {
      try {
        const collected = await collectHitsWithRg({
          pattern,
          path: startInfo.isFile() ? basename(start.real) : ".",
          include,
          exclude,
          ignoreCase: args.ignore_case === true,
          regex: args.regex === true,
          contextLines,
          searchRoot,
          dirDisplay: toPosixRelative(start.root.path, searchRoot),
          fileDisplay: startInfo.isFile() ? toPosixRelative(start.root.path, start.real) : undefined,
          signal: ctx.signal,
          timeoutMs: ctx.bashTimeoutMs,
        });
        hits = collected.hits;
        fileLines = collected.fileLines;
        usedRg = true;
      } catch {
        usedRg = false;
      }
    }

    const considerFile = async (abs: string): Promise<void> => {
      if (ctx.signal?.aborted) return;
      let real: string;
      let info;
      try {
        real = await realpath(abs);
        info = await stat(real);
      } catch {
        return;
      }
      if (!info.isFile() || !isPathInside(start.root.path, real)) return;
      const fromSearch = toPosixRelative(searchRoot, real);
      if (fromSearch.startsWith("..")) return;
      if (include.length > 0 && !include.some((item) => matchesGlobPattern(item, fromSearch))) return;
      if (exclude.some((item) => matchesGlobPattern(item, fromSearch))) return;
      if (await isSkippedFile(real, info.size)) return;
      const text = await readFile(real, "utf8");
      const lines = splitLines(text);
      const display = toPosixRelative(start.root.path, real);
      let matched = false;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!matcher.test(line)) continue;
        const key = `${display}:${i + 1}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ path: display, line: i + 1, text: line });
        matched = true;
      }
      if (matched) fileLines.set(display, lines);
    };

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
        if (SEARCH_SKIP_DIRS.has(entry.name)) continue;
        const abs = resolve(dir, entry.name);
        let real: string;
        let info;
        try {
          real = await realpath(abs);
          info = await stat(real);
        } catch {
          continue;
        }
        if (!isPathInside(start.root.path, real)) continue;
        if (info.isDirectory()) {
          await walk(abs);
          continue;
        }
        if (info.isFile()) await considerFile(abs);
      }
    };

    if (!usedRg) {
      if (startInfo.isFile()) await considerFile(start.real);
      else await walk(start.real);
    }

    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };

    hits.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);

    if (outputMode === "files_with_matches" || outputMode === "count") {
      const counts = new Map<string, number>();
      for (const hit of hits) counts.set(hit.path, (counts.get(hit.path) ?? 0) + 1);
      const files = [...counts.keys()].sort((a, b) => a.localeCompare(b));
      const sliced = files.slice(offset);
      const shown = sliced.slice(0, maxResults);
      const more = sliced.length > shown.length;
      const lines =
        outputMode === "count" ? shown.map((path) => `${path}:${counts.get(path) ?? 0}`) : shown;
      const truncated = truncateCompleteBlocks(lines, GREP_RESULT_MAX_TOKENS);
      const out = [...truncated.lines];
      if (truncated.truncated) out.push(TOKEN_TRUNCATE_HINT);
      if (more || truncated.truncated) out.push(MORE_MATCHES_HINT);
      return { content: out.join("\n"), is_error: false };
    }

    const sliced = hits.slice(offset);
    const shown = sliced.slice(0, maxResults);
    const more = sliced.length > shown.length;
    const blocks = mergeBlocks(shown, contextLines, fileLines);
    const rendered = renderBlocks(blocks, fileLines);
    const truncated = truncateCompleteBlocks(rendered, GREP_RESULT_MAX_TOKENS);
    const out = [...truncated.lines];
    if (truncated.truncated) out.push(TOKEN_TRUNCATE_HINT);
    if (more || truncated.truncated) out.push(MORE_MATCHES_HINT);
    return { content: out.join("\n"), is_error: false };
  },
};
