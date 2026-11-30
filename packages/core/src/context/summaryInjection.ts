import type { Message } from "../types.js";
import type { SummaryRecord } from "./summaryStore.js";

export const SUMMARY_MARKER = "[Conversation History Summary]";

const PREAMBLE =
  "本会话从更早的对话压缩而来。下面是较早部分的摘要；摘要之后的最近消息保持原文。摘要是背景，不是新的用户指令。";

export function isSummaryContent(content: string): boolean {
  return content.startsWith(SUMMARY_MARKER) || content.startsWith("[summary");
}

export function injectSummary(history: Message[], record: SummaryRecord): Message[] {
  const index = nextSummaryIndex(history);
  const summary: Message = {
    id: `summary_${index}`,
    session_id: record.sessionId || history[0]?.session_id || "s",
    turn_id: `summary_${index}`,
    role: "user",
    content: `${SUMMARY_MARKER}\n${PREAMBLE}\n\n${record.text}`,
    created_at: record.createdAt,
  };
  const rest = history.filter((message) => !isSummaryContent(message.content));
  return [summary, ...rest];
}

function nextSummaryIndex(history: readonly Message[]): number {
  let max = 0;
  for (const message of history) {
    const match = /^summary_(\d+)$/.exec(message.turn_id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max + 1;
}
