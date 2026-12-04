import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createPathPolicy, type PathPolicy } from "../pathPolicy.js";
import {
  platformShellKind,
  runShellCommand,
  SHELL_OUTPUT_MAX_BYTES,
  type ShellKind,
} from "./bash.js";
import type { Tool, ToolContext, ToolResult } from "./types.js";
import { relativeToolResultPath } from "./toolReceipt.js";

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

/** Assemble the first outbound shell receipt without clamping the ~2000-character preview. */
export function composeShellReceipt(note: string, preview: string, savedPath: string): string {
  const parts = [note];
  if (preview) parts.push(preview);
  if (savedPath && !note.includes(savedPath)) {
    parts.push(`Full output saved at: ${savedPath}`);
  }
  return parts.join("\n");
}

function sizeLimitLabel(maxOutputBytes: number): string {
  if (maxOutputBytes === SHELL_OUTPUT_MAX_BYTES) return "50 MB";
  return `${maxOutputBytes} bytes`;
}

export const shellTool: Tool = {
  definition: {
    name: SHELL_TOOL_NAME,
    description:
      "Run a command with PowerShell on Windows or bash on other platforms. cwd defaults to the workspace and must resolve to a writable root. The command string is not inspected for paths, and this tool does not provide a filesystem sandbox. Complete stdout and stderr are written to a session tool-results file; lines longer than 2000 characters are wrapped. When that output is longer than 2000 characters, this tool returns a receipt with a preview of about 2000 characters (about 20% from the start and 80% from the end) and a workspace-relative path; call read with offset and limit to see more. Capture stops when the command exits, the timeout is reached, the user cancels, or the saved file reaches 50 MB. A 50 MB stop is not a complete capture. The default timeout is the session shell timeout (60 seconds unless configured otherwise). Output is not limited by the 20,000-character tool output cap.",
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

    const rel = relativeToolResultPath(ctx, SHELL_TOOL_NAME);
    const artifactPath = resolve(ctx.workspacePath, rel);
    const maxOutputBytes = ctx.shellMaxOutputBytes ?? SHELL_OUTPUT_MAX_BYTES;
    const captured = await runShellCommand(kind as ShellKind, command, resolved.real, timeout, {
      signal: ctx.signal,
      artifactPath,
      maxOutputBytes,
    });

    const isError = captured.endedBy === "exit" ? captured.is_error : true;
    if (!captured.wroteArtifact) {
      return { content: captured.content, is_error: isError };
    }

    const notes: string[] = [];
    if (captured.endedBy === "size_limit") {
      notes.push(
        `shell receipt. ${captured.totalChars} characters written before the ${sizeLimitLabel(maxOutputBytes)} output size limit ended the process. The saved file is not complete.`,
      );
    } else if (captured.endedBy === "timeout") {
      notes.push(`shell receipt. ${captured.totalChars} characters. Command timeout after ${timeout}ms.`);
    } else if (captured.endedBy === "cancel") {
      notes.push(`shell receipt. ${captured.totalChars} characters. Command cancelled.`);
    } else {
      notes.push(`shell receipt. ${captured.totalChars} characters.`);
    }
    notes.push(`Full output saved at: ${rel}`);
    notes.push("To read more, call read with offset and limit.");

    return {
      content: composeShellReceipt(notes.join("\n"), captured.content, rel),
      is_error: isError,
    };
  },
};
