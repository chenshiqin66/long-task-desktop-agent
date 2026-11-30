import type { Tool, ToolContext, ToolDefinition, ToolResult } from "./types.js";
import { truncateOutput } from "./bash.js";
import { globTool } from "./glob.js";
import { grepTool } from "./grep.js";
import { readTool } from "./read.js";
import { writeTool } from "./write.js";
import { editTool } from "./edit.js";
import { listTool } from "./list.js";
import { deleteTool } from "./delete.js";
import { skillTool } from "./skill.js";
import { shellTool, SHELL_TOOL_NAME } from "./shell.js";
import { webSearchTool } from "./webSearch.js";
import { memoryReadTool } from "./memoryTools.js";
import { runSkillScriptTool } from "./runSkillScript.js";
import { ASK_USER_NOT_LOCAL, ASK_USER_TOOL_NAME, askUserTool } from "./askUserTool.js";
import { AGENT_NOT_LOCAL, AGENT_TOOL_NAME, agentTool } from "./agentTool.js";
import { taskTools } from "./taskTools.js";
import { isDangerousBash } from "./dangerous.js";

export { truncateOutput, SHELL_TOOL_NAME, isDangerousBash };
export { resolveWebSearchUrl } from "./webSearch.js";
export type { Tool, ToolContext, ToolDefinition, ToolResult } from "./types.js";

export function createBuiltinTools(): Tool[] {
  return [
    shellTool,
    globTool,
    grepTool,
    readTool,
    writeTool,
    editTool,
    listTool,
    deleteTool,
    skillTool,
    webSearchTool,
    askUserTool,
    memoryReadTool,
    runSkillScriptTool,
    agentTool,
    ...taskTools,
  ];
}

export class ToolHost {
  private readonly byName: Map<string, Tool>;

  constructor(tools: Tool[] = createBuiltinTools()) {
    this.byName = new Map(tools.map((t) => [t.definition.name, t]));
  }

  listDefinitions(): ToolDefinition[] {
    return [...this.byName.values()].map((t) => t.definition);
  }

  /** Builtins win a name clash. The caller hears about the dropped extra names by their absence. */
  merge(extra: readonly Tool[]): ToolHost {
    const tools = [...this.byName.values()];
    const seen = new Set(this.byName.keys());
    for (const tool of extra) {
      if (seen.has(tool.definition.name)) continue;
      seen.add(tool.definition.name);
      tools.push(tool);
    }
    return new ToolHost(tools);
  }

  /** Tools whose names are in `names` and already registered on this host. */
  subset(names: readonly string[]): ToolHost {
    const allow = new Set(names);
    const tools = [...this.byName.values()].filter((tool) => allow.has(tool.definition.name));
    return new ToolHost(tools);
  }

  async execute(name: string, argsJson: string, ctx: ToolContext): Promise<ToolResult> {
    if (name === ASK_USER_TOOL_NAME || name === AGENT_TOOL_NAME) {
      if (this.byName.has(name)) {
        throw new Error(name === ASK_USER_TOOL_NAME ? ASK_USER_NOT_LOCAL : AGENT_NOT_LOCAL);
      }
      const content =
        name === ASK_USER_TOOL_NAME
          ? "ask_user is not available in this agent. State the question in your final reply."
          : "subagent is not available in this agent. Do not delegate. State the result in your final reply.";
      return { content, is_error: true };
    }
    if (process.platform === "win32" && (name === "bash" || name === "powershell")) {
      return {
        content:
          `Unknown tool: ${name}. This agent runs on Windows. Call shell with kind powershell, using PowerShell syntax and Windows paths.`,
        is_error: true,
      };
    }
    const tool = this.byName.get(name);
    if (!tool) return { content: `Unknown tool: ${name}`, is_error: true };
    let args: Record<string, unknown> = {};
    try {
      args = argsJson ? (JSON.parse(argsJson) as Record<string, unknown>) : {};
    } catch (err) {
      return { content: `Invalid JSON arguments: ${String(err)}`, is_error: true };
    }
    try {
      return await tool.execute(args, ctx);
    } catch (err) {
      return { content: String(err), is_error: true };
    }
  }
}
