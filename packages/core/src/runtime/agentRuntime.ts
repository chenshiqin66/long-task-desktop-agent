import { newId, nowIso } from "../ids.js";
import type {
  AgentConfig,
  AudioAttachment,
  AudioMime,
  ImageAttachment,
  ImageMime,
  MapPayload,
  Message,
  RuntimeEvent,
  SessionMeta,
  SubmittedAudio,
  SubmittedImage,
  SubmittedVideo,
  ToolCall,
  TraceEvent,
  TurnSubmitOptions,
  VideoAttachment,
} from "../types.js";
import type { VideoModelOptions } from "../config/videoOptions.js";
import { defaultVideoModelOptions } from "../config/videoOptions.js";
import type { ImageModelOptions } from "../config/imageOptions.js";
import {
  DEFAULT_IMAGE_PRESET,
  IMAGE_BACKGROUNDS,
  IMAGE_OUTPUT_FORMATS,
  IMAGE_PROMPT_MODES,
  IMAGE_RATIOS,
  IMAGE_SIZE_TIERS,
  defaultImageModelOptions,
  imageBackgroundForTurn,
  inferImagePresetFromModel,
  mergeImageOptions,
} from "../config/imageOptions.js";
import { resolveImageSize } from "../provider/imageGeneration.js";
import {
  MAX_AUDIOS_PER_MESSAGE,
  MAX_AUDIO_BYTES,
  MAX_GENERATED_AUDIO_BYTES,
  MAX_GENERATED_IMAGE_BYTES,
  MAX_GENERATED_VIDEO_BYTES,
  MAX_IMAGES_PER_MESSAGE,
  MAX_VIDEOS_PER_MESSAGE,
  SessionStore,
} from "../store/sessionStore.js";
import {
  assertVideoReferenceMedia,
  referenceVideoRatio,
  VIDEO_REF_MAX_AUDIOS,
  VIDEO_REF_MAX_IMAGES,
  VIDEO_REF_MAX_VIDEOS,
} from "../provider/videoGeneration.js";
import { asrFormatFromMime, ttsOptionsFromConfig } from "../provider/volcSpeech.js";
import { ContextStore } from "../store/contextStore.js";
import { TraceStore } from "../store/traceStore.js";
import { TaskStore } from "../store/taskStore.js";
import { maybeClaimMainWork } from "./mainTaskClaim.js";
import { releaseTasksInterruptedByRestart } from "../store/subagentStore.js";
import {
  InboxStore,
  planDrain,
  TASK_NOTIFICATION_NAME,
  type TaskNotificationInput,
} from "../store/inboxStore.js";
import { shouldRemindTasks, taskReminderText } from "../context/taskReminder.js";
import { batchReminderText } from "../context/batchReminder.js";
import { ToolHost } from "../tools/host.js";
import type { McpToolSource } from "../mcp/source.js";
import { classifyToolCall, isParallelReadCall } from "../tools/policy.js";
import {
  AGENT_TOOL_NAME,
  EXPLORE_TOOL_ROUNDS,
  deferredAcceptance,
  parseAgentCall,
  toolsForSubagent,
  WORKER_TOOL_ROUNDS,
  type AgentCall,
} from "../tools/agentTool.js";
import { outputDirsOverlap } from "../tools/writeScope.js";
import type { ToolContext, ToolResult } from "../tools/types.js";
import {
  assembleContext,
  buildSystemContent,
  type SystemContentInput,
} from "../context/assemble.js";
import { mergeMapPayloads } from "../mcp/amapGeo.js";
import { projectAuditMessages, toolsFingerprint } from "../context/auditContext.js";
import { prepareContext } from "../context/lifecycle.js";
import { SUMMARY_MAX_TOKENS } from "../context/summaryPrompt.js";
import { createSummaryStore } from "../context/summaryStore.js";
import { prepareOutbound } from "../context/images.js";
import {
  estimateJsonTokens,
  estimateRequestTokens,
  estimateTextTokens,
  mediaTokenEstimateOfMessage,
  messageTokenCost,
  outboundMediaCounts,
  resolveTokenLimits,
  type TokenBreakdown,
  type TokenFixedParts,
  type TokenLimits,
  type TokenResolutionCode,
} from "../context/tokenBudget.js";
import {
  createCalibrationStore,
  type CalibrationStore,
} from "../context/tokenCalibration.js";
import { runFourLayerDegradation } from "../context/degrade.js";
import type { RetentionSink } from "../context/assemble.js";
import {
  readTargetFromArguments,
  readTargetKey,
  type ReadTarget,
} from "../context/readTarget.js";
import {
  createReadGuard,
  MAX_FULL_READS_PER_PATH_PER_TURN,
  MAX_RANGE_READS_PER_PATH_PER_TURN,
  MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN,
  type ReadGuard,
  type ReadGuardDecision,
} from "./readGuard.js";
import {
  createReadThrashDetector,
  type ReadThrashDetector,
  type ThrashStop,
} from "./readThrash.js";
import { READ_TOOL_NAME, isIncompleteReadPreview } from "../tools/read.js";
import { createPathPolicy, type PathPolicy } from "../pathPolicy.js";
import {
  SYNTHETIC_INTERRUPTED_TOOL,
  canAppendToolRepair,
  findMissingToolResults,
} from "../context/repairToolCalls.js";
import {
  countAutoTitleTurns,
  generateSessionTitle,
  isDefaultSessionTitle,
} from "../session/autoTitle.js";
import type { LlmProvider } from "../provider/types.js";
import { AgentError } from "./errors.js";
import { extractSkillTokens } from "../skills/tokens.js";
import {
  defaultSkillsRoot,
  listInstalledSkills,
  readInstalledSkillFile,
} from "../skills/installedSkills.js";
import { fullyAttachedSkillNames, type SkillBodyAttachment } from "../skills/prompt.js";
import { AutoAllowGate, type PermissionDecision, type PermissionGate } from "./permission.js";
import { ClosedAskGate, type AskGate } from "./askGate.js";
import { ASK_USER_TOOL_NAME, parseAskUserArgs } from "../tools/askUserTool.js";
import { argumentsForStorage, ensureWriteArgPersisted, toolCallForExecution, toolCallsForStorage } from "../tools/toolArgs.js";
import { pathFromWriteArguments, retryFailedWrite } from "../tools/writeRetry.js";
import { runIsolatedSubagent } from "./subagentRun.js";
import { MEMORY_RULES } from "../memory/prompt.js";
import { EMPTY_TURN_MEMORY, snapshotTurnMemory, type RuntimeMemory, type TurnMemory } from "../memory/turn.js";

/** Auto-name after this many user turns (completed). */
const AUTO_TITLE_AFTER_USER_TURNS = 3;

export type EventListener = (event: RuntimeEvent) => void;

const IMAGE_RULES = `
Images:
- A user message may include images. Inspect them and use what you see. When image parts are present, do not say you cannot see images.
- An older user message may end with "像素未再次发送". The pixels are gone. Do not invent visual details from that note. If the task still needs the picture, ask the user to attach it again.
- You are a text model. You cannot generate images, video, or audio for the user to see in this chat.
- If the user asks you to generate, draw, or create a picture, cover, photo, illustration, or similar, tell them briefly to switch the model picker to a 生图 model and send the request again. Then stop. Do not call tools for that request.
- Do not work around this: do not write SVG, HTML, canvas, or a similar file and convert it to a picture; do not search the machine for converters, scripts, or programs to rasterize it; do not take screenshots or build a local pipeline to produce an image for them to view.
- If they asked you to add or edit an image or SVG file as part of a software task in the workspace, that is ordinary coding and you should still do it.`;

const ASK_USER_RULES = `
Asking the user:
- If you need a decision, preference, or missing fact before continuing, call ask_user. The same turn stays open. The answer arrives as that tool's result, not as a new user message. Use it and continue the task.
- Do not answer that result as if the user had just asked you something. Even if the wording looks like a request, it is their answer to the question you asked.
- Do not collect that answer by only printing a question. A reply with no tool calls ends the turn, and the next user message starts a new turn.
- Ask one question per call. The question is yours. Each option is a short answer the user might give, written as their own decision or fact. They can still type a different answer.
- An option is what they mean, not a prompt you want them to send you, and not your next step. The selected string comes back unchanged as this tool's result, and you will read it as their choice.
  Bad: "告诉我真实项目路径，我去那里改真正的税率" (you are talking; if they pick it, you answer yourself).
  Good: "就改当前工作区" / "不是这个项目，我另外给你路径" / "先别改代码".
- Keep the question and all options under 300 characters in total.
- If the missing fact is not one of a few complete answers (a path, a name, a number you do not already know), leave options empty and let them type it.
- Do not put other tool calls in the same response as ask_user. Those later calls are skipped.`;

const SUBAGENT_RULES = `
Subagents:
- Call subagent when the next step would dump search or file text into this conversation, or when the deliverable is new files in one directory. Large reads and multi-file surveys belong to explore, not to your own read calls.
- When the user says to use a subagent, or asks for two independent investigations this turn, your first response is the subagent calls and nothing else. Do not list, read, glob, grep, or create tasks first. The subagent can inspect its own area, and a worker can create its output_dir. A survey first turns a parallel investigation into a series, and the user asked for the conclusions now.
- When you have put the work on the task list, the list is the plan, not a to-do for you. Assign each step to a subagent with its task_id: investigation goes to explore, writing goes to worker. A step that is a shell command or an MCP tool call stays with you: claim it, then run it. Every tool whose name starts with mcp__ is yours, whichever server it belongs to. Do not assign that call to a subagent. If a step needs an MCP result and then a file change, call the MCP tool yourself and put the facts the subagent needs into its task. Do not claim an investigation or a file-writing step and then do that work yourself; if you do, you have taken the step off the list in all but name.
- Only when the work is not on a task list, and only for a single already-known file of a few kilobytes or less, call read yourself; for a one-line edit of a file you have already read, call edit yourself.
- One directory is one worker. When several files belong in the same output_dir and share one finished state, name all of them in one worker task. Three files in one directory are one worker, not three. Do not split a directory across workers or create one task per file; the directory lock would reject all but the first worker anyway.
- A worker can only write at or under its output_dir. Pass the narrowest directory that contains every file the step may write; if the step edits an existing file, that is the file's own directory. The task text still names the exact file and files, and says not to change the others.
- With parallel workers, each task writes only its own output_dir. Say so in the task: do not write the other worker's directory.
- When the user asks you to run a command (npm test, a build), make it your first tool call, alone. Do not pair it with list or read. A subagent cannot run a shell. If the command fails, hand its output to explore to locate the file and line number, and tell it not to rerun the command or edit. Do not diagnose the failure yourself.
- The subagent does not see this conversation. Write the task so it can act without guessing your intent, and write it in the language the user is writing in.
- Say why the task exists and where it sits in the work, so an edge case can be judged instead of followed mechanically.
- State what to do and what not to do. explore is read-only investigation and has ${EXPLORE_TOOL_ROUNDS} tool rounds. worker may create and edit files only inside the output_dir you pass, and has ${WORKER_TOOL_ROUNDS} tool rounds. One response full of tool calls is one round. Pick the type that matches the boundary. Do not tell a worker to stay read-only, and do not tell explore to edit.
- Define what finished looks like: a report with file paths and line numbers (文件、行号), or files at named paths with named sections. "Look around" and "understand this" are not done conditions.
- Give anchors the subagent cannot already know: paths, symbol names, constraints, and approaches already rejected. Do not leave it to rediscover them.
- You do not pick individual tools for a subagent. explore may list, read, and search. worker may also write inside output_dir. Both may list, get, claim, and complete tasks on this session's list. Neither can run a shell, call a tool whose name starts with mcp__, ask the user, call subagent, or create, update, or delete tasks. They cannot message each other. Choosing the type is the tool limit. A tool allowlist written into the task is not enforced, and naming an MCP tool there does not give the subagent that tool.
- Investigating a repository (how deploy or install works, tracing several source files, or building a diagnosis) must go to explore. You do not read those files yourself. Orchestrate from the receipt: name the fault, the behavior you want, and how you will check it. "From what you find, fix the bug" is not a finished task for a worker; get the diagnosis from an explore receipt first, then name the fault in the worker task. When an elided tool result leaves a short extract, treat that extract as what you know. If you need more, assign explore; do not read or grep the same path again yourself. Run any verification command yourself after the receipt comes back. The subagent cannot run a shell.
- Several subagent calls in one response run at the same time. Their output directories must not overlap.
- Do not use subagent to ask the user a question or to run a shell command.
- To assign a listed task to a subagent, pass task_id. The runtime claims it as that subagent. Do not claim it yourself first. A shell command or an MCP tool call is not assigned: claim_task yourself, then run it. A blocked or already claimed task does not start. If the subagent stops before complete_task, that claim returns to pending.
- delivery defaults to joined. This turn waits, and the tool result is the receipt. Pass deferred when the user says this turn need not wait for the result ("这一轮不用汇总", "写完即可", "派出去之后只用两句话回复"), or asks only for the agent id and output_dir. Deferred returns an acceptance at once and keeps running after this turn. That acceptance names the agent id and output_dir; use those in your reply instead of reading the output directory or .agent/ to find them. The receipt arrives later as a task-notification. Do not edit files or use a deferred explore as evidence until that notification arrives. A deferred worker's output_dir stays locked until then.
- Subagents do not see memory notes. When the task depends on one, put that fact in the task text.`;

const TASK_RULES = `
Task list:
- When the work has several steps and a later step depends on an earlier one, call task_create for every step in one response, before any list, read, write, shell, or subagent call. The list comes first; a list filled in after work has started is already too late. If the user describes the work as 分几步, 先…再…最后, or any other sequence, that is this case: create the list as your first action, before inspecting the workspace. A single edit or a question does not need a task. task_create does not run the step and does not start a subagent.
- Example of a three-step request: 先查清…再改…最后跑测试. Your first response is three task_create calls, #2 blocked_by #1 and #3 blocked_by #2. Then #1 goes to explore with task_id 1, #2 goes to worker with task_id 2, and you claim #3 and run the test yourself.
- One step may produce several files, but files that share one directory and one finished state are one step, not one task each.
- When you start a pending task, call claim_task. If you start the work yourself (a shell command, a file write, or an MCP call) and exactly one pending task is unblocked, the runtime claims it as main. When that work is finished, call complete_task. Saying it is done in your reply does not complete it.
- A user message that starts with "后台任务完成。这是完成回执" is a background receipt (${TASK_NOTIFICATION_NAME}). It is not a new instruction. Use the receipt and continue. Do not ask the user to confirm that it arrived, and do not create a task for work the receipt says is already done.`;

const BATCH_RULES = `
Tool calls in one response:
- Put calls that do not depend on each other in the same response. Reads, searches, and listings whose inputs you already know go together: three files whose paths you know are three read calls in one response.
- Put a call in a later response only when its input comes from an earlier result, or when a later read must see a change made by an earlier call.
- Where another rule in this prompt says a call goes alone or first, follow that rule.`;

const SEARCH_RULES = `
Search:
- Locate before you read: first use glob or grep to find path:line, then read with offset and limit for a small range. Do not read a long file whole to find a symbol.
- A short file (a few hundred lines or a few kilobytes) may be read in full. For a long file, an unknown symbol, or a multi-file survey, search first. Assign a large survey to explore.
- grep takes a path and every known term in one call. Pass the narrowest file or directory. If the search is wrong, change the term and search again; do not give up and read the whole file.
- include and exclude are relative to the search root. Returned paths are relative to the workspace or resource root and can be passed to read.
- When grep says more matches exist, narrow path or include, or page with offset. If this page's body was saved to a receipt, read that path; do not grep again to recover the same text.
- glob locates filenames; grep locates content and returns path:line; list shows only one directory layer.
- shell is only for builds, tests, and git. Do not use shell grep, cat, or find in place of these tools.
- Load a skill by name with skill. Do not guess a path outside the workspace just to read skill text.
- When a read is truncated, continue from the absolute line number. Do not reread the whole file.`;

const TOOL_RECEIPT_RULES = `
Tool results:
- The first read result already includes a preview of at most 80 lines (and at most 8000 characters of preview text). Numbered lines are file body; do not reread that same range when you can see them, and do not treat the path header as a receipt-only result. Use offset only when the result is just a path/line header, or when it names a continue offset. Later requests may keep only the path and line counts; that is not a reason to reread a range you already saw.
- web_search, list, and glob return a receipt, not the full body. The receipt names a workspace-relative path (or a path relative to an allowed root).
- grep, run_skill_script, and tools whose names start with mcp__ also return a receipt when the result is longer than 2000 characters. First outbound and jsonl keep only that receipt.
- To see more of a saved receipt body, call read on the path in the receipt with offset and limit. Do not repeat the same search or listing just to recover a saved body.
- grep hit pagination is separate: when the result says more matches exist, narrow path or include, or page with offset / max_results. If this page's body is already saved, read the receipt path; do not grep again to recover that text.
- web_search receipts list 3 titles and URLs plus the saved results path. Cite from those sources as usual; read the saved file if you need a snippet.
- shell writes the complete stdout and stderr under the session tool-results directory, wrapping any line over 2000 characters. When the output is longer than 2000 characters, the first result is a receipt with a preview of about 2000 characters (about 20% from the start and 80% from the end) plus the saved path; call read with offset and limit to see more. Capture ends when the command exits, the timeout is reached, the user cancels, or the file reaches 50 MB. A 50 MB stop is not a complete capture. The default timeout is 60 seconds. The 20,000-character tool output cap does not apply to shell.
- run_skill_script captures at most 20,000 characters by default. A receipt over 2000 characters points at that capture. If capture hit the limit, the saved file is the truncated capture, not the process's complete output.
- ask_user questions and options together must stay under 300 characters.
- write 失败时优先由 Runtime 自己重试（过程不调模型）。只对可重试的 I/O 类失败重试，加上第一次共最多 4 次。重试耗尽后，才把失败交给你。edit 不会自动重试。
- 对带 source_ref 的工具调用，读引用里的 path，不要要求或重新输出全文。原始 arguments 超过 500 字才落入 tool-args/（write 落盘的是 content；短标量能塞进 500 字预算就保留）。出站不展开，没有通用解引用工具。再次 write 仍需完整 content，应先 read 引用再写。ask_user 不走这套。`;

const WEB_SEARCH_RULES = `
Web search citations (mandatory when web_search was used in this turn):
- Treat each tool result block "[n] title" / "URL: ..." as source n.
- Any factual claim taken from search MUST have an inline citation like [1] or [2][3] right after the claim.
- End the reply with a "来源" section listing every cited n as a markdown link: [n] [title](url) — title is the link text; do not print the bare URL after an em dash.
- Do not invent titles or URLs. Do not cite sources you did not use. If search returned nothing useful, say so and omit the 来源 section.
- Workspace-only answers (no web_search) do not need a 来源 section.`;

/** System prompt matches the shell that actually runs. On Windows that is powershell.exe, not WSL bash. */
export function buildDefaultSystemPrompt(workspacePath: string): string {
  if (process.platform === "win32") {
    return `You are a coding agent on Windows. The workspace is this Windows directory:
${workspacePath}

Use tools when needed. Prefer concise, correct changes. When you tell the user a path, use a Windows path.

Shell:
- The shell tool is shell. It starts powershell.exe in the workspace above.
- Use Windows PowerShell 5.1 syntax and Windows paths. PowerShell 5.1 has no && or ||.
- Do not launch bash.exe, wsl.exe, or Git Bash. Do not use /mnt, /usr, apt, fc-list, or python3 unless the user explicitly asked for WSL.
- Windows programs are started by name or by their Windows path.

File edits:
- Create or overwrite files with write.
- Make surgical edits with edit.
- When the user names a file and you know its path, you may read that short file directly. Use glob to locate a filename; do not list to hunt for it.
- Never write file contents via shell (no here-strings, Set-Content, Add-Content, Out-File, or redirection).
- Use glob / grep / list / read to inspect; shell for builds, tests, git, and other commands.
- You may call read yourself only for a single already-known file that is truly short (a few hundred lines or a few kilobytes). A read is capped; when it is truncated, continue from the absolute line number and do not reread the whole file. Do not load install or deploy scripts, or survey several source files, into this conversation: assign explore and work from its receipt. If that path's body is no longer in context (summarized or omitted), do not read the whole file again: a full re-read will not stay in context. You may still read a small range with offset and limit from an absolute line number, and write the conclusion into a note. For the same path in one turn, you may fully read it at most ${MAX_FULL_READS_PER_PATH_PER_TURN} times, and range-read it at most ${MAX_RANGE_READS_PER_PATH_PER_TURN} times or ${MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN} tokens in total; if you hit those limits, assign explore or worker. Do not read files with Get-Content, Select-Object, or index slices such as (Get-Content x)[30..38].
${SEARCH_RULES}
${BATCH_RULES}
${ASK_USER_RULES}
${IMAGE_RULES}
${SUBAGENT_RULES}
${TASK_RULES}
${MEMORY_RULES}
${TOOL_RECEIPT_RULES}
${WEB_SEARCH_RULES}`;
  }

  return `You are a coding agent working inside a local repository workspace.
The workspace path is ${workspacePath}.
Use tools when needed. Prefer concise, correct changes.

File edits:
- Create or overwrite files with write.
- Make surgical edits with edit.
- When the user names a file and you know its path, you may read that short file directly. Use glob to locate a filename; do not list to hunt for it.
- Never write file contents via shell (no heredoc, cat/echo/printf redirects, tee).
- Use glob / grep / list / read to inspect; shell for builds, tests, git, and other commands.
- You may call read yourself only for a single already-known file that is truly short (a few hundred lines or a few kilobytes). A read is capped; when it is truncated, continue from the absolute line number and do not reread the whole file. Do not load install or deploy scripts, or survey several source files, into this conversation: assign explore and work from its receipt. If that path's body is no longer in context (summarized or omitted), do not read the whole file again: a full re-read will not stay in context. You may still read a small range with offset and limit from an absolute line number, and write the conclusion into a note. For the same path in one turn, you may fully read it at most ${MAX_FULL_READS_PER_PATH_PER_TURN} times, and range-read it at most ${MAX_RANGE_READS_PER_PATH_PER_TURN} times or ${MAX_RANGE_READ_TOKENS_PER_PATH_PER_TURN} tokens in total; if you hit those limits, assign explore or worker. Do not read files with sed -n, head, tail, or cat slices.
${SEARCH_RULES}
${BATCH_RULES}
${ASK_USER_RULES}
${IMAGE_RULES}
${SUBAGENT_RULES}
${TASK_RULES}
${MEMORY_RULES}
${TOOL_RECEIPT_RULES}
${WEB_SEARCH_RULES}`;
}

const CANCELLED_TOOL_CONTENT = "Cancelled: tool was not executed.";
/** Returned in place of a read that repeats the read just before it. See repeatedRead. */
const REPEATED_READ_CONTENT =
  "This read repeats the call just before it, so it was not run again. The earlier result is above. If you can no longer see it, read a different range or act on what you already have.";
/** Shown when the user stops a turn before any assistant text exists. */
const CANCELLED_TURN_NOTICE = "任务已终止";
const DENIED_TOOL_CONTENT = "Cancelled: user denied permission";
const BLOCKED_TOOL_CONTENT = "Blocked dangerous command";
const ASK_SKIPPED_CONTENT =
  "Skipped: not run because ask_user was waiting for the user. Use their answer before calling tools again.";
const ASK_UNAVAILABLE_CONTENT = "ask_user is not connected to a user.";
const ASK_EMPTY_CONTENT = "Empty answer.";
const ANSWER_MAX = 8_000;
/** How long deleting a session waits for its stopped background subagents to finish writing. */
const DEFERRED_STOP_MS = 5_000;

/** Sessions written before the tool rename still show the model the name `agent`. */
function renameLegacySubagentCall(call: ToolCall): ToolCall {
  if (call.function.name !== "agent") return call;
  return { ...call, function: { ...call.function, name: AGENT_TOOL_NAME } };
}

interface ReadPreflight {
  allow: boolean;
  key?: string;
  target?: ReadTarget;
  fullRead?: boolean;
  warn?: string;
  warnReads?: number;
  warnFirstReadStep?: number | null;
  stop?: ThrashStop;
  refusal?: ReadGuardDecision;
}

function largestFixedPart(fixed: TokenFixedParts): { label: string; tokens: number } {
  const rows: Array<{ label: string; tokens: number }> = [
    { label: "system", tokens: fixed.systemTokens },
    { label: "工具 schema", tokens: fixed.toolSchemaTokens },
    { label: "媒体", tokens: fixed.mediaTokenEstimate },
    { label: "当前消息", tokens: fixed.currentMessageTokens },
  ];
  return rows.reduce((a, b) => (b.tokens > a.tokens ? b : a));
}

export class AgentRuntime {
  private readonly store: SessionStore;
  private readonly traces: TraceStore;
  private readonly contexts: ContextStore;
  private readonly baseTools: ToolHost;
  private tools: ToolHost;
  private readonly mcp?: McpToolSource;
  private readonly provider: LlmProvider;
  private readonly config: AgentConfig;
  private readonly systemPrompt: string;
  private readonly workspacePath: string;
  private readonly pathPolicy: PathPolicy;
  private readonly permissions: PermissionGate;
  private readonly asks: AskGate;
  private readonly calibration: CalibrationStore;
  private readonly readGuard: ReadGuard;
  private readonly readThrash: ReadThrashDetector;
  private readonly retention: RetentionSink;
  /** Turn whose assembly/compression events may update the retention ledger. */
  private currentReadTurnId: string | null = null;
  /** The limits of the most recent request; the read guard needs toolResultKeepTokens. */
  private turnLimits: TokenLimits | null = null;
  /** Successful LLM summaries already done in this model loop. */
  private compactAttempts = 0;
  /** Context warning already emitted this model loop. */
  private contextWarned = false;
  /** Thrash warning already emitted this model loop. */
  private compactThrashWarned = false;
  private listeners = new Set<EventListener>();
  /** Assistant replies already stored when this session was last shown its open tasks. */
  private taskReminderAssistants = new Map<string, number>();
  private abort: AbortController | null = null;
  private running = false;
  /** Set when the user allows one write. Covers later writes in this submit, not ask_user or blocked commands. */
  private turnWritesAllowed = false;
  /** output_dir values accepted in the current tool batch. Cleared when that batch ends. */
  private batchOutputDirs: string[] = [];
  /** Name and arguments of the last read this turn, while no other call has run since. See repeatedRead. */
  private lastReadKey: string | undefined;
  /** Deferred worker dirs. Held until the receipt is in the transcript. */
  private deferredOutputDirs: string[] = [];
  private deferredRuns = new Map<
    string,
    { abort: AbortController; outputDir?: string; sessionId: string; notify: boolean; settled: Promise<void> }
  >();
  /** output_dir stays locked until the receipt is written into the session, not merely until the run returns. */
  private noteDirs = new Map<string, { sessionId: string; outputDir: string }>();
  /** Sessions already deleted. A deferred finish must not write a receipt into them. */
  private closedSessions = new Set<string>();
  /** Serializes parent jsonl appends while several subagents finish together. */
  private parentWriteChain: Promise<void> = Promise.resolve();
  /** Serializes inbox enqueue with the decision to end a turn or start a continuation. */
  private inboxChain: Promise<void> = Promise.resolve();
  private readonly inbox: InboxStore;
  /** Session whose pending receipts may start a model turn while idle. */
  private watchedSessionId: string | null = null;
  private activeSessionId: string | null = null;
  private activeTurnId: string | null = null;
  /** User turn rejects a second submit. A continuation holds one message and sends it after the receipt. */
  private turnKind: "user" | "wakeup" | null = null;
  /** stop: cancel, max steps, or storage error. completed: the model stopped and a receipt may continue. */
  private turnOutcome: "stop" | "completed" = "stop";
  private turnDoneEmitted = false;
  /** Map data collected from Amap MCP tool results in this turn, attached to the final answer. */
  private turnMap: MapPayload | null = null;
  /** True only while the loop is leaving because the queue looked empty. */
  private exiting = false;
  private exitWake = false;
  private heldSubmit: {
    text: string;
    images: SubmittedImage[];
    videos: SubmittedVideo[];
    audios: SubmittedAudio[];
    options?: TurnSubmitOptions;
  } | null = null;
  /** Composer per-turn overrides (e.g. video mode). Cleared when the submit settles. */
  private turnOptions: TurnSubmitOptions | null = null;
  private readonly skillsRoot: string;
  /** Bodies pinned for the submit currently running. Cleared when it ends. */
  private skillBodies: SkillBodyAttachment[] = [];
  private readonly memory?: RuntimeMemory;
  /** Instruction files and notes read when the current turn started. */
  private turnMemory: TurnMemory = EMPTY_TURN_MEMORY;

  constructor(opts: {
    workspacePath: string;
    config: AgentConfig;
    provider: LlmProvider;
    systemPrompt?: string;
    store?: SessionStore;
    traces?: TraceStore;
    contexts?: ContextStore;
    tools?: ToolHost;
    permissions?: PermissionGate;
    asks?: AskGate;
    /** Installed-skill root. Tests pass a temporary directory. */
    skillsRoot?: string;
    /** Shared MCP pool. Absent in tests that do not connect servers. */
    mcp?: McpToolSource;
    /** Memory store and switch for this workspace. Absent in tests that do not use memory. */
    memory?: RuntimeMemory;
    /** Calibration store. Tests pass a temporary file; production uses agent home. */
    calibration?: CalibrationStore;
  }) {
    this.workspacePath = opts.workspacePath;
    this.pathPolicy = createPathPolicy({ workspacePath: opts.workspacePath });
    this.config = opts.config;
    this.provider = opts.provider;
    this.systemPrompt = opts.systemPrompt ?? buildDefaultSystemPrompt(opts.workspacePath);
    this.store = opts.store ?? new SessionStore(opts.workspacePath);
    this.traces = opts.traces ?? new TraceStore(opts.workspacePath);
    this.inbox = new InboxStore(opts.workspacePath);
    this.contexts = opts.contexts ?? new ContextStore(opts.workspacePath);
    this.baseTools = opts.tools ?? new ToolHost();
    this.tools = this.baseTools;
    this.mcp = opts.mcp;
    this.memory = opts.memory;
    this.permissions = opts.permissions ?? new AutoAllowGate();
    this.asks = opts.asks ?? new ClosedAskGate();
    this.skillsRoot = opts.skillsRoot ?? defaultSkillsRoot();
    this.calibration = opts.calibration ?? createCalibrationStore();
    this.readGuard = createReadGuard();
    this.readThrash = createReadThrashDetector();
    this.retention = {
      onElided: (toolName, target, callId, turnId, reason) => {
        if (toolName !== READ_TOOL_NAME || !target) return;
        if (reason === "stale" && turnId !== this.currentReadTurnId) return;
        if (reason !== "stale" && reason !== "compacted") return;
        this.readGuard.ledger.onElided(toolName, target, callId, turnId, reason);
      },
      onDropped: (toolName, target, _callId, turnId) => {
        if (toolName !== READ_TOOL_NAME || !target || turnId !== this.currentReadTurnId) return;
        this.readGuard.ledger.onDropped(readTargetKey(target));
      },
      onForcedSummary: (toolName, target, _callId, _turnId) => {
        if (toolName !== READ_TOOL_NAME || !target) return;
        this.readGuard.ledger.onElided(readTargetKey(target));
      },
      onOffloaded: (toolName, target, turnId) => {
        if (toolName !== READ_TOOL_NAME || !target || turnId !== this.currentReadTurnId) return;
        this.readGuard.ledger.onOffloaded(readTargetKey(target));
      },
    };
  }

  onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: RuntimeEvent): void {
    if (event.type === "done") this.turnDoneEmitted = true;
    for (const l of this.listeners) l(event);
  }

  /** Persist a message; on failure emit error+done and return false. */
  private async persistMessage(turn_id: string, msg: Message): Promise<boolean> {
    try {
      await this.store.appendMessage(msg);
      return true;
    } catch (err) {
      this.emit({
        type: "error",
        turn_id,
        message: String(err),
        code: "storage_write_failed",
      });
      this.emit({ type: "done", turn_id, reason: "error" });
      return false;
    }
  }

  /** Persist a trace event; on failure emit error+done and return false. */
  private async persistTrace(
    turn_id: string,
    event: Parameters<TraceStore["append"]>[0],
  ): Promise<boolean> {
    try {
      await this.traces.append(event);
      return true;
    } catch (err) {
      this.emit({
        type: "error",
        turn_id,
        message: String(err),
        code: "storage_write_failed",
      });
      this.emit({ type: "done", turn_id, reason: "error" });
      return false;
    }
  }

  /** Persist the outbound context; on failure emit error+done and return false. */
  private async persistContext(
    turn_id: string,
    opts: Parameters<ContextStore["appendRequest"]>[0],
  ): Promise<boolean> {
    try {
      await this.contexts.appendRequest(opts);
      return true;
    } catch (err) {
      this.emit({
        type: "error",
        turn_id,
        message: String(err),
        code: "storage_write_failed",
      });
      this.emit({ type: "done", turn_id, reason: "error" });
      return false;
    }
  }

  createSession(title?: string): Promise<SessionMeta> {
    return this.store.createSession(title);
  }

  listSessions(): Promise<SessionMeta[]> {
    return this.store.listSessions();
  }

  loadMessages(sessionId: string): Promise<Message[]> {
    return this.store.readMessages(sessionId);
  }

  /** Session artifacts the UI reads. Each file is already parsed records, not raw text. */
  async loadSessionArtifacts(sessionId: string): Promise<{
    meta: SessionMeta;
    messages: Message[];
    traces: TraceEvent[];
    context: unknown[];
  }> {
    const meta = await this.store.getMeta(sessionId);
    const messages = await this.store.readMessages(sessionId);
    const traces = await this.traces.read(sessionId);
    const context = await this.contexts.read(sessionId);
    return { meta, messages, traces, context };
  }

  renameSession(
    sessionId: string,
    title: string,
    opts?: { source?: "user" | "auto" },
  ): Promise<SessionMeta> {
    return this.store.renameSession(sessionId, title, opts);
  }

  /**
   * After ≥3 utterances, once, if the title is still default — ask the model
   * for a ≤12-char name. An ask_user answer counts: the user submitted it and
   * the model continued the same turn. Best-effort; never fails the turn.
   */
  private async maybeAutoTitle(sessionId: string): Promise<void> {
    try {
      const meta = await this.store.getMeta(sessionId);
      if (meta.title_source === "user" || meta.title_source === "auto") return;
      if (!isDefaultSessionTitle(meta.title)) return;
      const messages = await this.store.readMessages(sessionId);
      const spoken = messages.filter(
        (message) => !(message.role === "user" && message.name === TASK_NOTIFICATION_NAME),
      );
      if (countAutoTitleTurns(spoken) < AUTO_TITLE_AFTER_USER_TURNS) return;
      const title = await generateSessionTitle({
        provider: this.provider,
        model: this.config.model,
        messages,
        signal: this.abort?.signal,
      });
      const updated = await this.store.renameSession(sessionId, title, {
        source: "auto",
      });
      this.emit({
        type: "session_title",
        session_id: sessionId,
        title: updated.title || title,
        source: "auto",
      });
    } catch {
      // ignore — naming must not break the turn
    }
  }

  private async emitDoneAndMaybeTitle(
    sessionId: string,
    turn_id: string,
    reason: "completed" | "max_steps" | "turn_token_limit" | "context_limit_exceeded" | "read_thrash",
  ): Promise<void> {
    this.emit({ type: "done", turn_id, reason });
    await this.maybeAutoTitle(sessionId);
  }

  /** The model has no usable window: stop before assembly would produce an unsendable request. */
  private async stopForConfigProblem(
    sessionId: string,
    turn_id: string,
    code: TokenResolutionCode,
    message: string,
  ): Promise<void> {
    const notice = `${message}。本轮没有发送请求。`;
    this.emit({ type: "text", turn_id, delta: notice });
    const msgId = newId("msg");
    const traceId = newId("trace");
    if (
      !(await this.persistMessage(turn_id, {
        id: msgId,
        session_id: sessionId,
        turn_id,
        role: "assistant",
        content: notice,
        trace_id: traceId,
        created_at: nowIso(),
      }))
    ) {
      return;
    }
    await this.persistTrace(turn_id, {
      id: traceId,
      session_id: sessionId,
      turn_id,
      type: "context_limit_exceeded",
      message_id: msgId,
      detail: { code, message: notice },
    });
    this.emit({ type: "error", turn_id, message: notice, code });
    this.emit({ type: "done", turn_id, reason: "error" });
  }

  /** The assembled request is over the hard input limit and no degradation ran. */
  private async stopForContextLimit(
    sessionId: string,
    turn_id: string,
    requestId: string,
    breakdown: TokenBreakdown,
    limits: TokenLimits,
    fixed: TokenFixedParts,
  ): Promise<void> {
    const largest = largestFixedPart(fixed);
    const notice = `上下文超出模型可发送的输入上限（估算 ${breakdown.requestTokenEstimate} / ${limits.inputTokenLimit}，最大固定部分是${largest.label}）。没有发送请求。可以调大上下文窗口、去掉附件、减少工具，或新建会话。`;
    this.emit({ type: "text", turn_id, delta: notice });
    const msgId = newId("msg");
    const traceId = newId("trace");
    if (
      !(await this.persistMessage(turn_id, {
        id: msgId,
        session_id: sessionId,
        turn_id,
        role: "assistant",
        content: notice,
        trace_id: traceId,
        created_at: nowIso(),
      }))
    ) {
      return;
    }
    await this.persistTrace(turn_id, {
      id: traceId,
      session_id: sessionId,
      turn_id,
      type: "context_limit_exceeded",
      message_id: msgId,
      detail: {
        request_id: requestId,
        approx_tokens: breakdown.requestTokenEstimate,
        raw_request_tokens: breakdown.rawRequestTokens,
        calibration_factor: breakdown.calibrationFactor,
        estimate_safety_factor: breakdown.estimateSafetyFactor,
        input_token_limit: limits.inputTokenLimit,
        context_target_tokens: limits.contextTargetTokens,
        degrade_level: "blocked",
        breakdown: {
          system_tokens: breakdown.systemTokens,
          tool_schema_tokens: breakdown.toolSchemaTokens,
          media_token_estimate: breakdown.mediaTokenEstimate,
          current_message_tokens: breakdown.currentMessageTokens,
          history_tokens: breakdown.historyTokens,
        },
        largest_fixed: largest.label,
        largest_fixed_tokens: largest.tokens,
        content: notice,
      },
    });
    this.emit({ type: "error", turn_id, message: notice, code: "context_limit_exceeded" });
    await this.emitDoneAndMaybeTitle(sessionId, turn_id, "context_limit_exceeded");
  }


  async deleteSession(sessionId: string): Promise<void> {
    this.taskReminderAssistants.delete(sessionId);
    if (this.watchedSessionId === sessionId) this.watchedSessionId = null;
    this.closedSessions.add(sessionId);
    for (const [noteId, held] of this.noteDirs) {
      if (held.sessionId !== sessionId) continue;
      this.noteDirs.delete(noteId);
      this.releaseDeferredDir(held.outputDir);
    }
    const stopping: Promise<void>[] = [];
    for (const run of this.deferredRuns.values()) {
      if (run.sessionId !== sessionId) continue;
      run.abort.abort();
      stopping.push(run.settled);
    }
    // A stopped subagent still writes its meta and task files. Removing the
    // directory under those writes fails, or leaves a stray tasks/ behind.
    await Promise.race([Promise.all(stopping), new Promise((resolve) => setTimeout(resolve, DEFERRED_STOP_MS))]);
    await this.store.deleteSession(sessionId);
  }

  /** System-prompt addendum for this request. Empty when the open list was touched recently. */
  private async taskReminder(sessionId: string, messages: Message[]): Promise<string | undefined> {
    try {
      const snapshot = await TaskStore.forSession(this.workspacePath, sessionId).list();
      const openCount = snapshot.tasks.filter((task) => task.status !== "completed").length;
      if (
        !shouldRemindTasks({
          messages,
          openTaskCount: openCount,
          assistantCountAtLastReminder: this.taskReminderAssistants.get(sessionId) ?? null,
        })
      ) {
        return undefined;
      }
      this.taskReminderAssistants.set(
        sessionId,
        messages.filter((message) => message.role === "assistant").length,
      );
      return taskReminderText(snapshot.tasks);
    } catch {
      return undefined;
    }
  }

  cancel(): void {
    this.abort?.abort();
  }

  /** True for the whole submit, including permission and ask waits. */
  get isTurnRunning(): boolean {
    return this.running;
  }

  /** Deferred subagents still running after the parent turn returned. */
  hasDeferredWork(): boolean {
    return this.deferredRuns.size > 0;
  }

  /**
   * Fires when this object is idle: no turn and no deferred subagent.
   * The pool drops the object then. A later send builds a new one.
   */
  setIdleListener(listener: (() => void) | null): void {
    this.idleListener = listener;
  }

  /** Abort deferred subagents and wait briefly for their own files to settle. */
  async stopDeferred(): Promise<void> {
    const stopping: Promise<void>[] = [];
    for (const run of this.deferredRuns.values()) {
      run.abort.abort();
      stopping.push(run.settled);
    }
    if (!stopping.length) return;
    await Promise.race([
      Promise.all(stopping),
      new Promise((resolve) => setTimeout(resolve, DEFERRED_STOP_MS)),
    ]);
  }

  private idleListener: (() => void) | null = null;

  private notifyIdle(): void {
    if (this.running || this.deferredRuns.size > 0) return;
    this.idleListener?.();
  }

  /**
   * Background completion. While a turn is running this only appends to the
   * queue. While idle, the watched session starts a continuation turn.
   */
  async postTaskNotification(sessionId: string, input: TaskNotificationInput): Promise<void> {
    const start = await this.enqueueNote(sessionId, input);
    if (!start) return;
    await this.runWake(sessionId);
  }

  /**
   * The session on screen. Pending receipts start a continuation only for this
   * session. Pass null when no session is open. Other sessions wait for submit.
   */
  async watchSession(sessionId: string | null): Promise<void> {
    const start = await this.withInbox(async () => {
      this.watchedSessionId = sessionId;
      if (!sessionId || this.running) return false;
      if (!(await this.inbox.hasPending(sessionId))) return false;
      this.armWake(sessionId);
      return true;
    });
    if (start && sessionId) await this.runWake(sessionId);
  }

  private async enqueueNote(sessionId: string, input: TaskNotificationInput): Promise<boolean> {
    return this.withInbox(async () => {
      const added = await this.inbox.enqueue(sessionId, input);
      if (!added && !(await this.inbox.hasPending(sessionId))) return false;
      if (this.running) {
        if (this.exiting) this.exitWake = true;
        return false;
      }
      if (this.watchedSessionId !== sessionId) return false;
      this.armWake(sessionId);
      return true;
    });
  }

  private armWake(sessionId: string): void {
    this.running = true;
    this.turnKind = "wakeup";
    this.activeSessionId = sessionId;
    this.turnOutcome = "stop";
    this.turnDoneEmitted = false;
    this.exiting = false;
    this.exitWake = false;
  }

  private async runWake(sessionId: string): Promise<void> {
    try {
      await this.executeWake(sessionId);
    } finally {
      await this.settleAfterTurn(sessionId);
      this.abort = null;
      this.skillBodies = [];
      this.turnMemory = EMPTY_TURN_MEMORY;
      this.turnWritesAllowed = false;
      this.batchOutputDirs = [];
    }
  }

  private async executeWake(sessionId: string): Promise<void> {
    this.turnOutcome = "stop";
    this.turnDoneEmitted = false;
    this.turnWritesAllowed = false;
    this.batchOutputDirs = [];
    this.skillBodies = [];
    this.abort = new AbortController();
    const turn_id = newId("turn");
    this.activeTurnId = turn_id;
    this.emit({ type: "inbox_wake", turn_id, session_id: sessionId });
    await this.repairStoredToolCalls(sessionId);
    if (!(await this.persistTrace(turn_id, { session_id: sessionId, turn_id, type: "turn_start" }))) return;
    const extra = await this.intake(sessionId, turn_id, false);
    if (extra === "failed" || extra !== "wrote") {
      if (extra !== "failed") this.turnOutcome = "completed";
      return;
    }
    await this.runModelLoop(sessionId, turn_id);
  }

  private async beginUserTurn(
    sessionId: string,
    text: string,
    images: SubmittedImage[],
    videos: SubmittedVideo[],
    audios: SubmittedAudio[] = [],
    opts?: { allowHold?: boolean },
  ): Promise<boolean> {
    let held = false;
    await this.withInbox(async () => {
      if (this.running && this.turnKind === "wakeup" && this.activeSessionId === sessionId && !this.heldSubmit) {
        if (opts?.allowHold === false) throw new AgentError("A turn is already running", "busy");
        this.heldSubmit = {
          text,
          images,
          videos,
          audios,
          ...(this.turnOptions ? { options: this.turnOptions } : {}),
        };
        if (this.exiting) this.exitWake = true;
        held = true;
        return;
      }
      if (this.running) throw new AgentError("A turn is already running", "busy");
      this.running = true;
      this.turnKind = "user";
      this.activeSessionId = sessionId;
      this.turnOutcome = "stop";
      this.turnDoneEmitted = false;
      this.exiting = false;
      this.exitWake = false;
    });
    return held;
  }

  private async settleAfterTurn(sessionId: string): Promise<void> {
    let follow: string | null = null;
    let completedTurnId: string | null = null;
    let flushTurnId: string | null = null;
    await this.withInbox(async () => {
      const continueHere =
        this.turnOutcome === "completed" &&
        (this.exitWake || this.heldSubmit != null || (await this.inbox.hasPending(sessionId)));
      if (continueHere) {
        this.exiting = false;
        this.exitWake = false;
        this.turnKind = "wakeup";
        follow = sessionId;
        return;
      }
      if (this.turnOutcome === "completed" && !this.turnDoneEmitted && this.activeTurnId) {
        completedTurnId = this.activeTurnId;
      }
      if (this.heldSubmit && this.activeTurnId) flushTurnId = this.activeTurnId;
      const watched = this.watchedSessionId;
      const watchedPending =
        watched != null && watched !== sessionId && (await this.inbox.hasPending(watched));
      this.clearRunning();
      if (watchedPending && watched) {
        this.armWake(watched);
        follow = watched;
      }
    });
    if (flushTurnId) await this.flushHeld(sessionId, flushTurnId);
    if (completedTurnId && follow !== sessionId) {
      await this.emitDoneAndMaybeTitle(sessionId, completedTurnId, "completed");
    }
    if (follow) await this.runWake(follow);
    // After the whole chain, including a wake this turn just started. clearRunning
    // is too early: it runs before that wake, and dropping the slot there would
    // let the next send build a second object on the same transcript.
    this.notifyIdle();
  }

  private clearRunning(): void {
    this.running = false;
    this.turnKind = null;
    this.exiting = false;
    this.exitWake = false;
    this.activeSessionId = null;
    this.activeTurnId = null;
  }

  private async intake(
    sessionId: string,
    turnId: string,
    commitExit: boolean,
  ): Promise<"wrote" | "empty" | "failed"> {
    for (let pass = 0; pass < 3; pass++) {
      const outcome = await this.intakeOnce(sessionId, turnId);
      if (outcome !== "empty") return outcome;
      if (!commitExit) return "empty";
      const retry = await this.withInbox(async () => {
        this.exiting = true;
        const late = this.exitWake || this.heldSubmit != null || (await this.inbox.hasPending(sessionId));
        if (late) {
          this.exiting = false;
          this.exitWake = false;
          return true;
        }
        return false;
      });
      if (!retry) return "empty";
    }
    return "empty";
  }

  private async intakeOnce(sessionId: string, turnId: string): Promise<"wrote" | "empty" | "failed"> {
    const plan = await this.withInbox(async () => {
      const lines = await this.inbox.read(sessionId);
      const messages = await this.store.readMessages(sessionId);
      const next = planDrain(sessionId, lines, messages, turnId);
      if (next.action === "write" && next.appendClaim) await this.inbox.append(sessionId, next.appendClaim);
      return next;
    });
    if (plan.action === "write") {
      if (!(await this.persistMessage(plan.message.turn_id, plan.message))) return "failed";
      this.emit({ type: "task_notification", turn_id: turnId, content: plan.message.content });
      await this.withInbox(async () => {
        await this.inbox.append(sessionId, { op: "consumed", message_id: plan.message.id });
      });
      await this.releaseCoveredDirs(sessionId);
      return (await this.flushHeld(sessionId, turnId)) === "failed" ? "failed" : "wrote";
    }
    if (plan.action === "consume_only") {
      await this.withInbox(async () => {
        await this.inbox.append(sessionId, { op: "consumed", message_id: plan.messageId });
      });
      await this.releaseCoveredDirs(sessionId);
      const held = await this.flushHeld(sessionId, turnId);
      if (held === "failed") return "failed";
      if (plan.callModel || held === "wrote") return "wrote";
      return "empty";
    }
    const held = await this.flushHeld(sessionId, turnId);
    if (held === "failed") return "failed";
    return held === "wrote" ? "wrote" : "empty";
  }

  private async flushHeld(sessionId: string, turnId: string): Promise<"wrote" | "none" | "failed"> {
    const held = await this.withInbox(async () => {
      const next = this.heldSubmit;
      this.heldSubmit = null;
      return next;
    });
    if (!held) return "none";
    const storedImages = [];
    for (const image of held.images) {
      storedImages.push(await this.store.saveImage(sessionId, image.mime as ImageMime, image.base64));
    }
    const storedVideos = [];
    for (const video of held.videos) {
      storedVideos.push(await this.store.saveVideo(sessionId, video.mime, video.base64));
    }
    const storedAudios = [];
    for (const audio of held.audios ?? []) {
      storedAudios.push(await this.store.saveAudio(sessionId, audio.mime, audio.base64));
    }
    const userMsgId = newId("msg");
    const userTraceId = newId("trace");
    const ok = await this.persistMessage(turnId, {
      id: userMsgId,
      session_id: sessionId,
      turn_id: turnId,
      role: "user",
      content: held.text,
      ...(storedImages.length ? { images: storedImages } : {}),
      ...(storedVideos.length ? { videos: storedVideos } : {}),
      ...(storedAudios.length ? { audios: storedAudios } : {}),
      trace_id: userTraceId,
      created_at: nowIso(),
    });
    if (!ok) {
      await this.withInbox(async () => {
        if (!this.heldSubmit) this.heldSubmit = held;
      });
      return "failed";
    }
    if (
      !(await this.persistTrace(turnId, {
        id: userTraceId,
        session_id: sessionId,
        turn_id: turnId,
        type: "user_message",
        message_id: userMsgId,
        detail: {
          content_chars: held.text.length,
          image_count: storedImages.length,
          video_count: storedVideos.length,
          audio_count: storedAudios.length,
          held: true,
        },
      }))
    ) {
      return "failed";
    }
    this.skillBodies = await this.loadSkillBodiesQuiet(held.text);
    this.emit({ type: "held_user", turn_id: turnId, session_id: sessionId });
    return "wrote";
  }

  private async withInbox<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.inboxChain;
    let release!: () => void;
    this.inboxChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  readSessionImage(sessionId: string, relativePath: string): Promise<string> {
    return this.store.readImageDataUrl(sessionId, relativePath);
  }

  async submit(
    sessionId: string,
    text: string,
    images?: SubmittedImage[],
    videos?: SubmittedVideo[],
    audios?: SubmittedAudio[],
    options?: TurnSubmitOptions,
  ): Promise<void> {
    const trimmed = text.trim();
    const incoming = images ?? [];
    const incomingVideos = videos ?? [];
    const incomingAudios = audios ?? [];
    this.turnOptions = normalizeTurnOptions(options);
    if (this.config.kind === "image" && !trimmed) {
      throw new AgentError("生图请先输入提示词", "bad_request");
    }
    if (this.config.kind === "video" && !trimmed) {
      throw new AgentError("生视频请先输入提示词", "bad_request");
    }
    if (this.config.kind === "tts" && !trimmed) {
      throw new AgentError("语音合成请先输入文本", "bad_request");
    }
    if (this.config.kind === "asr" && incomingAudios.length === 0) {
      throw new AgentError("语音识别请先添加一段音频", "bad_request");
    }
    if (!trimmed && incoming.length === 0 && incomingVideos.length === 0 && incomingAudios.length === 0) {
      throw new AgentError("Empty message", "empty");
    }
    this.assertAttachmentCounts(incoming.length, incomingVideos.length, incomingAudios.length);
    await releaseTasksInterruptedByRestart(this.workspacePath, sessionId);
    const held = await this.beginUserTurn(sessionId, trimmed, incoming, incomingVideos, incomingAudios);
    if (held) {
      this.turnOptions = null;
      return;
    }
    try {
      const storedImages = [];
      for (const image of incoming) {
        storedImages.push(await this.store.saveImage(sessionId, image.mime as ImageMime, image.base64));
      }
      const storedVideos = [];
      for (const video of incomingVideos) {
        storedVideos.push(await this.store.saveVideo(sessionId, video.mime, video.base64));
      }
      const storedAudios = [];
      for (const audio of incomingAudios) {
        storedAudios.push(
          await this.store.saveAudio(sessionId, audio.mime, audio.base64, { maxBytes: MAX_AUDIO_BYTES }),
        );
      }
      await this.executeUserTurn(sessionId, trimmed, storedImages, storedVideos, storedAudios);
    } finally {
      await this.settleAfterTurn(sessionId);
      this.abort = null;
      this.turnOptions = null;
      this.skillBodies = [];
      this.turnMemory = EMPTY_TURN_MEMORY;
      this.turnWritesAllowed = false;
      this.batchOutputDirs = [];
    }
  }

  /** Send the original question again. Media must already live in this session. */
  async replay(
    sessionId: string,
    text: string,
    images: ImageAttachment[] = [],
    videos: VideoAttachment[] = [],
    audios: AudioAttachment[] = [],
    options?: TurnSubmitOptions,
  ): Promise<void> {
    const trimmed = text.trim();
    const incoming = images ?? [];
    const incomingVideos = videos ?? [];
    const incomingAudios = audios ?? [];
    this.turnOptions = normalizeTurnOptions(options);
    if (this.config.kind === "image" && !trimmed) {
      throw new AgentError("生图请先输入提示词", "bad_request");
    }
    if (this.config.kind === "video" && !trimmed) {
      throw new AgentError("生视频请先输入提示词", "bad_request");
    }
    if (this.config.kind === "tts" && !trimmed) {
      throw new AgentError("语音合成请先输入文本", "bad_request");
    }
    if (this.config.kind === "asr" && incomingAudios.length === 0) {
      throw new AgentError("语音识别请先添加一段音频", "bad_request");
    }
    if (!trimmed && incoming.length === 0 && incomingVideos.length === 0 && incomingAudios.length === 0) {
      throw new AgentError("Empty message", "empty");
    }
    this.assertAttachmentCounts(incoming.length, incomingVideos.length, incomingAudios.length);
    const storedImages = await this.reuseStoredImages(sessionId, incoming);
    const storedVideos = await this.reuseStoredVideos(sessionId, incomingVideos);
    const storedAudios = await this.reuseStoredAudios(sessionId, incomingAudios);
    await releaseTasksInterruptedByRestart(this.workspacePath, sessionId);
    await this.beginUserTurn(sessionId, trimmed, [], [], [], { allowHold: false });
    try {
      await this.executeUserTurn(sessionId, trimmed, storedImages, storedVideos, storedAudios);
    } finally {
      await this.settleAfterTurn(sessionId);
      this.abort = null;
      this.turnOptions = null;
      this.skillBodies = [];
      this.turnMemory = EMPTY_TURN_MEMORY;
      this.turnWritesAllowed = false;
      this.batchOutputDirs = [];
    }
  }

  private async reuseStoredImages(sessionId: string, images: ImageAttachment[]): Promise<ImageAttachment[]> {
    const stored: ImageAttachment[] = [];
    for (const image of images) {
      const mime = image?.mime;
      const id = image?.id;
      const path = image?.path;
      if (mime !== "image/png" && mime !== "image/jpeg" && mime !== "image/webp" && mime !== "image/gif") {
        throw new AgentError("Unsupported image type", "bad_image");
      }
      if (typeof id !== "string" || !/^img_[a-f0-9]+$/.test(id)) {
        throw new AgentError("Invalid image", "bad_image");
      }
      const ext = mime === "image/jpeg" ? "jpg" : mime.slice("image/".length);
      const expected = `images/${id}.${ext}`;
      if (path !== expected) throw new AgentError("Invalid image path", "bad_image");
      try {
        await this.store.readImageForSend(sessionId, path);
      } catch {
        throw new AgentError("Image file is missing", "bad_image");
      }
      stored.push({ id, mime, path });
    }
    return stored;
  }

  private async reuseStoredVideos(sessionId: string, videos: VideoAttachment[]): Promise<VideoAttachment[]> {
    const stored: VideoAttachment[] = [];
    for (const video of videos) {
      const mime = video?.mime;
      const id = video?.id;
      const path = video?.path;
      if (mime !== "video/mp4" && mime !== "video/webm" && mime !== "video/quicktime") {
        throw new AgentError("Unsupported video type", "bad_video");
      }
      if (typeof id !== "string" || !/^vid_[a-f0-9]+$/.test(id)) {
        throw new AgentError("Invalid video", "bad_video");
      }
      const ext = mime === "video/quicktime" ? "mov" : mime.slice("video/".length);
      const expected = `videos/${id}.${ext}`;
      if (path !== expected) throw new AgentError("Invalid video path", "bad_video");
      try {
        await this.store.readVideoForSend(sessionId, path);
      } catch {
        throw new AgentError("Video file is missing", "bad_video");
      }
      stored.push({ id, mime, path });
    }
    return stored;
  }

  private async reuseStoredAudios(sessionId: string, audios: AudioAttachment[]): Promise<AudioAttachment[]> {
    const stored: AudioAttachment[] = [];
    for (const audio of audios) {
      const mime = audio?.mime;
      const id = audio?.id;
      const path = audio?.path;
      const allowed: AudioMime[] = ["audio/mpeg", "audio/wav", "audio/webm", "audio/mp4", "audio/ogg"];
      if (!allowed.includes(mime as AudioMime)) {
        throw new AgentError("Unsupported audio type", "bad_audio");
      }
      if (typeof id !== "string" || !/^aud_[a-f0-9]+$/.test(id)) {
        throw new AgentError("Invalid audio", "bad_audio");
      }
      const ext =
        mime === "audio/mpeg"
          ? "mp3"
          : mime === "audio/wav"
            ? "wav"
            : mime === "audio/webm"
              ? "webm"
              : mime === "audio/ogg"
                ? "ogg"
                : "m4a";
      const expected = `audios/${id}.${ext}`;
      if (path !== expected) throw new AgentError("Invalid audio path", "bad_audio");
      try {
        await this.store.readAudioForSend(sessionId, path);
      } catch {
        throw new AgentError("Audio file is missing", "bad_audio");
      }
      stored.push({ id, mime: mime as AudioMime, path });
    }
    return stored;
  }

  private async executeUserTurn(
    sessionId: string,
    trimmed: string,
    storedImages: ImageAttachment[],
    storedVideos: VideoAttachment[] = [],
    storedAudios: AudioAttachment[] = [],
  ): Promise<void> {
    this.turnWritesAllowed = false;
    this.batchOutputDirs = [];
    this.abort = new AbortController();
    const turn_id = newId("turn");
    this.activeTurnId = turn_id;
    try {
      this.skillBodies = await this.loadSkillBodies(trimmed);
      // Close any orphaned tool_calls from a prior crash/storage failure before
      // appending the new user message (append-only jsonl needs them at the end).
      await this.repairStoredToolCalls(sessionId);

      if (!(await this.persistTrace(turn_id, { session_id: sessionId, turn_id, type: "turn_start" }))) {
        return;
      }
      if ((await this.intake(sessionId, turn_id, false)) === "failed") return;
      const userMsgId = newId("msg");
      const userTraceId = newId("trace");
      const userMsg: Message = {
        id: userMsgId,
        session_id: sessionId,
        turn_id,
        role: "user",
        content: trimmed,
        ...(storedImages.length ? { images: storedImages } : {}),
        ...(storedVideos.length ? { videos: storedVideos } : {}),
        ...(storedAudios.length ? { audios: storedAudios } : {}),
        trace_id: userTraceId,
        created_at: nowIso(),
      };
      if (!(await this.persistMessage(turn_id, userMsg))) return;
      if (
        !(await this.persistTrace(turn_id, {
          id: userTraceId,
          session_id: sessionId,
          turn_id,
          type: "user_message",
          message_id: userMsgId,
          detail: {
            content_chars: trimmed.length,
            image_count: storedImages.length,
            video_count: storedVideos.length,
            audio_count: storedAudios.length,
          },
        }))
      ) {
        return;
      }

      await this.runModelLoop(sessionId, turn_id);
    } finally {
      this.turnWritesAllowed = false;
      this.batchOutputDirs = [];
      this.currentReadTurnId = null;
      this.turnLimits = null;
    }
  }

  /** Freeze this turn's tool list. A later connect or disconnect shows up on the next turn. */
  private pinTurnTools(): void {
    const extra = this.mcp?.currentTools() ?? [];
    this.tools = extra.length ? this.baseTools.merge(extra) : this.baseTools;
  }

  /** Read once per turn, next to the tool snapshot. A note written during the turn shows up next turn. */
  private async loadTurnMemory(): Promise<void> {
    try {
      this.turnMemory = this.memory ? await snapshotTurnMemory(this.memory) : EMPTY_TURN_MEMORY;
    } catch {
      this.turnMemory = EMPTY_TURN_MEMORY;
    }
  }

  private async summarizeForCompact(req: {
    prompt: string;
    maxTokens: number;
    signal?: AbortSignal;
  }): Promise<{ text: string; usage?: { promptTokens?: number; completionTokens?: number } }> {
    let text = "";
    let usage: { promptTokens?: number; completionTokens?: number } | undefined;
    for await (const chunk of this.provider.chatStream({
      messages: [
        { role: "system", content: "Write a compact conversation summary. TEXT ONLY. Do not call tools." },
        { role: "user", content: req.prompt },
      ],
      tools: [],
      model: this.config.model,
      maxTokens: req.maxTokens ?? SUMMARY_MAX_TOKENS,
      signal: req.signal,
    })) {
      if (chunk.type === "text" && chunk.text) text += chunk.text;
      else if (chunk.type === "usage" && chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens,
          completionTokens: chunk.usage.completion_tokens,
        };
      }
    }
    return { text, usage };
  }

  /** One model loop. The caller has already appended the user message this request should answer. */
  private async runModelLoop(sessionId: string, turn_id: string): Promise<void> {
    if (await this.routeByKind(sessionId, turn_id)) return;
    this.pinTurnTools();
    await this.loadTurnMemory();
    this.turnMap = null;
    this.compactAttempts = 0;
    this.contextWarned = false;
    this.compactThrashWarned = false;
    this.currentReadTurnId = turn_id;
    this.readGuard.resetTurn();
    this.readThrash.resetTurn();
    let steps = 0;
    /** Replies in a row, this turn, that each made exactly one tool call. See batchReminder.ts. */
    let singleCallStreak = 0;
    this.lastReadKey = undefined;
    while (true) {
        if (!this.abort) return;
        if (this.abort.signal.aborted) {
          await this.handleCancel(sessionId, turn_id, "");
          return;
        }

        this.emit({ type: "status", turn_id, phase: "assembling" });
        const loopHistory = await this.store.readMessages(sessionId);
        const currentUser = loopHistory[loopHistory.length - 1]!;
        const installedSkills = (await listInstalledSkills(this.skillsRoot)).filter((skill) => skill.enabled);
        const taskNote = await this.taskReminder(sessionId, loopHistory);
        const extraSystem = [taskNote, batchReminderText(singleCallStreak)].filter(Boolean).join("\n\n") || undefined;
        const systemInput: SystemContentInput = {
          systemPrompt: this.systemPrompt,
          memory: this.turnMemory.block,
          installedSkills,
          skillBodies: this.skillBodies,
          extraSystem,
        };
        const fingerprint = toolsFingerprint(this.tools.listDefinitions());
        const calibrationFactor = this.calibration.factorFor(this.config.baseUrl, this.config.model);
        const fixed: TokenFixedParts = {
          systemTokens: estimateTextTokens(buildSystemContent(systemInput)),
          toolSchemaTokens: estimateJsonTokens(JSON.stringify(fingerprint.tools)),
          mediaTokenEstimate: mediaTokenEstimateOfMessage(currentUser),
          currentMessageTokens: messageTokenCost(currentUser),
        };
        const resolution = resolveTokenLimits({ model: this.config, fixed, mode: "normal" });
        if (!resolution.ok) {
          await this.stopForConfigProblem(sessionId, turn_id, resolution.code, resolution.message);
          return;
        }
        const limits = resolution.limits;
        const preparedContext = await prepareContext({
          history: loopHistory.slice(0, -1),
          currentUser,
          fixedTokens: fixed.systemTokens + fixed.toolSchemaTokens,
          limits,
          currentTurnId: turn_id,
          compactAttempts: this.compactAttempts,
          summary: (req) => this.summarizeForCompact(req),
          summaryStore: createSummaryStore(this.workspacePath),
          retention: this.retention,
          signal: this.abort.signal,
        });
        if (preparedContext.level === "summary") this.compactAttempts += 1;
        if (!this.contextWarned && preparedContext.preTokens > limits.compactWarnTokens) {
          this.contextWarned = true;
          this.emit({
            type: "context_warning",
            turn_id,
            code: "context_high",
            message: `上下文已超过警告线（${preparedContext.preTokens}/${limits.compactWarnTokens} tokens），接近压缩触发点。`,
            used_tokens: preparedContext.preTokens,
            warn_tokens: limits.compactWarnTokens,
          });
        }
        if (preparedContext.traceReason === "compact_thrash" && !this.compactThrashWarned) {
          this.compactThrashWarned = true;
          this.emit({
            type: "context_warning",
            turn_id,
            code: "compact_thrash",
            message: "上下文反复回填，已改用确定性裁剪",
            used_tokens: preparedContext.preTokens,
            warn_tokens: limits.compactWarnTokens,
          });
        }
        if (preparedContext.level !== "normal") {
          const traceType = preparedContext.traceReason === "compact_thrash" ? "compact_thrash" : "compact";
          if (
            !(await this.persistTrace(turn_id, {
              session_id: sessionId,
              turn_id,
              type: traceType,
              detail: {
                pre_tokens: preparedContext.preTokens,
                post_tokens: preparedContext.postTokens,
                level: preparedContext.level,
                summary_tokens: preparedContext.summaryTokens,
                fallback: preparedContext.level === "fallback",
                reason: preparedContext.traceReason,
              },
            }))
          ) {
            return;
          }
        }
        this.turnLimits = limits;
        const ctx = assembleContext({
          ...systemInput,
          history: preparedContext.history,
          currentUser,
          budget: {
            historyTokenLimit: limits.historyTokenLimit,
            toolResultKeepTokens: limits.toolResultKeepTokens,
          },
          retention: this.retention,
        });

        this.emit({ type: "status", turn_id, phase: "llm" });
        // Lightweight request meta only — full assembled payload is a separate concern.
        const requestId = newId("trace");
        const prepared = await prepareOutbound(
          ctx.messages,
          async (relativePath) => {
            try {
              return await this.store.readImageForSend(sessionId, relativePath);
            } catch {
              return null;
            }
          },
          async (relativePath) => {
            try {
              return await this.store.readVideoForSend(sessionId, relativePath);
            } catch {
              return null;
            }
          },
        );
        const apiMessages = prepared.messages;
        const initialBreakdown = estimateRequestTokens({
          messages: apiMessages,
          toolsWire: fingerprint.tools,
          media: outboundMediaCounts(apiMessages),
          calibrationFactor,
        });
        const degraded = await runFourLayerDegradation({
          sessionId,
          turnId: turn_id,
          requestId,
          workspacePath: this.workspacePath,
          rawMessages: [...preparedContext.history, currentUser],
          sourceIndices: ctx.sourceIndices,
          prepared: {
            messages: apiMessages,
            sentImages: prepared.sentImages,
            media: outboundMediaCounts(apiMessages),
          },
          tools: this.tools.listDefinitions(),
          toolsWire: fingerprint.tools,
          model: this.config,
          limits,
          calibrationFactor,
          retention: this.retention,
        });
        if (degraded.kind === "blocked") {
          await this.stopForContextLimit(
            sessionId,
            turn_id,
            requestId,
            degraded.breakdown,
            degraded.limits,
            {
              systemTokens: degraded.breakdown.systemTokens,
              toolSchemaTokens: degraded.breakdown.toolSchemaTokens,
              mediaTokenEstimate: degraded.breakdown.mediaTokenEstimate,
              currentMessageTokens: degraded.breakdown.currentMessageTokens,
            },
          );
          return;
        }
        const sendMessages = degraded.messages;
        const sendTools = degraded.tools;
        const sendBreakdown: TokenBreakdown =
          degraded.level === "normal" ? initialBreakdown : degraded.breakdown;
        const activeLimits = degraded.level === "normal" ? limits : degraded.limits;
        this.turnLimits = activeLimits;
        const sendFingerprint = toolsFingerprint(sendTools);
        if (
          !(await this.persistContext(turn_id, {
            sessionId,
            id: requestId,
            turnId: turn_id,
            model: this.config.model,
            toolsSha256: sendFingerprint.sha256,
            tools: sendFingerprint.tools,
            messages: projectAuditMessages(sendMessages, degraded.sentImages),
          }))
        ) {
          return;
        }
        if (
          !(await this.persistTrace(turn_id, {
            id: requestId,
            session_id: sessionId,
            turn_id,
            type: "llm_request",
            detail: {
              model: this.config.model,
              message_count: sendMessages.length,
              approx_tokens: sendBreakdown.requestTokenEstimate,
              raw_request_tokens: sendBreakdown.rawRequestTokens,
              calibration_factor: sendBreakdown.calibrationFactor,
              estimate_safety_factor: sendBreakdown.estimateSafetyFactor,
              input_token_limit: activeLimits.inputTokenLimit,
              context_target_tokens: activeLimits.contextTargetTokens,
              degrade_level: degraded.level,
              breakdown: {
                system_tokens: sendBreakdown.systemTokens,
                tool_schema_tokens: sendBreakdown.toolSchemaTokens,
                media_token_estimate: sendBreakdown.mediaTokenEstimate,
                current_message_tokens: sendBreakdown.currentMessageTokens,
                history_tokens: sendBreakdown.historyTokens,
              },
              image_count: degraded.sentImages.reduce((n, row) => n + row.length, 0),
              context_id: requestId,
            },
          }))
        ) {
          return;
        }

        let assistantText = "";
        let reasoningText = "";
        const toolCalls: ToolCall[] = [];
        const llmWarnings: string[] = [];
        let usage:
          | { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
          | undefined;
        let llmError: string | undefined;

        try {
          for await (const chunk of this.provider.chatStream({
            messages: sendMessages,
            tools: sendTools,
            model: this.config.model,
            maxTokens: activeLimits.activeOutputTokens,
            signal: this.abort.signal,
          })) {
            if (this.abort.signal.aborted) break;
            if (chunk.type === "text" && chunk.text) {
              assistantText += chunk.text;
              this.emit({ type: "text", turn_id, delta: chunk.text });
            } else if (chunk.type === "reasoning" && chunk.text) {
              reasoningText += chunk.text;
              this.emit({ type: "reasoning", turn_id, delta: chunk.text });
            } else if (chunk.type === "tool_call_delta" && chunk.tool_call) {
              const call = renameLegacySubagentCall(chunk.tool_call);
              toolCalls.push(call);
              this.emit({ type: "tool_call", turn_id, tool_call: call });
            } else if (chunk.type === "usage") {
              usage = chunk.usage;
            } else if (chunk.type === "warning" && chunk.warning) {
              llmWarnings.push(chunk.warning);
            } else if (chunk.type === "error") {
              llmError = chunk.error ?? "llm error";
            }
          }
        } catch (err) {
          if (!this.abort.signal.aborted) llmError = String(err);
        }

        for (const warning of llmWarnings) {
          if (
            !(await this.persistTrace(turn_id, {
              session_id: sessionId,
              turn_id,
              type: "llm_warning",
              request_id: requestId,
              detail: { message: warning },
            }))
          ) {
            return;
          }
        }

        // Abort during stream: keep partial text, do NOT persist tool_calls or execute them.
        if (this.abort.signal.aborted) {
          await this.handleCancel(sessionId, turn_id, assistantText);
          return;
        }

        if (llmError) {
          if (
            !(await this.persistTrace(turn_id, {
              session_id: sessionId,
              turn_id,
              type: "llm_error",
              request_id: requestId,
              error: llmError,
              token_usage: usage,
            }))
          ) {
            return;
          }
          this.emit({ type: "error", turn_id, message: llmError, code: "llm_error" });
          this.emit({ type: "done", turn_id, reason: "error" });
          return;
        }

        if (usage && usage.prompt_tokens != null) {
          void this.calibration.update(
            this.config.baseUrl,
            this.config.model,
            usage.prompt_tokens,
            sendBreakdown.rawRequestTokens,
          );
        }

        const assistantMsgId = newId("msg");
        const assistantTraceId = newId("trace");
        const storedCalls = toolCalls.length
          ? await toolCallsForStorage({ workspacePath: this.workspacePath, sessionId }, toolCalls)
          : undefined;
        const finalMap = toolCalls.length === 0 ? this.turnMap : null;
        const assistantMsg: Message = {
          id: assistantMsgId,
          session_id: sessionId,
          turn_id,
          role: "assistant",
          content: assistantText,
          tool_calls: storedCalls,
          trace_id: assistantTraceId,
          ...(finalMap ? { map: finalMap } : {}),
          created_at: nowIso(),
        };
        if (!(await this.persistMessage(turn_id, assistantMsg))) return;
        if (finalMap) {
          this.turnMap = null;
          this.emit({ type: "map_view", turn_id, message_id: assistantMsgId, map: finalMap });
        }
        if (
          !(await this.persistTrace(turn_id, {
            id: assistantTraceId,
            session_id: sessionId,
            turn_id,
            type: "llm_response",
            message_id: assistantMsgId,
            request_id: requestId,
            token_usage: usage,
            detail: {
              content: assistantText,
              tool_calls: storedCalls,
              calibrated: usage?.prompt_tokens != null,
              ...(reasoningText ? { reasoning: reasoningText } : {}),
            },
          }))
        ) {
          // Assistant with tool_calls already on disk — close them so the next
          // submit does not 400. persistTrace already emitted done(error).
          if (toolCalls.length) {
            await this.appendSyntheticToolResultsBestEffort(
              sessionId,
              turn_id,
              toolCalls,
              SYNTHETIC_INTERRUPTED_TOOL,
            );
          }
          return;
        }

        if (toolCalls.length === 0) {
          singleCallStreak = 0;
          const extra = await this.intake(sessionId, turn_id, true);
          if (extra === "failed") return;
          if (extra === "wrote") {
            // The model had finished. This extra request is a continuation, so a
            // typed message can wait and go out after the receipt.
            this.turnKind = "wakeup";
            this.emit({ type: "inbox_wake", turn_id, session_id: sessionId });
            continue;
          }
          this.turnOutcome = "completed";
          return;
        }

        if (steps >= this.config.maxSteps) {
          // Close open tool_calls with synthetic errors so history stays
          // OpenAI-valid for a subsequent user turn ("continue").
          const skipContent = `Skipped: reached max tool steps (${this.config.maxSteps}). Tool was not executed.`;
          const closed = await this.closeToolCallsWithPersist(
            sessionId,
            turn_id,
            toolCalls,
            skipContent,
            { skipped_max_steps: true },
          );
          if (!closed) return;

          const notice = `Reached max tool steps (${this.config.maxSteps}). Stopped. Continue or change your instruction.`;
          this.emit({ type: "text", turn_id, delta: notice });
          const noticeMsgId = newId("msg");
          const noticeTraceId = newId("trace");
          if (
            !(await this.persistMessage(turn_id, {
              id: noticeMsgId,
              session_id: sessionId,
              turn_id,
              role: "assistant",
              content: notice,
              trace_id: noticeTraceId,
              created_at: nowIso(),
            }))
          ) {
            return;
          }
          if (
            !(await this.persistTrace(turn_id, {
              id: noticeTraceId,
              session_id: sessionId,
              turn_id,
              type: "max_steps",
              message_id: noticeMsgId,
              detail: { maxSteps: this.config.maxSteps, content: notice },
            }))
          ) {
            return;
          }
          await this.emitDoneAndMaybeTitle(sessionId, turn_id, "max_steps");
          return;
        }

        steps += 1;
        singleCallStreak = toolCalls.length === 1 ? singleCallStreak + 1 : 0;
        const stop = await this.runToolBatch(sessionId, turn_id, toolCalls, steps);
        if (stop) return;
        if ((await this.intake(sessionId, turn_id, false)) === "failed") return;
    }
  }

  private async loadSkillBodies(text: string): Promise<SkillBodyAttachment[]> {
    const bodies: SkillBodyAttachment[] = [];
    for (const name of extractSkillTokens(text)) {
      const result = await readInstalledSkillFile(
        name,
        undefined,
        this.config.maxReadChars,
        this.skillsRoot,
      );
      if (result.is_error || !result.directory) {
        const missing = result.content.startsWith("未找到技能");
        const disabled = result.content === `技能 ${name} 已停用`;
        throw new AgentError(
          missing
            ? `未知技能 /${name}`
            : disabled
              ? `技能 /${name} 已停用`
              : `无法读取技能 /${name}：${result.content}`,
          "unknown_skill",
        );
      }
      bodies.push({ name, directory: result.directory, body: result.content });
    }
    return bodies;
  }

  /** Held text during a continuation. A missing or disabled name is skipped. */
  private async loadSkillBodiesQuiet(text: string): Promise<SkillBodyAttachment[]> {
    const bodies: SkillBodyAttachment[] = [];
    for (const name of extractSkillTokens(text)) {
      const result = await readInstalledSkillFile(
        name,
        undefined,
        this.config.maxReadChars,
        this.skillsRoot,
      );
      if (result.is_error || !result.directory) continue;
      bodies.push({ name, directory: result.directory, body: result.content });
    }
    return bodies;
  }

  /**
   * Run one assistant tool batch. Agent calls before the first ask_user run together.
   * @returns true when the submit must stop (cancel, storage failure).
   */
  private async runToolBatch(
    sessionId: string,
    turn_id: string,
    incoming: ToolCall[],
    step: number,
  ): Promise<boolean> {
    const settled = new Set<string>();
    const toolCalls: ToolCall[] = [];
    for (const tc of incoming) {
      const prepared = await toolCallForExecution(
        { workspacePath: this.workspacePath, sessionId },
        tc,
      );
      if (!prepared.ok) {
        const stored = await this.persistToolOutcome(
          sessionId,
          turn_id,
          tc,
          { content: prepared.error, is_error: true },
          { tool: tc.function.name },
        );
        if (stored === "storage_failed") return true;
        settled.add(tc.id);
        continue;
      }
      toolCalls.push(prepared.call);
    }
    const claimed: string[] = [];
    for (const tc of toolCalls) {
      if (tc.function.name === ASK_USER_TOOL_NAME) break;
      if (tc.function.name !== AGENT_TOOL_NAME) continue;
      const parsed = parseAgentCall(tc.function.arguments);
      if (!parsed.ok || parsed.call.subagent_type !== "worker" || !parsed.call.output_dir) continue;
      if (claimed.some((dir) => outputDirsOverlap(dir, parsed.call.output_dir!))) continue;
      if (this.deferredOutputDirs.some((dir) => outputDirsOverlap(dir, parsed.call.output_dir!))) continue;
      claimed.push(parsed.call.output_dir);
    }
    this.batchOutputDirs = [...claimed, ...this.deferredOutputDirs];
    try {
      for (let i = 0; i < toolCalls.length; i++) {
        const tc = toolCalls[i]!;
        if (settled.has(tc.id)) continue;
        // Anything that is not a read ends a run of repeated reads, so a read after a write is never a repeat.
        if (!isParallelReadCall(tc.function.name, tc.function.arguments)) this.lastReadKey = undefined;
        if (this.abort!.signal.aborted) {
          await this.handleCancel(
            sessionId,
            turn_id,
            "",
            toolCalls.filter((call) => !settled.has(call.id)),
          );
          return true;
        }

        if (isParallelReadCall(tc.function.name, tc.function.arguments)) {
          // Consecutive read-only calls run together. A write, ask_user, or subagent
          // ends the run, so every read still sees the writes that came before it.
          const reads: ToolCall[] = [];
          for (let j = i; j < toolCalls.length; j++) {
            const next = toolCalls[j]!;
            if (settled.has(next.id)) continue;
            if (!isParallelReadCall(next.function.name, next.function.arguments)) break;
            reads.push(next);
          }
          if (reads.length > 1) {
            const outcome = await this.runReadGroup(sessionId, turn_id, reads, step);
            for (const call of reads) settled.add(call.id);
            if (typeof outcome === "object" && "stopped" in outcome) {
              const closed = await this.closeToolCallsWithPersist(
                sessionId,
                turn_id,
                toolCalls.filter((call) => !settled.has(call.id)),
                outcome.stopped.note,
                { read_thrash: true },
              );
              if (!closed) return true;
              await this.emitReadThrashStop(sessionId, turn_id, outcome.stopped);
              return true;
            }
            if (outcome === "storage_failed") {
              await this.repairStoredToolCalls(sessionId);
              return true;
            }
            if (this.abort!.signal.aborted) {
              await this.handleCancel(
                sessionId,
                turn_id,
                "",
                toolCalls.filter((call) => !settled.has(call.id)),
              );
              return true;
            }
            continue;
          }
        }

        if (tc.function.name === AGENT_TOOL_NAME) {
          const group: ToolCall[] = [];
          for (let j = i; j < toolCalls.length; j++) {
            const next = toolCalls[j]!;
            if (next.function.name === ASK_USER_TOOL_NAME) break;
            if (next.function.name === AGENT_TOOL_NAME && !settled.has(next.id)) group.push(next);
          }
          const outcome = await this.runAgentGroup(sessionId, turn_id, group);
          for (const call of group) settled.add(call.id);
          if (outcome === "storage_failed") {
            await this.repairStoredToolCalls(sessionId);
            return true;
          }
          if (outcome === "stop") {
            await this.handleCancel(
              sessionId,
              turn_id,
              "",
              toolCalls.filter((call) => !settled.has(call.id)),
            );
            return true;
          }
          continue;
        }

        const result = await this.runAuthorizedTool(sessionId, turn_id, tc, step);
        settled.add(tc.id);
        if (typeof result === "object" && "stopped" in result) {
          const closed = await this.closeToolCallsWithPersist(
            sessionId,
            turn_id,
            toolCalls.filter((call) => !settled.has(call.id)),
            result.stopped.note,
            { read_thrash: true },
          );
          if (!closed) return true;
          await this.emitReadThrashStop(sessionId, turn_id, result.stopped);
          return true;
        }
        if (result === "storage_failed") {
          await this.repairStoredToolCalls(sessionId);
          return true;
        }
        if (result === "cancelled") {
          await this.handleCancel(
            sessionId,
            turn_id,
            "",
            toolCalls.filter((call) => !settled.has(call.id)),
          );
          return true;
        }
        if (result === "asked") {
          const pending = toolCalls.filter((call) => !settled.has(call.id));
          const closed = await this.closeToolCallsWithPersist(
            sessionId,
            turn_id,
            pending,
            ASK_SKIPPED_CONTENT,
            { skipped_after_ask: true },
          );
          if (!closed) return true;
          break;
        }
        if (this.abort!.signal.aborted) {
          await this.handleCancel(
            sessionId,
            turn_id,
            "",
            toolCalls.filter((call) => !settled.has(call.id)),
          );
          return true;
        }
      }
      return false;
    } finally {
      this.batchOutputDirs = [];
    }
  }

  /**
   * Approve worker calls one at a time, then run every accepted subagent together.
   * Each call in `calls` has a tool result when this returns, unless storage failed.
   */
  private async runAgentGroup(
    sessionId: string,
    turn_id: string,
    calls: ToolCall[],
  ): Promise<"ok" | "stop" | "storage_failed"> {
    const persisted = new Set<string>();
    const ready: { tc: ToolCall; call: AgentCall }[] = [];
    const dirs: string[] = [];

    const persist = async (
      tc: ToolCall,
      result: ToolResult,
      detail: Record<string, unknown>,
    ): Promise<"ok" | "storage_failed"> => {
      const stored = await this.enqueueParentWrite(() =>
        this.persistToolOutcome(sessionId, turn_id, tc, result, detail),
      );
      if (stored === "ok") persisted.add(tc.id);
      return stored;
    };

    const cancelUnpersisted = async (): Promise<"stop" | "storage_failed"> => {
      const rest = calls.filter((call) => !persisted.has(call.id));
      const closed = await this.closeToolCallsWithPersist(
        sessionId,
        turn_id,
        rest,
        CANCELLED_TOOL_CONTENT,
        { cancelled: true },
      );
      for (const call of rest) persisted.add(call.id);
      return closed ? "stop" : "storage_failed";
    };

    for (const tc of calls) {
      if (this.abort?.signal.aborted) return cancelUnpersisted();
      const parsed = parseAgentCall(tc.function.arguments);
      if (!parsed.ok) {
        const stored = await persist(tc, { content: parsed.error, is_error: true }, { tool: AGENT_TOOL_NAME });
        if (stored === "storage_failed") return "storage_failed";
        continue;
      }
      if (parsed.call.subagent_type === "worker") {
        const dir = parsed.call.output_dir!;
        const clash = [...dirs, ...this.deferredOutputDirs].find((existing) => outputDirsOverlap(existing, dir));
        if (clash) {
          const stillHeld = this.deferredOutputDirs.some((existing) => outputDirsOverlap(existing, dir));
          const stored = await persist(
            tc,
            {
              content: stillHeld
                ? `output_dir ${dir} overlaps ${clash}, still held by a deferred subagent.`
                : `output_dir ${dir} overlaps ${clash}, already used by another subagent call in this response.`,
              is_error: true,
            },
            { tool: AGENT_TOOL_NAME },
          );
          if (stored === "storage_failed") return "storage_failed";
          continue;
        }
        if (!this.turnWritesAllowed) {
          const request_id = newId("perm");
          const summary = `Needs confirmation: worker writes under ${dir}`;
          this.emit({ type: "status", turn_id, phase: "awaiting_permission" });
          this.emit({
            type: "permission_request",
            turn_id,
            request_id,
            tool_call_id: tc.id,
            tool: AGENT_TOOL_NAME,
            risk: "write",
            summary,
          });
          const decision = await this.permissions.request({
            request_id,
            turn_id,
            tool_call_id: tc.id,
            tool: AGENT_TOOL_NAME,
            risk: "write",
            summary,
            signal: this.abort?.signal,
          });
          if (this.abort?.signal.aborted) {
            const stored = await persist(
              tc,
              { content: CANCELLED_TOOL_CONTENT, is_error: true },
              { cancelled: true },
            );
            if (stored === "storage_failed") return "storage_failed";
            return cancelUnpersisted();
          }
          if (decision === "deny") {
            const stored = await persist(
              tc,
              { content: DENIED_TOOL_CONTENT, is_error: true },
              { denied: true },
            );
            if (stored === "storage_failed") return "storage_failed";
            continue;
          }
          this.armTurnWrites(decision);
        }
        dirs.push(dir);
      }
      ready.push({ tc, call: parsed.call });
    }

    this.batchOutputDirs = dirs;
    this.emit({ type: "status", turn_id, phase: "tool" });
    const outcomes = await Promise.all(
      ready.map(async (item) => {
        const agentId = newId("subagent");
        const tasks = TaskStore.forSession(this.workspacePath, sessionId);
        if (item.call.task_id) {
          const claimed = await tasks.claim(item.call.task_id, agentId);
          if (!claimed.ok) {
            return { item, agentId, deferred: false, result: { content: claimed.error, is_error: true } };
          }
        }
        const releaseClaim = async (content: string): Promise<string> => {
          const released = await tasks.releaseInProgress(agentId);
          if (!released.length) return content;
          const ids = released.map((task) => `#${task.id}`).join(", ");
          return `${content}\n\nReleased back to pending: ${ids}. complete_task was not called.`;
        };
        if (item.call.delivery === "deferred") {
          if (this.abort?.signal.aborted) {
            return { item, agentId, deferred: false, result: { content: await releaseClaim(CANCELLED_TOOL_CONTENT), is_error: true } };
          }
          const abort = new AbortController();
          const run = {
            abort,
            outputDir: item.call.output_dir,
            sessionId,
            notify: true,
            settled: Promise.resolve(),
          };
          this.deferredRuns.set(agentId, run);
          if (item.call.output_dir) this.deferredOutputDirs.push(item.call.output_dir);
          run.settled = this.finishDeferred({
            abort,
            agentId,
            sessionId,
            turn_id,
            parentToolCallId: item.tc.id,
            call: item.call,
            releaseClaim,
            instructions: this.turnMemory.workerInstructions,
          }).catch(() => {
            // The receipt could not be written. Do not leave its output_dir locked until restart.
            this.noteDirs.delete(`note_${agentId}`);
            this.releaseDeferredDir(item.call.output_dir);
          });
          return { item, agentId, deferred: true, result: { content: deferredAcceptance(agentId, item.call), is_error: false } };
        }
        try {
          const result = await runIsolatedSubagent({
            workspacePath: this.workspacePath,
            sessionId,
            parentTurnId: turn_id,
            parentToolCallId: item.tc.id,
            config: this.config,
            provider: this.provider,
            skillsRoot: this.skillsRoot,
            tools: this.tools.subset(toolsForSubagent(item.call.subagent_type)),
            signal: this.abort!.signal,
            onTool: (event) => this.emitSubagentTool(sessionId, turn_id, item.tc.id, event),
            subagentType: item.call.subagent_type,
            task: item.call.task,
            description: item.call.description,
            outputDir: item.call.output_dir,
            agentId,
            taskId: item.call.task_id,
            instructions: this.turnMemory.workerInstructions,
          });
          return { item, agentId, deferred: false, result: { ...result, content: await releaseClaim(result.content) } };
        } catch (err) {
          return {
            item,
            agentId,
            deferred: false,
            result: {
              content: await releaseClaim(`Subagent failed: ${String(err)}`),
              is_error: true,
            },
          };
        }
      }),
    );
    for (const outcome of outcomes) {
      const stored = await persist(outcome.item.tc, outcome.result, {
        tool: AGENT_TOOL_NAME,
        subagent_type: outcome.item.call.subagent_type,
        is_error: outcome.result.is_error,
      });
      if (stored === "storage_failed") {
        if (outcome.deferred) {
          const run = this.deferredRuns.get(outcome.agentId);
          if (run) run.notify = false;
          run?.abort.abort();
        }
        return "storage_failed";
      }
      if (!outcome.result.is_error) {
        // A subagent is a strategy switch: stop counting read attempts for every path.
        this.readGuard.onProgress();
        this.readThrash.onProgress();
      }
    }
    if (this.abort?.signal.aborted) return "stop";
    return "ok";
  }

  private emitSubagentTool(
    sessionId: string,
    turn_id: string,
    parentToolCallId: string,
    event:
      | { type: "tool_call"; tool_call: ToolCall }
      | { type: "tool_result"; tool_call_id: string; content: string; is_error: boolean },
  ): void {
    if (event.type === "tool_call") {
      this.emit({
        type: "tool_call",
        turn_id,
        session_id: sessionId,
        tool_call: event.tool_call,
        parent_tool_call_id: parentToolCallId,
      });
      return;
    }
    this.emit({
      type: "tool_result",
      turn_id,
      session_id: sessionId,
      tool_call_id: event.tool_call_id,
      content: event.content,
      is_error: event.is_error,
      parent_tool_call_id: parentToolCallId,
    });
  }

  /** Deferred run. Its abort is not the parent turn's, so stop does not cancel it after acceptance. */
  private async finishDeferred(opts: {
    abort: AbortController;
    agentId: string;
    sessionId: string;
    turn_id: string;
    parentToolCallId: string;
    call: AgentCall;
    releaseClaim: (content: string) => Promise<string>;
    instructions: string;
  }): Promise<void> {
    const run = this.deferredRuns.get(opts.agentId);
    let content = "";
    let ok = false;
    try {
      const result = await runIsolatedSubagent({
        workspacePath: this.workspacePath,
        sessionId: opts.sessionId,
        parentTurnId: opts.turn_id,
        parentToolCallId: opts.parentToolCallId,
        config: this.config,
        provider: this.provider,
        skillsRoot: this.skillsRoot,
        tools: this.tools.subset(toolsForSubagent(opts.call.subagent_type)),
        signal: opts.abort.signal,
        onTool: (event) => this.emitSubagentTool(opts.sessionId, opts.turn_id, opts.parentToolCallId, event),
        subagentType: opts.call.subagent_type,
        task: opts.call.task,
        description: opts.call.description,
        outputDir: opts.call.output_dir,
        agentId: opts.agentId,
        taskId: opts.call.task_id,
        instructions: opts.instructions,
      });
      content = this.closedSessions.has(opts.sessionId) ? "" : await opts.releaseClaim(result.content);
      ok = !result.is_error;
    } catch (err) {
      content = this.closedSessions.has(opts.sessionId) ? "" : await opts.releaseClaim(`Subagent failed: ${String(err)}`);
      ok = false;
    } finally {
      this.deferredRuns.delete(opts.agentId);
    }
    const noteId = `note_${opts.agentId}`;
    if (this.closedSessions.has(opts.sessionId) || run?.notify === false || !content.trim()) {
      this.noteDirs.delete(noteId);
      this.releaseDeferredDir(opts.call.output_dir);
      this.notifyIdle();
      return;
    }
    if (opts.call.output_dir) this.noteDirs.set(noteId, { sessionId: opts.sessionId, outputDir: opts.call.output_dir });
    await this.postTaskNotification(opts.sessionId, {
      id: noteId,
      subagentId: opts.agentId,
      ...(opts.call.task_id ? { taskId: opts.call.task_id } : {}),
      content,
      ok,
    });
    this.notifyIdle();
  }

  /** Drop output_dir locks whose receipt is now in the transcript. */
  private async releaseCoveredDirs(sessionId: string): Promise<void> {
    if (!this.noteDirs.size) return;
    const lines = await this.inbox.read(sessionId);
    const consumed = new Set<string>();
    for (const line of lines) {
      if (line.op === "consumed") consumed.add(line.message_id);
    }
    for (const line of lines) {
      if (line.op !== "claim" || !consumed.has(line.message_id)) continue;
      for (const id of line.ids) {
        const held = this.noteDirs.get(id);
        if (!held || held.sessionId !== sessionId) continue;
        this.noteDirs.delete(id);
        this.releaseDeferredDir(held.outputDir);
      }
    }
  }

  private releaseDeferredDir(outputDir: string | undefined): void {
    if (!outputDir) return;
    const index = this.deferredOutputDirs.indexOf(outputDir);
    if (index >= 0) this.deferredOutputDirs.splice(index, 1);
  }

  private enqueueParentWrite<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.parentWriteChain.then(fn, fn);
    this.parentWriteChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** "allow" covers later writes this turn. "allow_once" and MCP (grant: "once") do not. */
  private armTurnWrites(decision: PermissionDecision, grant?: "once"): void {
    if (decision === "allow" && !this.abort?.signal.aborted && grant !== "once") {
      this.turnWritesAllowed = true;
    }
  }

  /**
   * Classify → optionally ask permission → execute or synthesize error tool result.
   * @returns "ok" | "cancelled" (abort while waiting) | "storage_failed"
   */
  private async runAuthorizedTool(
    sessionId: string,
    turn_id: string,
    tc: ToolCall,
    step: number,
  ): Promise<"ok" | "cancelled" | "storage_failed" | "asked" | { stopped: ThrashStop }> {
    if (tc.function.name === ASK_USER_TOOL_NAME) {
      return this.runAskUser(sessionId, turn_id, tc);
    }
    const pre = this.readPreflight(tc, step);
    if (pre.stop) {
      const stored = await this.persistReadStopResult(sessionId, turn_id, tc, pre);
      return stored === "storage_failed" ? "storage_failed" : { stopped: pre.stop };
    }
    if (pre.warn) {
      if (!(await this.persistReadThrashWarn(sessionId, turn_id, pre))) return "storage_failed";
    }
    if (pre.refusal) {
      const stored = await this.persistReadGuardRefusal(sessionId, turn_id, tc, pre);
      return stored === "storage_failed" ? "storage_failed" : "ok";
    }
    const repeat = this.repeatedRead(tc);
    if (repeat) {
      const content = pre.warn ? `${repeat.content}\n${pre.warn}` : repeat.content;
      return this.persistToolOutcome(
        sessionId,
        turn_id,
        tc,
        { ...repeat, content },
        {
          tool: tc.function.name,
          is_error: repeat.is_error,
          duplicate: true,
        },
      );
    }
    const verdict = classifyToolCall(tc.function.name, tc.function.arguments, {
      mcpAutoAllow: (toolName) => this.mcp?.autoAllows(toolName) ?? false,
    });

    if (verdict.risk === "blocked") {
      return this.persistToolOutcome(sessionId, turn_id, tc, {
        content: BLOCKED_TOOL_CONTENT,
        is_error: true,
      }, { blocked: true });
    }

    const ask = verdict.risk === "write" && (verdict.grant === "once" || !this.turnWritesAllowed);
    if (ask) {
      const request_id = newId("perm");
      this.emit({ type: "status", turn_id, phase: "awaiting_permission" });
      this.emit({
        type: "permission_request",
        turn_id,
        request_id,
        tool_call_id: tc.id,
        tool: tc.function.name,
        risk: "write",
        summary: verdict.summary,
        command: verdict.command,
        ...(verdict.grant === "once" ? { grant: "once" as const } : {}),
      });
      const decision = await this.permissions.request({
        request_id,
        turn_id,
        tool_call_id: tc.id,
        tool: tc.function.name,
        risk: "write",
        summary: verdict.summary,
        command: verdict.command,
        ...(verdict.grant === "once" ? { grant: "once" as const } : {}),
        signal: this.abort?.signal,
      });
      this.armTurnWrites(decision, verdict.grant);
      if (this.abort?.signal.aborted || decision === "deny") {
        // If user denied (not abort), still close this tool_call with deny text then
        // let caller continue or cancel remaining — abort path uses cancelled.
        if (this.abort?.signal.aborted) {
          const stored = await this.persistToolOutcome(sessionId, turn_id, tc, {
            content: CANCELLED_TOOL_CONTENT,
            is_error: true,
          }, { cancelled: true });
          return stored === "storage_failed" ? "storage_failed" : "cancelled";
        }
        return this.persistToolOutcome(sessionId, turn_id, tc, {
          content: DENIED_TOOL_CONTENT,
          is_error: true,
        }, { denied: true });
      }
    }

    await this.claimMainWorkIfNeeded(sessionId, turn_id, tc.function.name);
    this.emit({ type: "status", turn_id, phase: "tool" });
    const callTraceId = await this.persistToolCallStart(sessionId, turn_id, tc);
    if (callTraceId === "storage_failed") return "storage_failed";
    const started = Date.now();
    const result = await this.executeToolCall(sessionId, tc);
    if (pre.key && pre.fullRead !== undefined) {
      const { note } = this.readGuard.afterResult({
        key: pre.key,
        callId: tc.id,
        fullRead: pre.fullRead,
        estimatedTokens: isIncompleteReadPreview(result.content)
          ? (this.turnLimits?.toolResultKeepTokens ?? 0) + 1
          : estimateTextTokens(result.content),
        keepTokens: this.turnLimits?.toolResultKeepTokens ?? 0,
        isError: result.is_error,
        step,
        chars: result.content.length,
      });
      if (note) result.content += `\n${note}`;
    }
    if (pre.warn) result.content += `\n${pre.warn}`;
    if (
      !result.is_error &&
      (tc.function.name === "write" || tc.function.name === "edit")
    ) {
      const target = readTargetFromArguments(tc.function.arguments);
      if (target) {
        const key = this.readGuard.ledger.key(target);
        this.readGuard.onProgress(key);
        this.readThrash.onProgress(key);
      }
    }
    return this.persistToolOutcome(
      sessionId,
      turn_id,
      tc,
      result,
      {
        tool: tc.function.name,
        is_error: result.is_error,
        duration_ms: Date.now() - started,
      },
      callTraceId,
    );
  }

  private readPreflight(tc: ToolCall, step: number): ReadPreflight {
    if (tc.function.name !== READ_TOOL_NAME) return { allow: true };
    const target = readTargetFromArguments(tc.function.arguments);
    if (!target) return { allow: true };
    let args: { offset?: unknown; limit?: unknown };
    try {
      args = JSON.parse(tc.function.arguments) as { offset?: unknown; limit?: unknown };
    } catch {
      return { allow: true };
    }
    const fullRead = args.offset === undefined && args.limit === undefined;
    const key = this.readGuard.ledger.key(target);
    const thrash = this.readThrash.beforeRead({ key, path: target.path, step });
    if (thrash.stop) {
      return {
        allow: false,
        key,
        target,
        fullRead,
        warn: thrash.warn,
        warnReads: thrash.warnReads,
        warnFirstReadStep: thrash.warnFirstReadStep,
        stop: thrash.stop,
      };
    }
    const guard = this.readGuard.beforeRead({ key, fullRead, step });
    if (!guard.allow) {
      return {
        allow: false,
        key,
        target,
        fullRead,
        warn: thrash.warn,
        warnReads: thrash.warnReads,
        warnFirstReadStep: thrash.warnFirstReadStep,
        refusal: guard,
      };
    }
    return {
      allow: true,
      key,
      target,
      fullRead,
      warn: thrash.warn,
      warnReads: thrash.warnReads,
      warnFirstReadStep: thrash.warnFirstReadStep,
    };
  }

  private async persistReadThrashWarn(
    sessionId: string,
    turn_id: string,
    pre: ReadPreflight,
  ): Promise<boolean> {
    if (!pre.warn || !pre.target) return true;
    return this.persistTrace(turn_id, {
      session_id: sessionId,
      turn_id,
      type: "read_thrash",
      detail: {
        action: "warn",
        path: pre.target.path,
        ...(pre.target.skill ? { skill: pre.target.skill } : {}),
        reads: pre.warnReads ?? 0,
        first_read_step: pre.warnFirstReadStep ?? null,
        progress: false,
      },
    });
  }

  private async persistReadGuardTrace(
    sessionId: string,
    turn_id: string,
    pre: ReadPreflight,
    refusal: ReadGuardDecision,
  ): Promise<boolean> {
    if (!pre.target) return true;
    return this.persistTrace(turn_id, {
      session_id: sessionId,
      turn_id,
      type: "read_guard",
      detail: {
        path: pre.target.path,
        ...(pre.target.skill ? { skill: pre.target.skill } : {}),
        decision: "refuse",
        reason: refusal.reason,
        state: refusal.state,
        full_reads: refusal.stats.fullReads,
        range_reads: refusal.stats.rangeReads,
        range_chars: refusal.stats.rangeChars,
        range_tokens: refusal.stats.rangeTokens,
      },
    });
  }

  private async persistReadGuardRefusal(
    sessionId: string,
    turn_id: string,
    tc: ToolCall,
    pre: ReadPreflight,
  ): Promise<"ok" | "storage_failed"> {
    const refusal = pre.refusal;
    if (!refusal || !pre.target) return "ok";
    if (!(await this.persistReadGuardTrace(sessionId, turn_id, pre, refusal))) {
      return "storage_failed";
    }
    const content = [refusal.note, pre.warn].filter(Boolean).join("\n");
    return this.persistToolOutcome(
      sessionId,
      turn_id,
      tc,
      { content, is_error: true },
      { read_guard: true, reason: refusal.reason },
    );
  }

  private async persistReadStopResult(
    sessionId: string,
    turn_id: string,
    tc: ToolCall,
    pre: ReadPreflight,
  ): Promise<"ok" | "storage_failed"> {
    const stop = pre.stop;
    if (!stop) return "ok";
    const content = [stop.note, pre.warn].filter(Boolean).join("\n");
    return this.persistToolOutcome(
      sessionId,
      turn_id,
      tc,
      { content, is_error: true },
      { read_thrash: true },
    );
  }

  private async emitReadThrashStop(
    sessionId: string,
    turn_id: string,
    stop: ThrashStop,
  ): Promise<void> {
    const notice = stop.note;
    this.emit({ type: "text", turn_id, delta: notice });
    const msgId = newId("msg");
    const traceId = newId("trace");
    if (
      !(await this.persistMessage(turn_id, {
        id: msgId,
        session_id: sessionId,
        turn_id,
        role: "assistant",
        content: notice,
        trace_id: traceId,
        created_at: nowIso(),
      }))
    ) {
      return;
    }
    if (
      !(await this.persistTrace(turn_id, {
        id: traceId,
        session_id: sessionId,
        turn_id,
        type: "read_thrash",
        message_id: msgId,
        detail: {
          action: "stop",
          path: stop.path,
          reads: stop.reads,
          first_read_step: stop.firstReadStep,
          progress: false,
          content: notice,
        },
      }))
    ) {
      return;
    }
    await this.emitDoneAndMaybeTitle(sessionId, turn_id, "read_thrash");
  }

  /**
   * A read identical to the read just before it, with no other call between them,
   * is answered with a note and not run again. The loop that re-reads one range over
   * and over then stops costing a tool run per step.
   */
  private repeatedRead(tc: ToolCall): ToolResult | undefined {
    if (!isParallelReadCall(tc.function.name, tc.function.arguments)) return undefined;
    const key = `${tc.function.name}\u0000${tc.function.arguments}`;
    const repeat = this.lastReadKey === key;
    this.lastReadKey = key;
    return repeat ? { content: REPEATED_READ_CONTENT, is_error: false } : undefined;
  }

  /**
   * If the parent starts the work itself (shell, write, MCP) and exactly one
   * task is claimable, claim it as main before the tool runs so the list does
   * not keep saying nobody has taken it.
   */
  private async claimMainWorkIfNeeded(sessionId: string, turn_id: string, toolName: string): Promise<void> {
    try {
      const claimed = await maybeClaimMainWork(
        TaskStore.forSession(this.workspacePath, sessionId),
        toolName,
      );
      if (claimed) this.emit({ type: "tasks_changed", turn_id });
    } catch {
      // The work tool still runs; the list can catch up on the next refresh.
    }
  }

  private toolContext(sessionId: string, toolCallId?: string): ToolContext {
    return {
      workspacePath: this.workspacePath,
      pathPolicy: this.pathPolicy,
      additionalRoots: undefined,
      signal: this.abort!.signal,
      bashTimeoutMs: this.config.bashTimeoutMs,
      maxToolOutputChars: this.config.maxToolOutputChars,
      maxReadChars: this.config.maxReadChars,
      maxSearchResults: this.config.maxSearchResults,
      searchBaseUrl: this.config.searchBaseUrl,
      searchApiKey: this.config.searchApiKey,
      skillsRoot: this.skillsRoot,
      attachedSkillNames: fullyAttachedSkillNames(this.skillBodies),
      blockedOutputDirs: [...this.batchOutputDirs, ...this.deferredOutputDirs],
      sessionId,
      toolCallId,
      memory: this.memory?.store,
    };
  }

  /**
   * Run a run of read-only calls at the same time, then record their results in
   * the order the model asked for them. Starts are recorded first and outcomes
   * last, so the stored order does not depend on which read finishes first.
   */
  private async runReadGroup(
    sessionId: string,
    turn_id: string,
    group: ToolCall[],
    step: number,
  ): Promise<"ok" | "storage_failed" | { stopped: ThrashStop }> {
    this.emit({ type: "status", turn_id, phase: "tool" });
    const traceIds: string[] = [];
    for (const tc of group) {
      const traceId = await this.persistToolCallStart(sessionId, turn_id, tc);
      if (traceId === "storage_failed") return "storage_failed";
      traceIds.push(traceId);
    }
    // Guard and thrash checks run in request order before anything is executed,
    // so A/B/A counting is deterministic inside a parallel group.
    const preflights = group.map((tc) => this.readPreflight(tc, step));
    const stopAt = preflights.findIndex((pre) => pre.stop != null);
    if (stopAt >= 0) {
      const stop = preflights[stopAt]!.stop!;
      for (let k = 0; k < group.length; k++) {
        const pre = preflights[k]!;
        const content = [stop.note, pre.warn].filter(Boolean).join("\n");
        const stored = await this.persistToolOutcome(
          sessionId,
          turn_id,
          group[k]!,
          { content, is_error: true },
          { tool: group[k]!.function.name, is_error: true, read_thrash: true },
          traceIds[k],
        );
        if (stored === "storage_failed") return "storage_failed";
      }
      return { stopped: stop };
    }
    for (const pre of preflights) {
      if (pre.warn && !(await this.persistReadThrashWarn(sessionId, turn_id, pre))) {
        return "storage_failed";
      }
      if (pre.refusal && !(await this.persistReadGuardTrace(sessionId, turn_id, pre, pre.refusal))) {
        return "storage_failed";
      }
    }
    // Checked in order, so a repeat inside the group is seen against the call before it.
    const repeats = group.map((tc, k) => (preflights[k]!.allow ? this.repeatedRead(tc) : undefined));
    const runs = await Promise.all(
      group.map(async (tc, k) => {
        const pre = preflights[k]!;
        if (pre.refusal) {
          return {
            result: { content: pre.refusal.note ?? "", is_error: true },
            duration: 0,
            kind: "refused" as const,
          };
        }
        const repeat = repeats[k];
        if (repeat) {
          return { result: repeat, duration: 0, kind: "duplicate" as const };
        }
        const started = Date.now();
        const result = await this.executeToolCall(sessionId, tc);
        return { result, duration: Date.now() - started, kind: "ran" as const };
      }),
    );
    for (let k = 0; k < group.length; k++) {
      const tc = group[k]!;
      const run = runs[k]!;
      const pre = preflights[k]!;
      let result = run.result;
      let kind: "ran" | "refused" | "duplicate" = run.kind;
      let reason = pre.refusal?.reason;
      if (kind === "ran" && pre.key && pre.fullRead !== undefined) {
        // The group runs concurrently, but the ledger advances in request order.
        // A large read earlier in the same group can make this one a refusal.
        const guard = this.readGuard.beforeRead({ key: pre.key, fullRead: pre.fullRead, step });
        if (!guard.allow) {
          if (!(await this.persistReadGuardTrace(sessionId, turn_id, pre, guard))) {
            return "storage_failed";
          }
          result = { content: guard.note ?? "", is_error: true };
          kind = "refused";
          reason = guard.reason;
        } else {
          const { note } = this.readGuard.afterResult({
            key: pre.key,
            callId: tc.id,
            fullRead: pre.fullRead,
            estimatedTokens: isIncompleteReadPreview(result.content)
          ? (this.turnLimits?.toolResultKeepTokens ?? 0) + 1
          : estimateTextTokens(result.content),
            keepTokens: this.turnLimits?.toolResultKeepTokens ?? 0,
            isError: result.is_error,
            step,
            chars: result.content.length,
          });
          if (note) result.content += `\n${note}`;
        }
      }
      if (pre.warn) result.content += `\n${pre.warn}`;
      const stored = await this.persistToolOutcome(
        sessionId,
        turn_id,
        tc,
        result,
        {
          tool: tc.function.name,
          is_error: result.is_error,
          duration_ms: run.duration,
          ...(kind === "duplicate" ? { duplicate: true } : {}),
          ...(kind === "refused" ? { read_guard: true, reason } : {}),
        },
        traceIds[k],
      );
      if (stored === "storage_failed") return "storage_failed";
    }
    return "ok";
  }

  /**
   * Suspend this turn until the user answers. Later tool calls in the same
   * batch are skipped by the caller so they are not executed before the answer.
   */
  private async runAskUser(
    sessionId: string,
    turn_id: string,
    tc: ToolCall,
  ): Promise<"ok" | "cancelled" | "storage_failed" | "asked"> {
    const parsed = parseAskUserArgs(tc.function.arguments);
    if (!parsed.ok) {
      const stored = await this.persistToolOutcome(
        sessionId,
        turn_id,
        tc,
        { content: parsed.error, is_error: true },
        { tool: "ask_user" },
      );
      return stored === "storage_failed" ? "storage_failed" : "ok";
    }

    const callTraceId = await this.persistToolCallStart(sessionId, turn_id, tc);
    if (callTraceId === "storage_failed") return "storage_failed";
    const request_id = newId("ask");
    this.emit({ type: "status", turn_id, phase: "awaiting_user" });
    this.emit({
      type: "ask_user",
      turn_id,
      request_id,
      tool_call_id: tc.id,
      question: parsed.call.question,
      options: parsed.call.options,
    });
    const decision = await this.asks.request({
      request_id,
      turn_id,
      tool_call_id: tc.id,
      question: parsed.call.question,
      options: parsed.call.options,
      signal: this.abort?.signal,
    });

    if (this.abort?.signal.aborted || decision.type === "cancel") {
      const stored = await this.persistToolOutcome(
        sessionId,
        turn_id,
        tc,
        { content: CANCELLED_TOOL_CONTENT, is_error: true },
        { cancelled: true },
        callTraceId,
      );
      return stored === "storage_failed" ? "storage_failed" : "cancelled";
    }

    if (decision.type === "unavailable") {
      const stored = await this.persistToolOutcome(
        sessionId,
        turn_id,
        tc,
        { content: ASK_UNAVAILABLE_CONTENT, is_error: true },
        { tool: "ask_user" },
        callTraceId,
      );
      return stored === "storage_failed" ? "storage_failed" : "asked";
    }

    const text = decision.text.trim().slice(0, ANSWER_MAX);
    if (!text) {
      const stored = await this.persistToolOutcome(
        sessionId,
        turn_id,
        tc,
        { content: ASK_EMPTY_CONTENT, is_error: true },
        { tool: "ask_user" },
        callTraceId,
      );
      return stored === "storage_failed" ? "storage_failed" : "asked";
    }

    const stored = await this.persistToolOutcome(
      sessionId,
      turn_id,
      tc,
      { content: text, is_error: false },
      { tool: "ask_user" },
      callTraceId,
    );
    return stored === "storage_failed" ? "storage_failed" : "asked";
  }

  private async persistToolCallStart(
    sessionId: string,
    turn_id: string,
    tc: ToolCall,
  ): Promise<string | "storage_failed"> {
    const id = newId("trace");
    if (
      !(await this.persistTrace(turn_id, {
        id,
        session_id: sessionId,
        turn_id,
        type: "tool_call",
        detail: {
          tool: tc.function.name,
          tool_call_id: tc.id,
          arguments: await argumentsForStorage({ workspacePath: this.workspacePath, sessionId, toolCallId: tc.id }, tc.function.name, tc.function.arguments),
        },
      }))
    ) {
      return "storage_failed";
    }
    return id;
  }

  private async executeToolCall(sessionId: string, tc: ToolCall): Promise<ToolResult> {
    const prepared = await toolCallForExecution(
      { workspacePath: this.workspacePath, sessionId },
      tc,
    );
    if (!prepared.ok) return { content: prepared.error, is_error: true };
    tc = prepared.call;
    if (tc.function.name === "write") {
      await ensureWriteArgPersisted(
        { workspacePath: this.workspacePath, sessionId, toolCallId: tc.id },
        tc.function.arguments,
      );
    }
    const toolCtx = this.toolContext(sessionId, tc.id);
    const result = await this.tools.execute(tc.function.name, tc.function.arguments, toolCtx);
    if (tc.function.name !== "write" || !result.is_error) return result;
    const retried = await retryFailedWrite({
      workspacePath: this.workspacePath,
      sessionId,
      toolCallId: tc.id,
      path: pathFromWriteArguments(tc.function.arguments),
      firstResult: result,
      execute: (argsJson) => this.tools.execute("write", argsJson, this.toolContext(sessionId, tc.id)),
      signal: this.abort?.signal,
    });
    return retried.result;
  }

  private async persistToolOutcome(
    sessionId: string,
    turn_id: string,
    tc: ToolCall,
    result: ToolResult,
    detail: Record<string, unknown>,
    requestId?: string,
  ): Promise<"ok" | "storage_failed"> {
    if (result.map) this.turnMap = mergeMapPayloads(this.turnMap, result.map);
    let startId = requestId;
    if (!startId) {
      const started = await this.persistToolCallStart(sessionId, turn_id, tc);
      if (started === "storage_failed") return "storage_failed";
      startId = started;
    }
    const msgId = newId("msg");
    const traceId = newId("trace");
    const toolMsg: Message = {
      id: msgId,
      session_id: sessionId,
      turn_id,
      role: "tool",
      name: tc.function.name,
      tool_call_id: tc.id,
      tool_call_arguments: await argumentsForStorage({ workspacePath: this.workspacePath, sessionId, toolCallId: tc.id }, tc.function.name, tc.function.arguments),
      content: result.content,
      is_error: result.is_error,
      trace_id: traceId,
      created_at: nowIso(),
    };
    if (!(await this.persistMessage(turn_id, toolMsg))) return "storage_failed";
    if (
      !(await this.persistTrace(turn_id, {
        id: traceId,
        session_id: sessionId,
        turn_id,
        type: "tool_result",
        message_id: msgId,
        ...(startId ? { request_id: startId } : {}),
        detail: {
          tool: tc.function.name,
          tool_call_id: tc.id,
          arguments: await argumentsForStorage({ workspacePath: this.workspacePath, sessionId, toolCallId: tc.id }, tc.function.name, tc.function.arguments),
          content: result.content,
          is_error: result.is_error,
          ...detail,
        },
      }))
    ) {
      return "storage_failed";
    }
    this.emit({
      type: "tool_result",
      turn_id,
      tool_call_id: tc.id,
      content: result.content,
      is_error: result.is_error,
    });
    return "ok";
  }

  /**
   * Append synthetic tool results for orphaned tool_calls when it is safe to
   * append at end of jsonl. Best-effort; never emits done (caller owns lifecycle).
   */
  private async repairStoredToolCalls(sessionId: string): Promise<void> {
    let msgs: Message[];
    try {
      msgs = await this.store.readMessages(sessionId);
    } catch {
      return;
    }
    if (!canAppendToolRepair(msgs)) return;
    const missing = findMissingToolResults(msgs);
    for (const info of missing) {
      try {
        await this.store.appendMessage({
          id: newId("msg"),
          session_id: info.session_id,
          turn_id: info.turn_id,
          role: "tool",
          name: info.name,
          tool_call_id: info.tool_call_id,
          tool_call_arguments: await argumentsForStorage({ workspacePath: this.workspacePath, sessionId: info.session_id, toolCallId: info.tool_call_id }, info.name, info.arguments),
          content: SYNTHETIC_INTERRUPTED_TOOL,
          is_error: true,
          created_at: nowIso(),
        });
      } catch {
        break;
      }
    }
  }

  /** Best-effort closes after done(error) already emitted — no second done. */
  private async appendSyntheticToolResultsBestEffort(
    sessionId: string,
    turn_id: string,
    toolCalls: ToolCall[],
    content: string,
  ): Promise<void> {
    for (const tc of toolCalls) {
      try {
        await this.store.appendMessage({
          id: newId("msg"),
          session_id: sessionId,
          turn_id,
          role: "tool",
          name: tc.function.name,
          tool_call_id: tc.id,
          tool_call_arguments: await argumentsForStorage({ workspacePath: this.workspacePath, sessionId, toolCallId: tc.id }, tc.function.name, tc.function.arguments),
          content,
          is_error: true,
          created_at: nowIso(),
        });
      } catch {
        break;
      }
    }
  }

  /**
   * Persist tool results + traces + UI events for a batch of tool_calls.
   * @returns false if persistMessage/persistTrace already emitted done(error).
   */
  private async closeToolCallsWithPersist(
    sessionId: string,
    turn_id: string,
    toolCalls: ToolCall[],
    content: string,
    detail: Record<string, unknown>,
  ): Promise<boolean> {
    for (const tc of toolCalls) {
      const callTraceId = await this.persistToolCallStart(sessionId, turn_id, tc);
      if (callTraceId === "storage_failed") return false;
      const msgId = newId("msg");
      const traceId = newId("trace");
      const toolMsg: Message = {
        id: msgId,
        session_id: sessionId,
        turn_id,
        role: "tool",
        name: tc.function.name,
        tool_call_id: tc.id,
        tool_call_arguments: await argumentsForStorage({ workspacePath: this.workspacePath, sessionId, toolCallId: tc.id }, tc.function.name, tc.function.arguments),
        content,
        is_error: true,
        trace_id: traceId,
        created_at: nowIso(),
      };
      if (!(await this.persistMessage(turn_id, toolMsg))) return false;
      if (
        !(await this.persistTrace(turn_id, {
          id: traceId,
          session_id: sessionId,
          turn_id,
          type: "tool_result",
          message_id: msgId,
          request_id: callTraceId,
          detail: {
            tool: tc.function.name,
            tool_call_id: tc.id,
            arguments: await argumentsForStorage({ workspacePath: this.workspacePath, sessionId, toolCallId: tc.id }, tc.function.name, tc.function.arguments),
            content,
            is_error: true,
            ...detail,
          },
        }))
      ) {
        return false;
      }
      this.emit({
        type: "tool_result",
        turn_id,
        tool_call_id: tc.id,
        content,
        is_error: true,
      });
    }
    return true;
  }

  /**
   * Finish a cancelled turn.
   * - Mid-stream: pass accumulated text; do not pass pendingToolCalls (assistant+tools not persisted).
   * - Mid-tools: pass "" for text and remaining tool_calls to close without executing.
   * Persist helpers already emit done(error) on failure — never emit a second done.
   */
  private async handleCancel(
    sessionId: string,
    turn_id: string,
    assistantText: string,
    pendingToolCalls: ToolCall[] = [],
  ): Promise<void> {
    const reply = assistantText.length > 0 ? assistantText : pendingToolCalls.length ? "" : CANCELLED_TURN_NOTICE;
    if (reply.length > 0) {
      const msgId = newId("msg");
      const traceId = newId("trace");
      if (
        !(await this.persistMessage(turn_id, {
          id: msgId,
          session_id: sessionId,
          turn_id,
          role: "assistant",
          content: reply,
          interrupted: true,
          trace_id: traceId,
          created_at: nowIso(),
        }))
      ) {
        return;
      }
      if (
        !(await this.persistTrace(turn_id, {
          id: traceId,
          session_id: sessionId,
          turn_id,
          type: "llm_response",
          message_id: msgId,
          detail: { content: reply, interrupted: true, cancelled_notice: reply !== assistantText },
        }))
      ) {
        return;
      }
    }

    if (pendingToolCalls.length) {
      const closed = await this.closeToolCallsWithPersist(
        sessionId,
        turn_id,
        pendingToolCalls,
        CANCELLED_TOOL_CONTENT,
        { cancelled: true },
      );
      if (!closed) return;
    }

    if (
      !(await this.persistTrace(turn_id, {
        session_id: sessionId,
        turn_id,
        type: "cancel",
        detail: {
          reason: "user",
          pending_tool_call_ids: pendingToolCalls.map((t) => t.id),
        },
      }))
    ) {
      return;
    }
    this.emit({ type: "done", turn_id, reason: "cancelled" });
  }

  private isAbortError(err: unknown): boolean {
    return typeof err === "object" && err !== null && "name" in err && (err as { name: string }).name === "AbortError";
  }

  /** Returns true when this turn was handled outside the text tool loop. */
  private async routeByKind(sessionId: string, turn_id: string): Promise<boolean> {
    const kind = this.config.kind;
    if (kind !== "image" && kind !== "video" && kind !== "tts" && kind !== "asr") return false;
    if (this.abort?.signal.aborted) {
      await this.finishGenerateCancel(sessionId, turn_id);
      return true;
    }
    const messages = await this.store.readMessages(sessionId);
    const last = messages[messages.length - 1];
    const prompt = last?.role === "user" ? last.content.trim() : "";
    const videos = last?.role === "user" ? (last.videos ?? []) : [];
    const images = last?.role === "user" ? (last.images ?? []) : [];
    const audios = last?.role === "user" ? (last.audios ?? []) : [];

    if (kind === "tts") {
      return await this.generateSpeechTurn(sessionId, turn_id, prompt);
    }
    if (kind === "asr") {
      return await this.transcribeAudioTurn(sessionId, turn_id, audios);
    }

    if (kind === "video") {
      return await this.generateVideoTurn(sessionId, turn_id, prompt, images, videos, audios);
    }

    if (!prompt) {
      this.emit({ type: "error", turn_id, message: "生图请先输入提示词", code: "bad_request" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    if (videos.length) {
      this.emit({ type: "error", turn_id, message: "生图不发送视频，请先去掉视频，或改用生文模型", code: "bad_request" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }

    this.emit({ type: "status", turn_id, phase: "generating_image" });
    if (!this.provider.generateImage) {
      this.emit({ type: "error", turn_id, message: "Image generation is not available", code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }

    const refImages: { dataUrl: string }[] = [];
    const sentImages: { path: string; bytes: number }[] = [];
    for (const image of images) {
      try {
        const loaded = await this.store.readImageForSend(sessionId, image.path);
        refImages.push({ dataUrl: loaded.dataUrl });
        sentImages.push({ path: image.path, bytes: loaded.bytes });
      } catch {
        this.emit({ type: "error", turn_id, message: "Image file is missing", code: "bad_image" });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
    }

    const imageRequestId = newId("trace");
    if (
      !(await this.persistContext(turn_id, {
        sessionId,
        id: imageRequestId,
        turnId: turn_id,
        model: this.config.model,
        kind: "image",
        messages: [
          {
            role: "user",
            text: prompt,
            ...(sentImages.length ? { images: sentImages } : {}),
          },
        ],
      }))
    ) {
      return true;
    }

    let result;
    try {
      const imageOpts = this.effectiveImageOptions();
      result = await this.provider.generateImage({
        model: this.config.model,
        prompt,
        ...(refImages.length ? { images: refImages } : {}),
        size: resolveImageSize(imageOpts),
        outputFormat: imageOpts.format,
        background: imageBackgroundForTurn(imageOpts, refImages.length),
        watermark: imageOpts.watermark,
        ...(imageOpts.promptModes.includes("fast") ? { promptMode: imageOpts.promptMode } : {}),
        signal: this.abort?.signal,
      });
    } catch (err) {
      if (this.abort?.signal.aborted || this.isAbortError(err)) {
        await this.finishGenerateCancel(sessionId, turn_id);
        return true;
      }
      this.emit({ type: "error", turn_id, message: String(err), code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    if (this.abort?.signal.aborted) {
      await this.finishGenerateCancel(sessionId, turn_id);
      return true;
    }

    let saved;
    try {
      saved = await this.store.saveImage(sessionId, result.mime, result.base64, {
        maxBytes: MAX_GENERATED_IMAGE_BYTES,
      });
    } catch (err) {
      this.emit({ type: "error", turn_id, message: String(err), code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }

    const assistantMsgId = newId("msg");
    const assistantTraceId = newId("trace");
    if (
      !(await this.persistMessage(turn_id, {
        id: assistantMsgId,
        session_id: sessionId,
        turn_id,
        role: "assistant",
        content: "",
        images: [saved],
        trace_id: assistantTraceId,
        created_at: nowIso(),
      }))
    ) {
      return true;
    }
    if (
      !(await this.persistTrace(turn_id, {
        id: assistantTraceId,
        session_id: sessionId,
        turn_id,
        type: "llm_response",
        message_id: assistantMsgId,
        detail: { image_count: 1 },
      }))
    ) {
      return true;
    }
    this.emit({
      type: "generated_images",
      turn_id,
      message_id: assistantMsgId,
      images: [saved],
    });
    this.turnOutcome = "completed";
    return true;
  }

  private effectiveVideoOptions(): VideoModelOptions {
    const base = this.config.video ?? defaultVideoModelOptions(this.config.model || "MiniMax-H3-Lite");
    const over = this.turnOptions?.video;
    if (!over) return base;
    return {
      ...base,
      ...(over.mode ? { mode: over.mode } : {}),
      ...(over.resolution ? { resolution: over.resolution } : {}),
      ...(over.duration != null ? { duration: over.duration } : {}),
      ...(over.ratio ? { ratio: over.ratio } : {}),
    };
  }

  private effectiveImageOptions(): ImageModelOptions {
    const base =
      this.config.image ??
      defaultImageModelOptions(
        inferImagePresetFromModel(this.config.model) ?? DEFAULT_IMAGE_PRESET,
      );
    return mergeImageOptions(base, this.turnOptions?.image);
  }

  private assertAttachmentCounts(images: number, videos: number, audios: number): void {
    const mode = this.effectiveVideoOptions().mode;
    const videoRef = this.config.kind === "video" && mode === "reference";
    const maxImages = videoRef ? VIDEO_REF_MAX_IMAGES : MAX_IMAGES_PER_MESSAGE;
    const maxVideos = videoRef ? VIDEO_REF_MAX_VIDEOS : MAX_VIDEOS_PER_MESSAGE;
    const maxAudios = videoRef ? VIDEO_REF_MAX_AUDIOS : MAX_AUDIOS_PER_MESSAGE;
    if (images > maxImages) {
      throw new AgentError(`At most ${maxImages} images`, "bad_image");
    }
    if (videos > maxVideos) {
      throw new AgentError(`At most ${maxVideos} video`, "bad_video");
    }
    if (audios > maxAudios) {
      throw new AgentError(`At most ${maxAudios} audio`, "bad_audio");
    }
  }

  private async generateVideoTurn(
    sessionId: string,
    turn_id: string,
    prompt: string,
    images: ImageAttachment[],
    videos: VideoAttachment[],
    audios: AudioAttachment[],
  ): Promise<boolean> {
    if (!prompt) {
      this.emit({ type: "error", turn_id, message: "生视频请先输入提示词", code: "bad_request" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }

    const videoOpts = this.effectiveVideoOptions();
    const mode = videoOpts.mode ?? "text";
    if (mode !== "reference") {
      if (videos.length) {
        this.emit({
          type: "error",
          turn_id,
          message: "当前素材模式不支持参考视频；请改用「参考素材生视频」，或去掉视频后用图片作首帧/尾帧",
          code: "bad_request",
        });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
      if (audios.length) {
        this.emit({
          type: "error",
          turn_id,
          message: "当前素材模式不支持参考音频；请改用「参考素材生视频」",
          code: "bad_request",
        });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
      if (mode === "first_frame" && images.length !== 1) {
        this.emit({ type: "error", turn_id, message: "首帧模式请恰好附一张图片", code: "bad_request" });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
      if (mode === "last_frame" && images.length !== 1) {
        this.emit({ type: "error", turn_id, message: "尾帧模式请恰好附一张图片", code: "bad_request" });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
      if (mode === "first_last" && images.length !== 2) {
        this.emit({
          type: "error",
          turn_id,
          message: "首尾帧模式请按顺序附两张图：第一张首帧，第二张尾帧",
          code: "bad_request",
        });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
      if (mode === "text" && images.length > 1) {
        this.emit({
          type: "error",
          turn_id,
          message: "文生视频最多附一张图（将作为首帧）；两张图请改用「首尾帧」模式",
          code: "bad_request",
        });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
    } else {
      try {
        assertVideoReferenceMedia(images.length, videos.length, audios.length);
      } catch (err) {
        this.emit({ type: "error", turn_id, message: String(err), code: "bad_request" });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
    }

    this.emit({ type: "status", turn_id, phase: "generating_video" });
    if (!this.provider.generateVideo) {
      this.emit({ type: "error", turn_id, message: "Video generation is not available", code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }

    const refImages: { dataUrl: string }[] = [];
    const sentImages: { path: string; bytes: number }[] = [];
    for (const image of images) {
      try {
        const loaded = await this.store.readImageForSend(sessionId, image.path);
        refImages.push({ dataUrl: loaded.dataUrl });
        sentImages.push({ path: image.path, bytes: loaded.bytes });
      } catch {
        this.emit({ type: "error", turn_id, message: "Image file is missing", code: "bad_image" });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
    }

    const refVideos: { dataUrl: string }[] = [];
    const sentVideos: { path: string; bytes: number }[] = [];
    for (const video of videos) {
      try {
        const loaded = await this.store.readVideoForSend(sessionId, video.path);
        refVideos.push({ dataUrl: loaded.dataUrl });
        sentVideos.push({ path: video.path, bytes: loaded.bytes });
      } catch {
        this.emit({ type: "error", turn_id, message: "Video file is missing", code: "bad_video" });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
    }

    const refAudios: { dataUrl: string }[] = [];
    const sentAudios: { path: string; bytes: number }[] = [];
    for (const audio of audios) {
      try {
        const loaded = await this.store.readAudioForSend(sessionId, audio.path);
        refAudios.push({ dataUrl: loaded.dataUrl });
        sentAudios.push({ path: audio.path, bytes: loaded.bytes });
      } catch {
        this.emit({ type: "error", turn_id, message: "Audio file is missing", code: "bad_audio" });
        this.emit({ type: "done", turn_id, reason: "error" });
        return true;
      }
    }

    const videoRequestId = newId("trace");
    if (
      !(await this.persistContext(turn_id, {
        sessionId,
        id: videoRequestId,
        turnId: turn_id,
        model: this.config.model,
        kind: "video",
        messages: [
          {
            role: "user",
            text: prompt,
            ...(sentImages.length ? { images: sentImages } : {}),
            ...(sentVideos.length ? { videos: sentVideos } : {}),
            ...(sentAudios.length ? { audios: sentAudios } : {}),
          },
        ],
      }))
    ) {
      return true;
    }

    const hasFrames = mode !== "reference" && refImages.length > 0;
    const ratio =
      mode === "reference"
        ? referenceVideoRatio(this.config.model, videoOpts.ratio)
        : hasFrames
          ? "adaptive"
          : videoOpts.ratio === "adaptive"
            ? "16:9"
            : videoOpts.ratio;

    let result;
    try {
      result = await this.provider.generateVideo({
        model: this.config.model,
        prompt,
        mode,
        ...(refImages.length ? { images: refImages } : {}),
        ...(refVideos.length ? { videos: refVideos } : {}),
        ...(refAudios.length ? { audios: refAudios } : {}),
        resolution: videoOpts.resolution,
        duration: videoOpts.duration,
        ratio,
        signal: this.abort?.signal,
      });
    } catch (err) {
      if (this.abort?.signal.aborted || this.isAbortError(err)) {
        await this.finishGenerateCancel(sessionId, turn_id);
        return true;
      }
      this.emit({ type: "error", turn_id, message: String(err), code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    if (this.abort?.signal.aborted) {
      await this.finishGenerateCancel(sessionId, turn_id);
      return true;
    }

    let saved;
    try {
      saved = await this.store.saveVideo(sessionId, result.mime, result.base64, {
        maxBytes: MAX_GENERATED_VIDEO_BYTES,
      });
    } catch (err) {
      this.emit({ type: "error", turn_id, message: String(err), code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }

    const assistantMsgId = newId("msg");
    const assistantTraceId = newId("trace");
    if (
      !(await this.persistMessage(turn_id, {
        id: assistantMsgId,
        session_id: sessionId,
        turn_id,
        role: "assistant",
        content: "",
        videos: [saved],
        trace_id: assistantTraceId,
        created_at: nowIso(),
      }))
    ) {
      return true;
    }
    if (
      !(await this.persistTrace(turn_id, {
        id: assistantTraceId,
        session_id: sessionId,
        turn_id,
        type: "llm_response",
        message_id: assistantMsgId,
        detail: { video_count: 1 },
      }))
    ) {
      return true;
    }
    this.emit({
      type: "generated_videos",
      turn_id,
      message_id: assistantMsgId,
      videos: [saved],
    });
    this.turnOutcome = "completed";
    return true;
  }

  private async generateSpeechTurn(sessionId: string, turn_id: string, prompt: string): Promise<boolean> {
    if (!prompt) {
      this.emit({ type: "error", turn_id, message: "语音合成请先输入文本", code: "bad_request" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    this.emit({ type: "status", turn_id, phase: "generating_speech" });
    if (!this.provider.generateSpeech) {
      this.emit({ type: "error", turn_id, message: "Speech generation is not available", code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    const speechRequestId = newId("trace");
    if (
      !(await this.persistContext(turn_id, {
        sessionId,
        id: speechRequestId,
        turnId: turn_id,
        model: this.config.model,
        kind: "tts",
        messages: [{ role: "user", text: prompt }],
      }))
    ) {
      return true;
    }
    const ttsOpts = ttsOptionsFromConfig(this.config.tts);
    let result;
    try {
      result = await this.provider.generateSpeech({
        text: prompt,
        ...ttsOpts,
        signal: this.abort?.signal,
      });
    } catch (err) {
      if (this.abort?.signal.aborted || this.isAbortError(err)) {
        await this.finishGenerateCancel(sessionId, turn_id);
        return true;
      }
      this.emit({
        type: "error",
        turn_id,
        message: err instanceof Error ? err.message : String(err),
        code: "llm_error",
      });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    if (this.abort?.signal.aborted) {
      await this.finishGenerateCancel(sessionId, turn_id);
      return true;
    }
    let saved;
    try {
      saved = await this.store.saveAudio(sessionId, result.mime, result.base64, {
        maxBytes: MAX_GENERATED_AUDIO_BYTES,
      });
    } catch (err) {
      this.emit({
        type: "error",
        turn_id,
        message: err instanceof Error ? err.message : String(err),
        code: "llm_error",
      });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    const assistantMsgId = newId("msg");
    const assistantTraceId = newId("trace");
    if (
      !(await this.persistMessage(turn_id, {
        id: assistantMsgId,
        session_id: sessionId,
        turn_id,
        role: "assistant",
        content: "",
        audios: [saved],
        trace_id: assistantTraceId,
        created_at: nowIso(),
      }))
    ) {
      return true;
    }
    if (
      !(await this.persistTrace(turn_id, {
        id: assistantTraceId,
        session_id: sessionId,
        turn_id,
        type: "llm_response",
        message_id: assistantMsgId,
        detail: { audio_count: 1 },
      }))
    ) {
      return true;
    }
    this.emit({
      type: "generated_audios",
      turn_id,
      message_id: assistantMsgId,
      audios: [saved],
    });
    this.turnOutcome = "completed";
    return true;
  }

  private async transcribeAudioTurn(
    sessionId: string,
    turn_id: string,
    audios: AudioAttachment[],
  ): Promise<boolean> {
    if (audios.length !== 1) {
      this.emit({
        type: "error",
        turn_id,
        message: "语音识别请恰好附一段音频",
        code: "bad_request",
      });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    this.emit({ type: "status", turn_id, phase: "transcribing" });
    if (!this.provider.transcribeAudio) {
      this.emit({ type: "error", turn_id, message: "Audio transcription is not available", code: "llm_error" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    const audio = audios[0]!;
    let loaded;
    try {
      loaded = await this.store.readAudioForSend(sessionId, audio.path);
    } catch {
      this.emit({ type: "error", turn_id, message: "Audio file is missing", code: "bad_audio" });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    const asrRequestId = newId("trace");
    if (
      !(await this.persistContext(turn_id, {
        sessionId,
        id: asrRequestId,
        turnId: turn_id,
        model: this.config.model,
        kind: "asr",
        messages: [
          {
            role: "user",
            text: "",
            audios: [{ path: audio.path, bytes: loaded.bytes }],
          },
        ],
      }))
    ) {
      return true;
    }
    let text: string;
    try {
      text = await this.provider.transcribeAudio({
        audio: loaded.buffer,
        format: asrFormatFromMime(audio.mime),
        signal: this.abort?.signal,
      });
    } catch (err) {
      if (this.abort?.signal.aborted || this.isAbortError(err)) {
        await this.finishGenerateCancel(sessionId, turn_id);
        return true;
      }
      this.emit({
        type: "error",
        turn_id,
        message: err instanceof Error ? err.message : String(err),
        code: "llm_error",
      });
      this.emit({ type: "done", turn_id, reason: "error" });
      return true;
    }
    if (this.abort?.signal.aborted) {
      await this.finishGenerateCancel(sessionId, turn_id);
      return true;
    }
    const content = text.trim() || "（未识别到语音内容）";
    this.emit({ type: "text", turn_id, delta: content });
    const assistantMsgId = newId("msg");
    const assistantTraceId = newId("trace");
    if (
      !(await this.persistMessage(turn_id, {
        id: assistantMsgId,
        session_id: sessionId,
        turn_id,
        role: "assistant",
        content,
        trace_id: assistantTraceId,
        created_at: nowIso(),
      }))
    ) {
      return true;
    }
    if (
      !(await this.persistTrace(turn_id, {
        id: assistantTraceId,
        session_id: sessionId,
        turn_id,
        type: "llm_response",
        message_id: assistantMsgId,
        detail: { content_chars: content.length, transcribed: true },
      }))
    ) {
      return true;
    }
    this.turnOutcome = "completed";
    return true;
  }

  private async finishGenerateCancel(sessionId: string, turn_id: string): Promise<void> {
    if (
      !(await this.persistTrace(turn_id, {
        session_id: sessionId,
        turn_id,
        type: "cancel",
        detail: { reason: "user" },
      }))
    ) {
      return;
    }
    this.emit({ type: "done", turn_id, reason: "cancelled" });
  }
}

function normalizeVideoTurnOptions(
  raw: unknown,
): NonNullable<TurnSubmitOptions["video"]> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const video: NonNullable<TurnSubmitOptions["video"]> = {};
  if (
    row.mode === "text" ||
    row.mode === "first_frame" ||
    row.mode === "last_frame" ||
    row.mode === "first_last" ||
    row.mode === "reference"
  ) {
    video.mode = row.mode;
  }
  if (row.resolution === "480P" || row.resolution === "768P" || row.resolution === "2K") {
    video.resolution = row.resolution;
  }
  if (typeof row.duration === "number" && Number.isFinite(row.duration)) {
    video.duration = Math.round(row.duration);
  }
  if (
    row.ratio === "16:9" ||
    row.ratio === "9:16" ||
    row.ratio === "1:1" ||
    row.ratio === "4:3" ||
    row.ratio === "3:4" ||
    row.ratio === "21:9" ||
    row.ratio === "adaptive"
  ) {
    video.ratio = row.ratio;
  }
  return Object.keys(video).length ? video : undefined;
}

function normalizeImageTurnOptions(
  raw: unknown,
): NonNullable<TurnSubmitOptions["image"]> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const row = raw as Record<string, unknown>;
  const image: NonNullable<TurnSubmitOptions["image"]> = {};
  if (typeof row.size === "string" && (IMAGE_SIZE_TIERS as readonly string[]).includes(row.size)) {
    image.size = row.size as ImageModelOptions["size"];
  }
  if (typeof row.ratio === "string" && (IMAGE_RATIOS as readonly string[]).includes(row.ratio)) {
    image.ratio = row.ratio as ImageModelOptions["ratio"];
  }
  if (
    typeof row.format === "string" &&
    (IMAGE_OUTPUT_FORMATS as readonly string[]).includes(row.format)
  ) {
    image.format = row.format as ImageModelOptions["format"];
  }
  if (
    typeof row.background === "string" &&
    (IMAGE_BACKGROUNDS as readonly string[]).includes(row.background)
  ) {
    image.background = row.background as ImageModelOptions["background"];
  }
  if (typeof row.watermark === "boolean") image.watermark = row.watermark;
  if (
    typeof row.promptMode === "string" &&
    (IMAGE_PROMPT_MODES as readonly string[]).includes(row.promptMode)
  ) {
    image.promptMode = row.promptMode as ImageModelOptions["promptMode"];
  }
  return Object.keys(image).length ? image : undefined;
}

function normalizeTurnOptions(raw: unknown): TurnSubmitOptions | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as { video?: unknown; image?: unknown };
  const video = normalizeVideoTurnOptions(row.video);
  const image = normalizeImageTurnOptions(row.image);
  if (!video && !image) return null;
  return {
    ...(video ? { video } : {}),
    ...(image ? { image } : {}),
  };
}
