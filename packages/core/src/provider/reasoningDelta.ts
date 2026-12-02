/** Pull reasoning / thinking text out of a stream delta or a final message object. */

const FIELD_ORDER = ["reasoning_content", "reasoning", "thinking"] as const;

function textFromValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textFromValue).join("");
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.text === "string") return rec.text;
    if (typeof rec.content === "string") return rec.content;
  }
  return "";
}

/** First non-empty reasoning field on a delta or message. Empty input yields "". */
export function reasoningTextFromDelta(source: unknown): string {
  if (!source || typeof source !== "object") return "";
  const rec = source as Record<string, unknown>;
  for (const key of FIELD_ORDER) {
    if (!(key in rec) || rec[key] == null) continue;
    const text = textFromValue(rec[key]);
    if (text) return text;
  }
  return "";
}
