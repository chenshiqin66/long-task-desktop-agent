import type { Tool } from "./types.js";
import { cleanTaskId } from "../store/taskStore.js";
import { normalizeOutputDir } from "./writeScope.js";

export const AGENT_TOOL_NAME = "subagent";

/** ToolHost must throw this. The runtime runs the subagent, then stores one receipt. */
export const AGENT_NOT_LOCAL =
  "subagent is not a local command. The runtime must run the subagent and return its receipt.";

export const SUBAGENT_RESULT_MAX = 6_000;

/** File tools a subagent may receive. Shell, ask_user, subagent, and skill scripts stay out. */
export const SUBAGENT_TOOL_CEILING = [
  "list",
  "read",
  "glob",
  "grep",
  "web_search",
  "skill",
  "write",
  "edit",
  "delete",
] as const;

const WRITE_TOOLS = new Set<string>(["write", "edit", "delete"]);

/** Shared board. Creating, editing, and deleting tasks stay with the parent. */
export const SUBAGENT_TASK_TOOLS = ["task_list", "task_get", "claim_task", "complete_task"] as const;

export type SubagentType = "explore" | "worker";

/** Explore only searches and reports. Eight rounds is enough when the task names the files. */
export const EXPLORE_TOOL_ROUNDS = 8;
/** Worker reads the named sources and writes the deliverable. Higher than explore, still far under the parent cap. */
export const WORKER_TOOL_ROUNDS = 16;

/** A lowered parent maxSteps still binds. A raised one does not give a subagent a longer budget. */
export function subagentToolRounds(type: SubagentType, parentMaxSteps: number): number {
  const own = type === "worker" ? WORKER_TOOL_ROUNDS : EXPLORE_TOOL_ROUNDS;
  if (!Number.isFinite(parentMaxSteps)) return own;
  return Math.min(Math.max(0, Math.floor(parentMaxSteps)), own);
}

/** Note appended after each subagent tool result. */
export function toolRoundsNote(used: number, cap: number): string {
  const left = Math.max(0, cap - used);
  if (left === 0) {
    return `Tool rounds left: 0 of ${cap}. Do not call tools again. Reply with the result.`;
  }
  return `Tool rounds left: ${left} of ${cap}. Further calls are optional; do not reread a range already shown.`;
}

export function toolsForSubagent(type: SubagentType): readonly string[] {
  const files =
    type === "explore" ? SUBAGENT_TOOL_CEILING.filter((name) => !WRITE_TOOLS.has(name)) : SUBAGENT_TOOL_CEILING;
  return [...files, ...SUBAGENT_TASK_TOOLS];
}

export type SubagentDelivery = "joined" | "deferred";

export interface AgentCall {
  description: string;
  subagent_type: SubagentType;
  task: string;
  /** joined waits for the receipt. deferred returns an acceptance and finishes later. */
  delivery: SubagentDelivery;
  output_dir?: string;
  /** When set, the runtime claims this task as the subagent before the run. */
  task_id?: string;
}

const DESCRIPTION_MAX = 200;
const TASK_MAX = 20_000;

export function parseAgentCall(
  argsJson: string,
): { ok: true; call: AgentCall } | { ok: false; error: string } {
  let args: {
    description?: unknown;
    subagent_type?: unknown;
    task?: unknown;
    output_dir?: unknown;
    task_id?: unknown;
    delivery?: unknown;
  };
  try {
    args = argsJson ? (JSON.parse(argsJson) as typeof args) : {};
  } catch (err) {
    return { ok: false, error: `Invalid JSON arguments: ${String(err)}` };
  }
  const description = typeof args.description === "string" ? args.description.trim() : "";
  if (!description) return { ok: false, error: "subagent requires description" };
  const subagent_type = args.subagent_type;
  if (subagent_type !== "explore" && subagent_type !== "worker") {
    return { ok: false, error: "subagent_type must be explore or worker" };
  }
  const task = typeof args.task === "string" ? args.task.trim() : "";
  if (!task) return { ok: false, error: "subagent requires task" };
  if (task.length > TASK_MAX) {
    return { ok: false, error: `task is too long (${task.length} chars; max ${TASK_MAX})` };
  }
  const taskId = optionalTaskId(args.task_id);
  if (!taskId.ok) return taskId;
  const delivery = parseDelivery(args.delivery);
  if (!delivery.ok) return delivery;
  const outputRaw = typeof args.output_dir === "string" ? args.output_dir.trim() : "";
  if (subagent_type === "explore") {
    if (outputRaw) return { ok: false, error: "explore is read-only and does not take output_dir" };
    return {
      ok: true,
      call: {
        description: description.slice(0, DESCRIPTION_MAX),
        subagent_type,
        task,
        delivery: delivery.delivery,
        ...(taskId.task_id ? { task_id: taskId.task_id } : {}),
      },
    };
  }
  const output = normalizeOutputDir(outputRaw);
  if (!output.ok) return output;
  return {
    ok: true,
    call: {
      description: description.slice(0, DESCRIPTION_MAX),
      subagent_type,
      task,
      delivery: delivery.delivery,
      output_dir: output.dir,
      ...(taskId.task_id ? { task_id: taskId.task_id } : {}),
    },
  };
}

function parseDelivery(raw: unknown): { ok: true; delivery: SubagentDelivery } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true, delivery: "joined" };
  if (raw === "joined" || raw === "deferred") return { ok: true, delivery: raw };
  return { ok: false, error: "delivery must be joined or deferred" };
}

/** Immediate tool result for delivery=deferred. The receipt is a later task-notification. */
export function deferredAcceptance(agentId: string, call: AgentCall): string {
  const task = call.task_id ? ` Task #${call.task_id} is claimed as ${agentId}.` : "";
  const dir = call.output_dir
    ? ` output_dir ${call.output_dir} stays locked until the receipt.`
    : "";
  return `Accepted ${agentId} (${call.subagent_type}, deferred). This is not the receipt.${task}${dir} Do not edit files or act on this work until the task-notification arrives.`;
}

function optionalTaskId(raw: unknown): { ok: true; task_id?: string } | { ok: false; error: string } {
  if (raw == null || raw === "") return { ok: true };
  const task_id = cleanTaskId(raw);
  if (!task_id) return { ok: false, error: "task_id must be a task id such as 1" };
  return { ok: true, task_id };
}

const RESULT_MARK = "\n…[truncated]";

export function capSubagentResult(summary: string, files: readonly string[]): string {
  const filesBlock = files.length ? `\n\nFiles:\n${files.map((file) => `- ${file}`).join("\n")}` : "";
  const body = summary.trim() || "(no summary)";
  const combined = `${body}${filesBlock}`;
  if (combined.length <= SUBAGENT_RESULT_MAX) return combined;
  const room = SUBAGENT_RESULT_MAX - filesBlock.length;
  if (room <= RESULT_MARK.length) {
    return combined.slice(0, SUBAGENT_RESULT_MAX - RESULT_MARK.length) + RESULT_MARK;
  }
  return body.slice(0, room - RESULT_MARK.length) + RESULT_MARK + filesBlock;
}

export function exploreSystemPrompt(workspacePath: string, toolRounds: number): string {
  return `You are an explore subagent. You only search and read. You do not write files, run a shell, call a tool whose name starts with mcp__, or ask the user.
The workspace is:
${workspacePath}

You have ${toolRounds} tool rounds. One response that calls tools is one round, whether it contains one call or several.
The parent agent cannot see your tool results. Your last message is the only text it receives, and that message is length-capped.
Use the paths and the question in the task. Do not search the whole workspace when the task names a file or directory.
Call grep once for a path: set path, and put every known term in one call. Use glob to locate files by name.
If the task omits the file, the question, or what finished looks like, say what is missing and stop. Do not guess.
In the final message, name paths, line numbers, and the facts the parent needs. Do not paste whole files.
The first read result already includes a preview of at most 80 lines. If you can see numbered lines, do not reread that same range because of a title or header. If a later turn keeps only the path and line counts for a range you already read in full, do not read that range again. web_search, list, glob, and grep may return a receipt with a workspace-relative path instead of the full body; to see more of a saved body, call read on that path with offset and limit.
When the task is done, or no rounds remain, stop calling tools.
You share this session's task list. You may call task_list, task_get, claim_task, and complete_task. Omit owner. You cannot create, edit, or delete tasks, and you cannot message another subagent. A task assigned to you is already claimed as you. Call complete_task for it when the work is finished.
Do not generate pictures for the user to view, and do not convert files into raster images or search the machine for converters.`;
}

export function workerSystemPrompt(workspacePath: string, outputDir: string, toolRounds: number): string {
  return `You are a worker subagent. You write a deliverable inside one directory and then stop.
The workspace is:
${workspacePath}

You may create and edit files only under this workspace-relative directory:
${outputDir}

You have ${toolRounds} tool rounds. One response that calls tools is one round.
Use write and edit for those files. Do not use a shell. Do not call a tool whose name starts with mcp__. Do not ask the user. Do not write anywhere else.
Read only the paths the task names. Call grep with path and every known term in one call. Use glob to locate files by name.
The first read result already includes a preview of at most 80 lines. If you can see numbered lines, do not reread that same range because of a title or header. If a later turn keeps only the path and line counts for a range you already read in full, do not read that range again. web_search, list, glob, and grep may return a receipt with a workspace-relative path instead of the full body; to see more of a saved body, call read on that path with offset and limit. If a tool call has source_ref, read the path in that ref; do not ask to retype the full text. On write failure, the Runtime retries first (no model call); edit is not retried automatically.
If the task tells you to fix or extend something without the fault, the behavior to produce, and how the parent will check it, do not invent a broader change. Say what was missing.
The parent agent cannot see your tool results. Your last message is a short receipt: the paths you wrote, roughly how long each file is, the section titles, and anything you did not finish.
Do not paste the document body into that receipt.
When the files are written, or no rounds remain, stop calling tools.
You share this session's task list. You may call task_list, task_get, claim_task, and complete_task. Omit owner. You cannot create, edit, or delete tasks, and you cannot message another subagent. A task assigned to you is already claimed as you. Call complete_task for it when the work is finished.
Do not generate pictures for the user to view, and do not convert files into raster images or search the machine for converters.`;
}

export const agentTool: Tool = {
  definition: {
    name: AGENT_TOOL_NAME,
    description: [
      "Delegate one self-contained subtask. The subagent has its own context, does not see this conversation, and returns only a short receipt.",
      `explore is read-only and has ${EXPLORE_TOOL_ROUNDS} tool rounds. worker writes only inside output_dir and has ${WORKER_TOOL_ROUNDS} tool rounds.`,
      "Pass task_id to assign a listed task. The runtime claims it before the run. Omit task_id when the work is not on the list.",
      "Several calls in one response run at the same time. Their output_dir values must not overlap or contain one another.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "3 to 8 word label for this delegation, shown in the transcript",
        },
        subagent_type: {
          type: "string",
          enum: ["explore", "worker"],
          description: "explore reads only. worker writes only inside output_dir.",
        },
        task: {
          type: "string",
          description:
            "Standalone instructions. The subagent does not see this conversation. Include why this task exists, what to do and what not to do, what finished looks like (paths and line numbers, or the files to write), and paths, names, constraints, and rejected approaches. Do not write 'from what you find, fix it'.",
        },
        output_dir: {
          type: "string",
          description:
            "Required for worker. Workspace-relative directory it may create and edit. Omit for explore.",
        },
        task_id: {
          type: "string",
          description:
            "Optional id of a listed task to assign. The runtime claims it as this subagent. Do not claim it yourself. Omit when the work is not on the list.",
        },
        delivery: {
          type: "string",
          enum: ["joined", "deferred"],
          description:
            "joined (default) waits for the receipt in this turn. deferred returns an acceptance now, naming the agent id and output_dir; the receipt arrives later as a task-notification.",
        },
      },
      required: ["description", "subagent_type", "task"],
    },
  },
  async execute() {
    throw new Error(AGENT_NOT_LOCAL);
  },
};
