import { openBlockedBy, TaskStore, type TaskRecord } from "../store/taskStore.js";
import { MAIN_TASK_OWNER } from "../tools/taskTools.js";
import { SHELL_TOOL_NAME } from "../tools/bash.js";
import { RUN_SKILL_SCRIPT_TOOL_NAME } from "../tools/runSkillScript.js";

/**
 * Tools that mean the parent is doing the listed work itself.
 * Reads, task tools, ask_user, and subagent assignment do not count:
 * assignment already claims as the subagent, and a survey should stay pending
 * until it is handed to explore.
 */
export function isMainWorkTool(name: string): boolean {
  if (name === "bash" || name === "powershell" || name === SHELL_TOOL_NAME) return true;
  if (name === "write_file" || name === "str_replace" || name === "delete_file") return true;
  if (name === RUN_SKILL_SCRIPT_TOOL_NAME) return true;
  return name.startsWith("mcp__");
}

/**
 * The one unblocked pending task the parent should take, or null when the
 * choice would be a guess (none, several, or main already holds one).
 */
export function pickMainWorkClaim(tasks: readonly TaskRecord[]): string | null {
  if (tasks.some((task) => task.status === "in_progress" && task.owner === MAIN_TASK_OWNER)) {
    return null;
  }
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const claimable = tasks.filter(
    (task) => task.status === "pending" && openBlockedBy(task, byId).length === 0,
  );
  if (claimable.length !== 1) return null;
  return claimable[0]!.id;
}

/**
 * If the parent is starting work and exactly one task is claimable, claim it
 * as main so the list matches what is actually running.
 */
export async function maybeClaimMainWork(
  store: TaskStore,
  toolName: string,
): Promise<TaskRecord | null> {
  if (!isMainWorkTool(toolName)) return null;
  const snapshot = await store.list();
  const id = pickMainWorkClaim(snapshot.tasks);
  if (!id) return null;
  const claimed = await store.claim(id, MAIN_TASK_OWNER);
  return claimed.ok ? claimed.value : null;
}
