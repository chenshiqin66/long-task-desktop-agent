import { stat } from "node:fs/promises";
import { createPathPolicy, type PathPolicy } from "../pathPolicy.js";
import { platformShellKind, runShellCommand, type ShellKind } from "./bash.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";
import { persistLongToolResult } from "./toolReceipt.js";

export const SHELL_TOOL_NAME = "shell";

function policyOf(ctx: ToolContext): PathPolicy {
  return (
    ctx.pathPolicy ??
    createPathPolicy({
      workspacePath: ctx.workspacePath,
      additionalRoots: ctx.additionalRoots?.map((path) => ({ path })),
    })
  );
}

export const shellTool: Tool = {
  definition: {
    name: SHELL_TOOL_NAME,
    description:
      "Run a command with PowerShell on Windows or bash on other platforms. cwd defaults to the workspace and must resolve to a writable root. The command string is not inspected for paths, and this tool does not provide a filesystem sandbox. When the captured output is longer than 2000 characters, that capture is saved on disk and this tool returns a receipt with a workspace-relative path; call read with offset and limit to see more. Capture itself stops at the tool output limit (default 20,000 characters); if that limit is hit, the saved file is the truncated capture, not the process's complete output.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          description: 'Shell kind: "powershell" or "bash". Must match the host platform.',
        },
        command: { type: "string", description: "Command to run." },
        cwd: { type: "string", description: "Working directory. Defaults to the workspace root. Must be a writable root." },
        timeout: { type: "number", description: "Timeout in milliseconds. Defaults to the session shell timeout." },
      },
      required: ["kind", "command"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const kind = args.kind;
    if (kind !== "powershell" && kind !== "bash") {
      return { content: "Missing or invalid kind; use powershell or bash", is_error: true };
    }
    if (kind !== platformShellKind()) {
      return { content: `Shell kind ${kind} is not supported on this platform`, is_error: true };
    }
    const command = typeof args.command === "string" ? args.command : "";
    if (!command) return { content: "Missing command", is_error: true };
    if (ctx.signal?.aborted) return { content: "Command cancelled", is_error: true };

    const cwdArg = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : ".";
    const resolved = await policyOf(ctx).resolveExisting(cwdArg, { forWrite: true });
    if ("error" in resolved) return { content: resolved.error, is_error: true };

    try {
      const info = await stat(resolved.real);
      if (!info.isDirectory()) {
        return { content: `cwd is not a directory: ${resolved.displayPath}`, is_error: true };
      }
    } catch (err) {
      return { content: String(err), is_error: true };
    }

    const timeout =
      typeof args.timeout === "number" && Number.isFinite(args.timeout) && args.timeout > 0
        ? Math.floor(args.timeout)
        : ctx.bashTimeoutMs;

    const result = await runShellCommand(kind as ShellKind, command, resolved.real, timeout, {
      maxOutputChars: ctx.maxToolOutputChars,
      signal: ctx.signal,
    });
    return persistLongToolResult(ctx, SHELL_TOOL_NAME, result);
  },
};
