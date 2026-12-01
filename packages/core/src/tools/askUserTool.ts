import type { Tool, ToolResult } from "./types.js";

export const ASK_USER_TOOL_NAME = "ask_user";

/** ToolHost must throw this instead of storing a fake tool result. */
export const ASK_USER_NOT_LOCAL =
  "ask_user is not a local command. The runtime must suspend the turn until the user answers.";

/** Combined length of the question and every option, excluding JSON punctuation. */
export const ASK_USER_TEXT_MAX = 300;
/** Hard cap on the raw arguments string, applied before JSON.parse. */
export const ASK_USER_RAW_ARGS_MAX = 2048;
/** Short error when arguments are invalid, oversize, or over the text cap. */
export const ASK_USER_DISCARD_HINT = "参数已丢弃，请用不超过 300 字重新提问";

const OPTIONS_MAX = 6;

export interface AskUserCall {
  question: string;
  options: string[];
}

const KEYS_SHOWN_MAX = 8;

/**
 * Says what the model actually sent, so it can fix the call on the next try
 * instead of guessing which key name was wrong.
 */
function missingQuestionError(args: object): string {
  if ("question" in args) return "ask_user requires a non-empty question";
  const keys = Object.keys(args);
  if (!keys.length) return "ask_user requires a question (received no arguments)";
  const shown = keys.slice(0, KEYS_SHOWN_MAX).map((key) => key.slice(0, 40));
  const more = keys.length > KEYS_SHOWN_MAX ? `, and ${keys.length - KEYS_SHOWN_MAX} more` : "";
  return `ask_user requires a question (received keys: ${shown.join(", ")}${more})`;
}

function textTotal(question: string, options: string[]): number {
  return question.length + options.reduce((sum, item) => sum + item.length, 0);
}

export function parseAskUserArgs(
  raw: unknown,
): { ok: true; call: AskUserCall } | { ok: false; error: string } {
  if (typeof raw === "string" && raw.length > ASK_USER_RAW_ARGS_MAX) {
    return {
      ok: false,
      error: `ask_user arguments are too long (${raw.length} chars; max ${ASK_USER_RAW_ARGS_MAX}). ${ASK_USER_DISCARD_HINT}`,
    };
  }

  let args: { question?: unknown; options?: unknown };
  if (typeof raw === "string") {
    try {
      args = raw ? (JSON.parse(raw) as { question?: unknown; options?: unknown }) : {};
    } catch {
      return { ok: false, error: `ask_user arguments are invalid. ${ASK_USER_DISCARD_HINT}` };
    }
  } else if (raw && typeof raw === "object") {
    args = raw as { question?: unknown; options?: unknown };
  } else {
    args = {};
  }

  const question = String(args.question ?? "").trim();
  if (!question) return { ok: false, error: missingQuestionError(args) };
  const options = Array.isArray(args.options)
    ? args.options
        .map((item) => String(item ?? "").trim())
        .filter(Boolean)
        .slice(0, OPTIONS_MAX)
    : [];
  const total = textTotal(question, options);
  if (total > ASK_USER_TEXT_MAX) {
    return {
      ok: false,
      error: `ask_user question and options must be at most ${ASK_USER_TEXT_MAX} characters in total (got ${total}). ${ASK_USER_DISCARD_HINT}`,
    };
  }
  return {
    ok: true,
    call: { question, options },
  };
}


export function shouldDiscardAskUserArguments(raw: string): boolean {
  if (raw.length > ASK_USER_RAW_ARGS_MAX) return true;
  try {
    JSON.parse(raw || "{}");
  } catch {
    return true;
  }
  const parsed = parseAskUserArgs(raw);
  return !parsed.ok && parsed.error.includes(ASK_USER_DISCARD_HINT);
}

/** Replace oversized or invalid ask_user arguments with a short note for storage. */
export function askUserArgumentsForStorage(raw: string): string {
  if (!shouldDiscardAskUserArguments(raw)) return raw;
  return JSON.stringify({ note: ASK_USER_DISCARD_HINT });
}

export function storedToolCallArguments(name: string, raw: string | undefined): string {
  const text = raw ?? "";
  if (name !== ASK_USER_TOOL_NAME) return text;
  return askUserArgumentsForStorage(text);
}

export function storedToolCalls<T extends { function: { name: string; arguments: string } }>(
  calls: T[] | undefined,
): T[] | undefined {
  if (!calls?.length) return calls;
  return calls.map((tc) => {
    const args = storedToolCallArguments(tc.function.name, tc.function.arguments);
    if (args === tc.function.arguments) return tc;
    return { ...tc, function: { ...tc.function, arguments: args } };
  });
}


export const askUserTool: Tool = {
  definition: {
    name: ASK_USER_TOOL_NAME,
    description:
      "Ask the user one question and wait. Use this when a decision, preference, or missing fact blocks the current task. The question and all options together must stay under 300 characters. The answer comes back as this tool's result in the same turn. It is not a new user message: use it and continue, and do not reply to it as if they had asked you something. Do not only print the question. Do not call other tools in the same response. options, if any, are a few complete answers in the user's voice (their decision or fact). Never put your own instruction, suggestion, or request in an option, such as '告诉我…' or '我去改…'. The chosen string is returned unchanged. Leave options empty when they must type an open fact you do not already know, such as a path or a name.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "One clear question for the user. This is your question, not one of the answers. Question plus options must total at most 300 characters." },
        options: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional. Each item is a complete answer the user might choose, written as their intent. Not your suggestion and not a prompt for them to send you. Omit when the answer is an open fact. Question plus all options must total at most 300 characters.",
        },
      },
      required: ["question"],
    },
  },
  async execute(): Promise<ToolResult> {
    throw new Error(ASK_USER_NOT_LOCAL);
  },
};
