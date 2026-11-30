export const OMITTED_RESULT_MAX = 600;

const ELLIPSIS = "…";

export function buildOmittedResult(opts: {
  name: string;
  detail: string;
  chars: number;
  content: string;
  note: string;
  args?: Record<string, unknown>;
}): string {
  const inside = opts.detail ? `${opts.detail}，${opts.chars} 字` : `${opts.chars} 字`;
  const header = `此前 ${opts.name} 的结果已省略（${inside}）。${opts.note}`;
  if (header.length >= OMITTED_RESULT_MAX) return clamp(header, OMITTED_RESULT_MAX);
  const extract = summarizeToolBody(opts.name, opts.content, opts.args);
  if (!extract) return header;
  const room = OMITTED_RESULT_MAX - header.length - 1;
  if (room <= 0) return header;
  return `${header}\n${clamp(extract, room)}`;
}

export function summarizeToolBody(
  name: string,
  content: string,
  args?: Record<string, unknown>,
): string {
  if (name === "grep" || name === "keyword_search") return summarizeSearch(content, args);
  if (name === "shell" || name === "powershell" || name === "bash") return summarizeShell(content, args);
  if (name === "web_search") return summarizeSearchQuery(content, args, "query");
  if (name === "list" || name === "list_dir") return summarizeListing(content, args);
  if (name === "memory_read") return summarizePreview(content, "开头");
  return summarizeRead(content);
}

function summarizeRead(content: string): string {
  const bullets: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const item = squeeze(raw);
    if (!item || item.length < 2) return;
    const key = item.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    bullets.push(`- ${item}`);
  };
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (isSignatureLine(trimmed) || isSectionComment(trimmed)) push(trimmed);
    if (bullets.length >= 8) break;
  }
  if (bullets.length === 0) {
    const preview = firstPreview(content);
    if (preview) push(`开头：${preview}`);
  }
  return bullets.join("\n");
}

function summarizeSearch(content: string, args?: Record<string, unknown>): string {
  const lines: string[] = [];
  const queries = collectQueries(args);
  if (queries.length) lines.push(`查询：${queries.join("、")}`);
  const paths: string[] = [];
  const seen = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const hit = /^([^:\n]+):(\d+):/.exec(line.trim());
    const path = hit?.[1]?.trim();
    if (!path || seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
    if (paths.length >= 8) break;
  }
  if (paths.length) lines.push(`命中路径：${paths.join("、")}`);
  else if (/no matches/i.test(content)) lines.push("无命中");
  else {
    const preview = firstPreview(content);
    if (preview) lines.push(`开头：${preview}`);
  }
  return lines.join("\n");
}

function summarizeSearchQuery(content: string, args?: Record<string, unknown>, key = "query"): string {
  const lines: string[] = [];
  const query = argString(args, key);
  if (query) lines.push(`查询：${query}`);
  const preview = firstPreview(content);
  if (preview) lines.push(`要点：${preview}`);
  return lines.join("\n");
}

function summarizeShell(content: string, args?: Record<string, unknown>): string {
  const lines: string[] = [];
  const command = argString(args, "command") || argString(args, "cmd");
  if (command) lines.push(`命令：${squeeze(command)}`);
  const tail = lastNonEmptyLines(content, 6);
  if (tail.length) {
    lines.push("结尾：");
    for (const line of tail) lines.push(squeeze(line));
  } else {
    const preview = firstPreview(content);
    if (preview) lines.push(`开头：${preview}`);
  }
  return lines.join("\n");
}

function summarizeListing(content: string, args?: Record<string, unknown>): string {
  const names = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const lines: string[] = [];
  const path = argString(args, "path");
  if (path) lines.push(`目录：${path}`);
  lines.push(`条目 ${names.length} 个`);
  if (names.length) lines.push(`开头：${names.slice(0, 6).map(squeeze).join("、")}`);
  return lines.join("\n");
}

function summarizePreview(content: string, label: string): string {
  const preview = firstPreview(content);
  return preview ? `${label}：${preview}` : "";
}

function isSignatureLine(line: string): boolean {
  if (line.length > 240) return false;
  return (
    /^#{1,3}\s+\S/.test(line) ||
    /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var)\s+\S/.test(line) ||
    /^(?:pub(?:lic)?\s+)?(?:async\s+)?(?:fn|def|struct|impl|class|interface|type|enum)\s+\S/.test(line) ||
    /^(?:function|Function)\s+\S/.test(line) ||
    /^param\s*\(/.test(line) ||
    /^\w[\w.-]*\s*\(\)\s*\{/.test(line)
  );
}

function isSectionComment(line: string): boolean {
  if (line.length > 200) return false;
  return /^(?:\/\/|#)\s+[\w\u4e00-\u9fff][^\n]{7,}$/.test(line) || /^\/\*\*?\s*\S/.test(line);
}

function collectQueries(args?: Record<string, unknown>): string[] {
  if (!args) return [];
  const found: string[] = [];
  const push = (value: unknown) => {
    if (typeof value !== "string") return;
    const term = value.trim();
    if (term && !found.includes(term)) found.push(term);
  };
  const from = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) push(item);
      return;
    }
    push(value);
  };
  from(args.queries);
  from(args.query);
  from(args.pattern);
  return found;
}

function argString(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function firstPreview(content: string): string {
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed) return squeeze(trimmed);
  }
  return "";
}

function lastNonEmptyLines(content: string, max: number): string[] {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(-max);
}

function squeeze(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clamp(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= ELLIPSIS.length) return text.slice(0, max);
  return text.slice(0, max - ELLIPSIS.length) + ELLIPSIS;
}
