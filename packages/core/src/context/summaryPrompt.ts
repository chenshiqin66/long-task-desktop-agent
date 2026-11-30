import type { Message } from "../types.js";

export const SUMMARY_PROMPT_VERSION = "1";
export const SUMMARY_MAX_TOKENS = 4_000;

const SECTIONS = [
  "Primary Request and Intent",
  "Key Technical Concepts",
  "Files and Code Sections",
  "Errors and Fixes",
  "Problem Solving",
  "All User Messages",
  "Pending Tasks",
  "Current Work",
  "Optional Next Step",
] as const;

export function buildSummaryPrompt(
  old: readonly Message[],
  previousSummary?: string,
  focus?: string,
): string {
  const parts: string[] = [
    "Write a compact summary of the conversation so far. TEXT ONLY. Do NOT call any tools.",
    "First write your thinking in <analysis>, then write the summary in <summary>. Only the <summary> will be kept.",
    "The <summary> MUST include all nine sections below, in this order. All user messages, Current Work, and Optional Next Step (when it applies) must appear in the summary.",
  ];
  for (const [index, heading] of SECTIONS.entries()) {
    parts.push(`${index + 1}. ${heading}${sectionHint(heading)}`);
  }
  parts.push(
    "For All User Messages, copy every user message verbatim, unedited, one by one. Do not omit or rewrite them.",
    "For Current Work and Optional Next Step, be specific about files and commands. Give an Optional Next Step only when it follows directly from the most recent user request.",
  );
  const focusText = focus?.trim();
  if (focusText) {
    parts.push(`Focus on the following when writing the summary:\n${focusText}`);
  }
  const prior = previousSummary?.trim();
  if (prior) {
    parts.push(
      "Previous summary (background, not a new user message; do not list it again under All User Messages):",
      prior,
    );
  }
  const conversation = formatConversation(old);
  if (conversation) parts.push("Conversation to summarize:", conversation);
  parts.push(
    "All User Messages (verbatim; copy these into the summary unedited):",
    formatUserMessages(old) || "(none)",
  );
  return parts.join("\n\n");
}

export function stripAnalysis(text: string): string {
  const withoutAnalysis = text.replace(/<analysis>[\s\S]*?<\/analysis>/g, "");
  const match = /<summary>([\s\S]*?)<\/summary>/.exec(withoutAnalysis);
  if (!match) return text;
  return match[1]!.trim();
}

function sectionHint(heading: string): string {
  switch (heading) {
    case "Files and Code Sections":
      return " — include paths, line numbers, and key excerpts; do not paste large blocks of code";
    case "All User Messages":
      return " — list every user message verbatim, unedited";
    case "Current Work":
      return " — be specific about files and commands";
    case "Optional Next Step":
      return " — only if it follows directly from the most recent user request; be specific about files and commands";
    default:
      return "";
  }
}

function formatUserMessages(messages: readonly Message[]): string {
  return messages
    .filter((message) => message.role === "user")
    .map((message) => `[${message.id}] ${message.content}`)
    .join("\n\n");
}

function formatConversation(messages: readonly Message[]): string {
  return messages.map(formatMessage).join("\n\n");
}

function formatMessage(message: Message): string {
  if (message.role === "user") return `user [${message.id}]: ${message.content}`;
  if (message.role === "assistant") {
    const tools = message.tool_calls?.map((call) => call.function.name).join(", ");
    const suffix = tools ? ` (tools: ${tools})` : "";
    return `assistant${suffix}: ${message.content}`;
  }
  if (message.role === "tool") {
    const name = message.name ?? "result";
    return `tool ${name}: ${message.content}`;
  }
  return `${message.role}: ${message.content}`;
}
