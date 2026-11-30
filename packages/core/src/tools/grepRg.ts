import { SEARCH_SKIP_DIRS } from "./glob.js";
import type { GrepHit } from "./grep.js";

export function buildRgArgs(input: {
  pattern: string;
  path: string;
  include?: string[];
  exclude?: string[];
  ignoreCase?: boolean;
  regex?: boolean;
  contextLines?: number;
}): string[] {
  const args = ["--line-number", "--no-heading", "--color", "never", "--max-filesize", "1M"];
  if (!input.regex) args.push("--fixed-strings");
  if (input.ignoreCase) args.push("--ignore-case");
  for (const pattern of input.include ?? []) args.push("-g", pattern);
  for (const dir of SEARCH_SKIP_DIRS) args.push("-g", `!${dir}/**`);
  for (const pattern of input.exclude ?? []) {
    args.push("-g", pattern.startsWith("!") ? pattern : `!${pattern}`);
  }
  if (input.contextLines && input.contextLines > 0) {
    args.push("--context", String(input.contextLines));
  }
  args.push("-e", input.pattern, input.path);
  return args;
}

export function parseRgOutput(stdout: string): { hits: GrepHit[]; context: string[] } {
  const hits: GrepHit[] = [];
  const context: string[] = [];
  const seen = new Set<string>();
  for (const raw of stdout.split(/\r?\n/)) {
    if (!raw || raw === "--") continue;
    const match = /^(.*?)([:-])(\d+)\2(.*)$/.exec(raw);
    if (!match) continue;
    const path = match[1]!.replace(/\\/g, "/").replace(/^\.\//, "");
    const line = Number(match[3]);
    const text = match[4]!;
    if (match[2] === ":") {
      const key = `${path}:${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({ path, line, text });
    } else {
      context.push(`${path}-${line}-${text}`);
    }
  }
  return { hits, context };
}
