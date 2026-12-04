import type { MemoryStore } from "../memory/store.js";
import type { PathPolicy } from "../pathPolicy.js";
import type { MapPayload } from "../types.js";

export interface ToolResult {
  content: string;
  is_error: boolean;
  /** Structured map derived from an Amap MCP result. Not sent to the model. */
  map?: MapPayload;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolContext {
  workspacePath: string;
  pathPolicy?: PathPolicy;
  additionalRoots?: readonly string[];
  signal?: AbortSignal;
  bashTimeoutMs: number;
  maxToolOutputChars: number;
  /**
   * Optional override of the shell artifact size cap, in bytes.
   * Production uses 50 MB. Tests may lower this. Other tools must ignore it.
   */
  shellMaxOutputBytes?: number;
  /** Character budget for skill body rendering and skill file reads. The read tool must not use this field; it has its own 25k-token / 256KB / 2000-line caps. */
  maxReadChars: number;
  maxSearchResults: number;
  /** web_search endpoint. Empty means DeepSeek's default. Independent of the chat model. */
  searchBaseUrl?: string;
  /** DeepSeek API key for web_search. Required; never logged by tools. No fallback to the chat model's key. */
  searchApiKey?: string;
  fetchImpl?: typeof fetch;
  /** Skill names whose bodies are already attached to this submit. */
  attachedSkillNames?: ReadonlySet<string>;
  /** Installed-skill root. Defaults to the user skills directory. */
  skillsRoot?: string;
  /** Worker subagent: writes must stay inside this workspace-relative directory. */
  writeRoot?: string;
  /** Session whose task list these tools read. Subagents use the parent session. */
  sessionId?: string;
  /** Id of the current tool call; used to name the receipt dump file. */
  toolCallId?: string;
  /**
   * Owner used when claim_task or complete_task omits owner.
   * The parent leaves this unset and is recorded as main. A subagent sets its own id.
   */
  taskOwner?: string;
  /**
   * Parent turn: writes into these directories fail. Set for output_dir values
   * claimed by subagents in the same assistant response.
   */
  blockedOutputDirs?: readonly string[];
  /** Memory for this workspace. Only the parent session has it. */
  memory?: MemoryStore;
}

export interface Tool {
  definition: ToolDefinition;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}
