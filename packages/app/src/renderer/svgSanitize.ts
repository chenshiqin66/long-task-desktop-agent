/** String-only SVG sanitizer. No DOM, so Node tests can import it. */

export type SanitizeSvgResult = { ok: true; svg: string } | { ok: false; error: string };

const MAX_SVG_CHARS = 200_000;

const ALLOWED_TAGS = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "marker",
  "clippath",
  "mask",
  "lineargradient",
  "radialgradient",
  "stop",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "textpath",
  "title",
  "desc",
  "use",
  "image",
  "switch",
  "pattern",
  "view",
  "a",
  "filter",
  "feoffset",
  "fegaussianblur",
  "feblend",
  "fecolormatrix",
  "fecomponenttransfer",
  "fecomposite",
  "feconvolvematrix",
  "fediffuselighting",
  "fedisplacementmap",
  "feflood",
  "fefunca",
  "fefuncb",
  "fefuncg",
  "fefuncr",
  "feimage",
  "femerge",
  "femergenode",
  "femorphology",
  "fespecularlighting",
  "fespotlight",
  "fetile",
  "feturbulence",
  "fepointlight",
  "fedistantlight",
  "animatetransform",
  "animatemotion",
  "animate",
  "set",
]);

const URL_ATTRS = new Set(["href", "xlink:href", "src", "poster"]);

function tagNameOf(name: string): string {
  const raw = name.trim().toLowerCase();
  const colon = raw.lastIndexOf(":");
  return colon >= 0 ? raw.slice(colon + 1) : raw;
}

function isAllowedAttrName(name: string): boolean {
  const n = name.toLowerCase();
  if (n.startsWith("on")) return false;
  if (n.startsWith("xmlns:")) return /^xmlns:[a-z_][\w.-]*$/i.test(name);
  return /^[a-z_:][\w:.-]*$/i.test(name);
}

function sanitizeUrl(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (v.startsWith("#")) {
    return /^#[A-Za-z_][\w.-]*$/.test(v) ? v : null;
  }
  const lower = v.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("data:text") ||
    lower.includes("javascript:")
  ) {
    return null;
  }
  if (/^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(v)) return v;
  return null;
}

function sanitizeStyle(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  const lower = v.toLowerCase();
  if (
    lower.includes("url(") ||
    lower.includes("expression") ||
    lower.includes("behavior") ||
    lower.includes("javascript:") ||
    lower.includes("@import")
  ) {
    return null;
  }
  return v;
}

function sanitizeBegin(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (/^[0-9.smh;+\-\s]+$/i.test(v) || /^indefinite$/i.test(v)) return v;
  return null;
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function encodeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function parseAttrs(raw: string): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  const re = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const name = m[1] ?? "";
    const value = m[2] ?? m[3] ?? m[4] ?? "";
    if (name) out.push({ name, value });
  }
  return out;
}

function sanitizeAttrs(raw: string): string {
  const kept: string[] = [];
  for (const { name, value } of parseAttrs(raw)) {
    if (!isAllowedAttrName(name)) continue;
    const lower = name.toLowerCase();
    let next: string | null = value;
    if (URL_ATTRS.has(lower)) next = sanitizeUrl(value);
    else if (lower === "style") next = sanitizeStyle(value);
    else if (lower === "begin") next = sanitizeBegin(value);
    else if (/javascript:|vbscript:|data:text/i.test(value)) next = null;
    if (next == null) continue;
    kept.push(`${name}="${encodeAttr(next)}"`);
  }
  return kept.length ? ` ${kept.join(" ")}` : "";
}

/**
 * Parse an SVG document, drop executable tags and attributes, and return a
 * serialized svg element. The result is safe to insert via DOMParser + importNode.
 */
export function sanitizeSvg(source: string): SanitizeSvgResult {
  const raw = source.trim();
  if (!raw) return { ok: false, error: "缺少 SVG 内容。" };
  if (raw.length > MAX_SVG_CHARS) return { ok: false, error: "SVG 过大，无法安全绘制。" };
  const unescaped = raw.includes("&lt;svg") ? decodeBasicEntities(raw) : raw;
  const start = unescaped.search(/<svg\b/i);
  if (start < 0) return { ok: false, error: "没有找到 svg 根元素。" };
  let body = unescaped.slice(start);
  const end = body.search(/<\/svg\s*>/i);
  if (end < 0) return { ok: false, error: "SVG 标签不完整。" };
  const close = body.indexOf(">", end);
  body = close >= 0 ? body.slice(0, close + 1) : body.slice(0, end + 6);
  body = body.replace(/<!--[\s\S]*?-->/g, "");
  body = body.replace(/<\?[\s\S]*?\?>/g, "");
  body = body.replace(/<!DOCTYPE[\s\S]*?>/gi, "");
  body = body.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");

  const pieces: string[] = [];
  let skip = 0;
  const tagRe = /<(\/)?([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let sawSvg = false;
  while ((m = tagRe.exec(body))) {
    if (skip === 0) pieces.push(body.slice(last, m.index));
    const closing = Boolean(m[1]);
    const selfClose = Boolean(m[4]) || /\/\s*$/.test(m[3] ?? "");
    const tag = tagNameOf(m[2] ?? "");
    last = m.index + m[0].length;
    if (!closing && !selfClose && !ALLOWED_TAGS.has(tag)) {
      skip += 1;
      continue;
    }
    if (closing && !ALLOWED_TAGS.has(tag)) {
      if (skip > 0) skip -= 1;
      continue;
    }
    if (skip > 0) continue;
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (tag === "svg") sawSvg = true;
    if (closing) {
      pieces.push(`</${tag}>`);
      continue;
    }
    const attrs = sanitizeAttrs(m[3] ?? "");
    pieces.push(selfClose ? `<${tag}${attrs}/>` : `<${tag}${attrs}>`);
  }
  if (skip === 0) pieces.push(body.slice(last));
  const svg = pieces.join("").trim();
  if (!sawSvg || !/<svg\b/i.test(svg)) return { ok: false, error: "没有可用的 svg 根元素。" };
  if (/<script\b|javascript:/i.test(svg)) return { ok: false, error: "SVG 含有无法去掉的可执行内容。" };
  return { ok: true, svg };
}

