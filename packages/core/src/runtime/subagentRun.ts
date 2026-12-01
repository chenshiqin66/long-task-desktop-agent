import { newId, nowIso } from "../ids.js";
import type { AgentConfig, Message, ToolCall, TraceEvent } from "../types.js";

/** Parent turn hears these. They use the parent turn id so the transcript gate keeps them. */
export type SubagentToolEvent =
  | { type: "tool_call"; tool_call: ToolCall }
  | { type: "tool_result"; tool_call_id: string; content: string; is_error: boolean };
import { assembleContext, buildSystemContent } from "../context/assemble.js";
import { projectAuditMessages, toolsFingerprint } from "../context/auditContext.js";
import { prepareOutbound } from "../context/images.js";
import {
  TURN_WARN_RATIO,
  estimateJsonTokens,
  estimateRequestTokens,
  estimateTextTokens,
  mediaTokenEstimateOfMessage,
  messageTokenCost,
  outboundMediaCounts,
  resolveTokenLimits,
} from "../context/tokenBudget.js";
import {
  createCalibrationStore,
  type CalibrationStore,
} from "../context/tokenCalibration.js";
import type { LlmProvider } from "../provider/types.js";
import { extractSkillTokens } from "../skills/tokens.js";
import { listInstalledSkills, readInstalledSkillFile } from "../skills/installedSkills.js";
import { fullyAttachedSkillNames, type SkillBodyAttachment } from "../skills/prompt.js";
import {
  capSubagentResult,
  exploreSystemPrompt,
  subagentToolRounds,
  toolRoundsNote,
  workerSystemPrompt,
  type SubagentType,
} from "../tools/agentTool.js";
import { ToolHost } from "../tools/host.js";
import type { ToolResult } from "../tools/types.js";
import { SubagentStore, subagentDir, processStartId, type SubagentMeta } from "../store/subagentStore.js";

const CANCELLED = "Cancelled: subagent stopped.";

/**
 * One subagent run. Its transcript lives under the parent session and is not
 * appended to the parent messages. The return value is the only text the parent sees.
 */
export async function runIsolatedSubagent(opts: {
  workspacePath: string;
  sessionId: string;
  parentTurnId: string;
  parentToolCallId: string;
  config: AgentConfig;
  provider: LlmProvider;
  skillsRoot: string;
  tools: ToolHost;
  signal: AbortSignal;
  subagentType: SubagentType;
  task: string;
  description: string;
  outputDir?: string;
  /** Set by the parent when it has already claimed taskId as this id. */
  agentId?: string;
  taskId?: string;
  /** Instruction files from the parent's turn. Appended for worker only. */
  instructions?: string;
  /** Live tool rows for the parent transcript. Omit in tests that only check the receipt. */
  onTool?: (event: SubagentToolEvent) => void;
  /** Calibration store. Tests pass a temporary file; production uses agent home. */
  calibration?: CalibrationStore;
}): Promise<ToolResult> {
  const agentId = opts.agentId ?? newId("subagent");
  const turnId = newId("turn");
  const dir = subagentDir(opts.workspacePath, opts.sessionId, agentId);
  const now = nowIso();
  const meta: SubagentMeta = {
    agent_id: agentId,
    session_id: opts.sessionId,
    turn_id: turnId,
    parent_turn_id: opts.parentTurnId,
    parent_tool_call_id: opts.parentToolCallId,
    subagent_type: opts.subagentType,
    description: opts.description,
    ...(opts.outputDir ? { output_dir: opts.outputDir } : {}),
    status: "running",
    process_id: processStartId,
    created_at: now,
    updated_at: now,
  };
  const store = await SubagentStore.create(dir, meta);
  const toolRounds = subagentToolRounds(opts.subagentType, opts.config.maxSteps);
  const baseSystem =
    opts.subagentType === "worker"
      ? workerSystemPrompt(opts.workspacePath, opts.outputDir ?? "", toolRounds)
      : exploreSystemPrompt(opts.workspacePath, toolRounds);
  const systemPrompt =
    opts.subagentType === "worker" && opts.instructions ? `${baseSystem}\n\n${opts.instructions}` : baseSystem;
  const installed = (await listInstalledSkills(opts.skillsRoot)).filter((skill) => skill.enabled);
  const skillBodies = await bodiesForTask(opts.task, opts.skillsRoot, opts.config.maxReadChars);
  const attached = fullyAttachedSkillNames(skillBodies);
  const messages: Message[] = [
    {
      id: newId("msg"),
      session_id: opts.sessionId,
      turn_id: turnId,
      role: "user",
      content: assignedTaskText(opts.task, opts.taskId, agentId),
      created_at: nowIso(),
    },
  ];
  await store.appendMessage(messages[0]!);
  await trace(store, opts.sessionId, turnId, "turn_start", {
    parent_tool_call_id: opts.parentToolCallId,
    subagent_type: opts.subagentType,
  });
  const files: string[] = [];
  let steps = 0;
  let finalText = "";
  let failed = false;
  const calibration = opts.calibration ?? createCalibrationStore();
  let turnTokensUsed = 0;
  let turnLimitWarned = false;

  const finish = async (status: SubagentMeta["status"], result: ToolResult): Promise<ToolResult> => {
    await store.updateMeta({ status });
    return result;
  };

  try {
    while (true) {
      if (opts.signal.aborted) {
        return finish("cancelled", {
          content: capSubagentResult(CANCELLED, files),
          is_error: true,
        });
      }

      const currentUser = messages[messages.length - 1]!;
      const tools = opts.tools.listDefinitions();
      const fingerprint = toolsFingerprint(tools);
      const calibrationFactor = calibration.factorFor(opts.config.baseUrl, opts.config.model);
      const resolution = resolveTokenLimits({
        model: opts.config,
        fixed: {
          systemTokens: estimateTextTokens(
            buildSystemContent({ systemPrompt, installedSkills: installed, skillBodies }),
          ),
          toolSchemaTokens: estimateJsonTokens(JSON.stringify(fingerprint.tools)),
          mediaTokenEstimate: mediaTokenEstimateOfMessage(currentUser),
          currentMessageTokens: messageTokenCost(currentUser),
        },
        mode: "normal",
      });
      if (!resolution.ok) {
        failed = true;
        finalText = `Subagent stopped: ${resolution.message}`;
        await trace(store, opts.sessionId, turnId, "context_limit_exceeded", {
          code: resolution.code,
          message: resolution.message,
        });
        break;
      }
      const limits = resolution.limits;
      const ctx = assembleContext({
        systemPrompt,
        history: messages.slice(0, -1),
        currentUser,
        installedSkills: installed,
        skillBodies,
        budget: {
          historyTokenLimit: limits.historyTokenLimit,
          toolResultKeepTokens: limits.toolResultKeepTokens,
        },
      });
      const prepared = await prepareOutbound(ctx.messages, async () => null);
      const requestId = newId("trace");
      const breakdown = estimateRequestTokens({
        messages: prepared.messages,
        toolsWire: fingerprint.tools,
        media: outboundMediaCounts(prepared.messages),
        calibrationFactor,
      });
      if (breakdown.requestTokenEstimate > limits.inputTokenLimit) {
        failed = true;
        finalText = "Subagent stopped: context limit exceeded.";
        await trace(store, opts.sessionId, turnId, "context_limit_exceeded", {
          request_id: requestId,
          approx_tokens: breakdown.requestTokenEstimate,
          input_token_limit: limits.inputTokenLimit,
          breakdown: {
            system_tokens: breakdown.systemTokens,
            tool_schema_tokens: breakdown.toolSchemaTokens,
            media_token_estimate: breakdown.mediaTokenEstimate,
            current_message_tokens: breakdown.currentMessageTokens,
            history_tokens: breakdown.historyTokens,
          },
        });
        break;
      }
      const projected = turnTokensUsed + breakdown.requestTokenEstimate + limits.activeOutputTokens;
      if (projected > limits.turnTokenLimit) {
        failed = true;
        finalText = "Subagent stopped: turn token limit reached.";
        await trace(store, opts.sessionId, turnId, "turn_token_limit", {
          action: "stop",
          turn_tokens_used: turnTokensUsed,
          projected_tokens: projected,
          turn_token_limit: limits.turnTokenLimit,
        });
        break;
      }
      await trace(store, opts.sessionId, turnId, "llm_request", {
        model: opts.config.model,
        context_id: requestId,
        message_count: prepared.messages.length,
        approx_tokens: breakdown.requestTokenEstimate,
        raw_request_tokens: breakdown.rawRequestTokens,
        calibration_factor: breakdown.calibrationFactor,
        estimate_safety_factor: breakdown.estimateSafetyFactor,
        input_token_limit: limits.inputTokenLimit,
        context_target_tokens: limits.contextTargetTokens,
        degrade_level: "normal",
        breakdown: {
          system_tokens: breakdown.systemTokens,
          tool_schema_tokens: breakdown.toolSchemaTokens,
          media_token_estimate: breakdown.mediaTokenEstimate,
          current_message_tokens: breakdown.currentMessageTokens,
          history_tokens: breakdown.historyTokens,
        },
      });
      await store.appendContext(fingerprint.sha256, fingerprint.tools, {
        type: "request",
        id: requestId,
        turn_id: turnId,
        model: opts.config.model,
        messages: projectAuditMessages(prepared.messages, prepared.sentImages),
      });

      let assistantText = "";
      const toolCalls: ToolCall[] = [];
      const llmWarnings: string[] = [];
      let llmError: string | undefined;
      let usage: TraceEvent["token_usage"];
      try {
        for await (const chunk of opts.provider.chatStream({
          messages: prepared.messages,
          tools,
          model: opts.config.model,
          maxTokens: limits.activeOutputTokens,
          signal: opts.signal,
        })) {
          if (opts.signal.aborted) break;
          if (chunk.type === "text" && chunk.text) assistantText += chunk.text;
          else if (chunk.type === "tool_call_delta" && chunk.tool_call) toolCalls.push(chunk.tool_call);
          else if (chunk.type === "usage") usage = chunk.usage;
          else if (chunk.type === "warning" && chunk.warning) llmWarnings.push(chunk.warning);
          else if (chunk.type === "error") llmError = chunk.error ?? "llm error";
        }
      } catch (err) {
        if (!opts.signal.aborted) llmError = String(err);
      }
      for (const warning of llmWarnings) {
        await trace(store, opts.sessionId, turnId, "llm_warning", {
          request_id: requestId,
          message: warning,
        });
      }

      if (opts.signal.aborted) {
        return finish("cancelled", {
          content: capSubagentResult(CANCELLED, files),
          is_error: true,
        });
      }
      if (llmError) {
        failed = true;
        finalText = `Subagent model error: ${llmError}`;
        await trace(store, opts.sessionId, turnId, "llm_error", { error: llmError }, usage);
        break;
      }

      if (usage && (usage.prompt_tokens != null || usage.completion_tokens != null)) {
        if (usage.prompt_tokens != null) {
          void calibration.update(
            opts.config.baseUrl,
            opts.config.model,
            usage.prompt_tokens,
            breakdown.rawRequestTokens,
          );
        }
        turnTokensUsed += (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0);
      } else {
        turnTokensUsed += breakdown.requestTokenEstimate + estimateTextTokens(assistantText);
      }

      const assistant: Message = {
        id: newId("msg"),
        session_id: opts.sessionId,
        turn_id: turnId,
        role: "assistant",
        content: assistantText,
        tool_calls: toolCalls.length ? toolCalls : undefined,
        created_at: nowIso(),
      };
      messages.push(assistant);
      await store.appendMessage(assistant);
      await trace(store, opts.sessionId, turnId, "llm_response", {
        content_chars: assistantText.length,
        tool_calls: toolCalls.map((call) => call.function.name),
        calibrated: usage?.prompt_tokens != null,
      }, usage);

      if (!turnLimitWarned && turnTokensUsed >= TURN_WARN_RATIO * limits.turnTokenLimit) {
        turnLimitWarned = true;
        await trace(store, opts.sessionId, turnId, "turn_token_limit", {
          action: "warn",
          turn_tokens_used: turnTokensUsed,
          turn_token_limit: limits.turnTokenLimit,
        });
      }
      if (toolCalls.length > 0 && turnTokensUsed >= limits.turnTokenLimit) {
        const stopContent = "Subagent stopped: turn token limit reached.";
        for (const tc of toolCalls) {
          opts.onTool?.({ type: "tool_call", tool_call: tc });
          opts.onTool?.({
            type: "tool_result",
            tool_call_id: tc.id,
            content: stopContent,
            is_error: true,
          });
          const toolMsg: Message = {
            id: newId("msg"),
            session_id: opts.sessionId,
            turn_id: turnId,
            role: "tool",
            name: tc.function.name,
            tool_call_id: tc.id,
            tool_call_arguments: tc.function.arguments,
            content: stopContent,
            is_error: true,
            created_at: nowIso(),
          };
          messages.push(toolMsg);
          await store.appendMessage(toolMsg);
        }
        await trace(store, opts.sessionId, turnId, "turn_token_limit", {
          action: "stop",
          turn_tokens_used: turnTokensUsed,
          turn_token_limit: limits.turnTokenLimit,
        });
        failed = true;
        finalText = stopContent;
        break;
      }

      if (toolCalls.length === 0) {
        finalText = assistantText;
        break;
      }

      if (steps >= toolRounds) {
        const notice = `Reached max tool steps (${toolRounds}). Stopped.`;
        for (const tc of toolCalls) {
          opts.onTool?.({ type: "tool_call", tool_call: tc });
          opts.onTool?.({
            type: "tool_result",
            tool_call_id: tc.id,
            content: `Skipped: reached max tool steps (${toolRounds}).`,
            is_error: true,
          });
          const toolMsg: Message = {
            id: newId("msg"),
            session_id: opts.sessionId,
            turn_id: turnId,
            role: "tool",
            name: tc.function.name,
            tool_call_id: tc.id,
            tool_call_arguments: tc.function.arguments,
            content: `Skipped: reached max tool steps (${toolRounds}).`,
            is_error: true,
            created_at: nowIso(),
          };
          messages.push(toolMsg);
          await store.appendMessage(toolMsg);
        }
        finalText = assistantText.trim() ? `${assistantText.trim()}\n\n${notice}` : notice;
        break;
      }

      steps += 1;
      for (const tc of toolCalls) {
        if (opts.signal.aborted) {
          return finish("cancelled", {
            content: capSubagentResult(CANCELLED, files),
            is_error: true,
          });
        }
        opts.onTool?.({ type: "tool_call", tool_call: tc });
        const executed = await opts.tools.execute(tc.function.name, tc.function.arguments, {
          workspacePath: opts.workspacePath,
          signal: opts.signal,
          bashTimeoutMs: opts.config.bashTimeoutMs,
          maxToolOutputChars: opts.config.maxToolOutputChars,
          maxReadChars: opts.config.maxReadChars,
          maxSearchResults: opts.config.maxSearchResults,
          searchBaseUrl: opts.config.searchBaseUrl,
          searchApiKey: opts.config.searchApiKey,
          skillsRoot: opts.skillsRoot,
          attachedSkillNames: attached,
          sessionId: opts.sessionId,
          toolCallId: tc.id,
          taskOwner: agentId,
          ...(opts.outputDir ? { writeRoot: opts.outputDir } : {}),
        });
        const result = {
          content: `${toolRoundsNote(steps, toolRounds)}\n\n${executed.content}`,
          is_error: executed.is_error,
        };
        opts.onTool?.({
          type: "tool_result",
          tool_call_id: tc.id,
          content: result.content,
          is_error: result.is_error,
        });
        if (!result.is_error) noteFile(files, tc);
        const toolMsg: Message = {
          id: newId("msg"),
          session_id: opts.sessionId,
          turn_id: turnId,
          role: "tool",
          name: tc.function.name,
          tool_call_id: tc.id,
          tool_call_arguments: tc.function.arguments,
          content: result.content,
          is_error: result.is_error,
          created_at: nowIso(),
        };
        messages.push(toolMsg);
        await store.appendMessage(toolMsg);
        await trace(store, opts.sessionId, turnId, "tool_result", {
          tool: tc.function.name,
          is_error: result.is_error,
        });
      }
    }
  } catch (err) {
    failed = true;
    finalText = `Subagent failed: ${String(err)}`;
  }

  return finish(failed ? "error" : "completed", {
    content: capSubagentResult(finalText, files),
    is_error: failed,
  });
}

function assignedTaskText(task: string, taskId: string | undefined, agentId: string): string {
  if (!taskId) return task;
  return `Task #${taskId} is already claimed as you (${agentId}). When the work is finished, call complete_task with task_id ${taskId} and omit owner. You may list and claim other pending tasks. You cannot create, edit, or delete tasks, and you cannot message another subagent.\n\n${task}`;
}

async function trace(
  store: SubagentStore,
  sessionId: string,
  turnId: string,
  type: string,
  detail: Record<string, unknown>,
  tokenUsage?: TraceEvent["token_usage"],
): Promise<void> {
  const event: TraceEvent = {
    id: newId("trace"),
    session_id: sessionId,
    turn_id: turnId,
    type,
    timestamp: nowIso(),
    detail,
    ...(tokenUsage ? { token_usage: tokenUsage } : {}),
  };
  await store.appendTrace(event);
}

function noteFile(files: string[], tc: ToolCall): void {
  if (tc.function.name !== "write" && tc.function.name !== "edit" && tc.function.name !== "delete") {
    return;
  }
  try {
    const args = JSON.parse(tc.function.arguments) as { path?: unknown };
    if (typeof args.path === "string" && args.path.trim() && !files.includes(args.path)) {
      files.push(args.path);
    }
  } catch {
    /* the tool result still stands */
  }
}

async function bodiesForTask(
  task: string,
  skillsRoot: string,
  maxReadChars: number,
): Promise<SkillBodyAttachment[]> {
  const bodies: SkillBodyAttachment[] = [];
  for (const name of extractSkillTokens(task)) {
    const result = await readInstalledSkillFile(name, undefined, maxReadChars, skillsRoot);
    if (result.is_error || !result.directory) continue;
    bodies.push({ name, directory: result.directory, body: result.content });
  }
  return bodies;
}
