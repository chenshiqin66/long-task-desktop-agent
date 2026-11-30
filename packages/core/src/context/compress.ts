import type { Message } from "../types.js";
import { messageTokenCost } from "./tokenBudget.js";
import { readTargetFromArguments } from "./readTarget.js";
import type { RetentionSink } from "./assemble.js";
import { isSummaryContent } from "./summaryInjection.js";

export function countUserTurns(messages: Message[]): number {
  const ids = new Set<string>();
  for (const m of messages) {
    if (m.role === "user" && !isSummaryContent(m.content)) ids.add(m.turn_id);
  }
  return ids.size;
}

/**
 * Drop oldest material until `limit` tokens. Never slice a message body: a
 * chopped file looks like the real file. Protected ids (the latest tool batch)
 * and the earliest real user message stay even when they alone exceed the limit.
 */
function fitTokenLimit(
  messages: Message[],
  limit: number,
  protectIds: ReadonlySet<string>,
  retention?: RetentionSink,
): Message[] {
  let out = messages.slice();
  const total = () => out.reduce((sum, message) => sum + messageTokenCost(message), 0);
  if (total() <= limit) return out;

  const firstUserId = out.find(
    (message) => message.role === "user" && !isSummaryContent(message.content),
  )?.id;

  let removedRound = true;
  while (total() > limit && removedRound) {
    removedRound = false;
    const assistant = out.find(
      (message) =>
        message.role === "assistant" &&
        (message.tool_calls?.length ?? 0) > 0 &&
        !protectIds.has(message.id),
    );
    if (!assistant?.tool_calls?.length) break;
    const callIds = new Set(assistant.tool_calls.map((call) => call.id));
    const drop = (message: Message): boolean =>
      message.id === assistant.id ||
      (message.role === "tool" && !!message.tool_call_id && callIds.has(message.tool_call_id));
    reportDropped(out.filter(drop), retention);
    const next = out.filter((message) => !drop(message));
    if (next.length === out.length) break;
    out = next;
    removedRound = true;
  }

  while (total() > limit) {
    const index = out.findIndex((message) => message.id !== firstUserId && !protectIds.has(message.id));
    if (index < 0) break;
    const [removed] = out.splice(index, 1);
    if (removed) reportDropped([removed], retention);
  }
  return out;
}

function reportDropped(messages: Message[], retention?: RetentionSink): void {
  if (!retention) return;
  for (const message of messages) {
    if (message.role !== "tool" || !message.name || !message.tool_call_id) continue;
    retention.onDropped(
      message.name,
      readTargetFromArguments(message.tool_call_arguments),
      message.tool_call_id,
      message.turn_id,
    );
  }
}

/**
 * Deterministic history trim used as a lifecycle fallback.
 * assembleContext no longer calls this; prepareContext does when a summary
 * cannot get the request under the compact trigger.
 */
export function compressMessages(
  messages: Message[],
  opts: {
    tokenLimit?: number;
    protectIds?: ReadonlySet<string>;
    retention?: RetentionSink;
  } = {},
): Message[] {
  if (opts.tokenLimit == null) return messages.slice();
  return fitTokenLimit(messages, opts.tokenLimit, opts.protectIds ?? new Set(), opts.retention);
}
