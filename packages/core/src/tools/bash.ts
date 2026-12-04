import { spawn, spawnSync, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { dirname, join } from "node:path";
import type { Tool, ToolContext, ToolResult } from "./types.js";
import { isDangerousBash } from "./dangerous.js";

export function truncateOutput(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "\n...[truncated]";
}

/** Kill bash and its children. SIGKILL alone often leaves Git-Bash trees alive on Windows (EBUSY). */
export function forceKillChild(child: ChildProcess): void {
  if (process.platform === "win32") {
    const pid = child.pid;
    if (pid) {
      // taskkill may not be on PATH in stripped environments; its absolute path still works.
      const taskkill = process.env.SystemRoot
        ? join(process.env.SystemRoot, "System32", "taskkill.exe")
        : "taskkill";
      try {
        // sync so cwd unlocks before tests' afterEach rm
        const killed = spawnSync(taskkill, ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        if (!killed.error) return;
      } catch {
        /* fall through */
      }
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* ignore */
  }
}

/** Reject oversized shell payloads that should use write / edit instead. */
export const MAX_BASH_COMMAND_CHARS = 8_000;

/** Disk cap for a streamed shell artifact. Independent of maxToolOutputChars. */
export const SHELL_OUTPUT_MAX_BYTES = 50 * 1024 * 1024;
/** First outbound preview budget, and the threshold above which shell returns a receipt. */
export const SHELL_PREVIEW_MAX_CHARS = 2_000;
/** Wrap artifact lines at the same width read will materialize. */
export const SHELL_WRAP_LINE_CHARS = 2_000;

/** Tool name sent to the model. On Windows this is PowerShell, so the model does not emit bash. */
export const SHELL_TOOL_NAME = process.platform === "win32" ? "powershell" : "bash";

const POWERSHELL_DESCRIPTION =
  "Run a command in the workspace with Windows PowerShell (powershell.exe). The host is Windows: use PowerShell 5.1 syntax and Windows paths (C:\\folder\\file). PowerShell 5.1 has no && or ||; chain with semicolons or if. Do not launch bash.exe, wsl.exe, or Git Bash, and do not use /mnt, /usr, apt, or fc-list. Do not create or edit file contents with here-strings, Set-Content, Add-Content, Out-File, or redirection; use write or edit. Prefer list, read, glob, and grep for inspection.";

const BASH_DESCRIPTION =
  "Run a shell command in the workspace directory. Do not use bash to create or edit file contents (no heredoc, echo/printf redirects); use write or edit instead. Prefer list / read / glob / grep for inspection when possible.";

export const bashTool: Tool = {
  definition: {
    name: SHELL_TOOL_NAME,
    description: process.platform === "win32" ? POWERSHELL_DESCRIPTION : BASH_DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description:
            process.platform === "win32"
              ? "Windows PowerShell command to run in the workspace"
              : "Shell command to run",
        },
      },
      required: ["command"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const command = String(args.command ?? "");
    if (!command) return { content: "Missing command", is_error: true };
    if (command.length > MAX_BASH_COMMAND_CHARS) {
      return {
        content: `Command too long (${command.length} chars; max ${MAX_BASH_COMMAND_CHARS}). Use write or edit for file content instead of shell redirection or here-strings.`,
        is_error: true,
      };
    }
    if (isDangerousBash(command)) {
      return { content: "Blocked dangerous command", is_error: true };
    }
    return runBash(command, ctx);
  },
};

/**
 * Windows PowerShell 5.1 reads -EncodedCommand as UTF-16LE, so Chinese paths survive.
 * The wrapper makes a native non-zero exit fail the tool. PowerShell otherwise
 * exits 0 when the last pipeline stage (for example `tail`) succeeds.
 */
function encodePowerShell(command: string): string {
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false",
    "$OutputEncoding = [Console]::OutputEncoding",
    "$LASTEXITCODE = 0",
    command,
    "if (-not $?) { exit 1 }",
    "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
  ].join("\n");
  return Buffer.from(script, "utf16le").toString("base64");
}

export type ShellKind = "powershell" | "bash";

export function platformShellKind(): ShellKind {
  return process.platform === "win32" ? "powershell" : "bash";
}

function spawnShell(kind: ShellKind, command: string, cwd: string): ChildProcessWithoutNullStreams {
  if (kind === "powershell") {
    return spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowerShell(command)],
      { cwd, env: process.env, windowsHide: true },
    );
  }
  return spawn("bash", ["-lc", command], {
    cwd,
    env: process.env,
    windowsHide: true,
  });
}

export type ShellEndedBy = "exit" | "timeout" | "cancel" | "size_limit" | "spawn_error";

export interface ShellCommandResult extends ToolResult {
  endedBy: ShellEndedBy;
  totalChars: number;
  wroteArtifact: boolean;
  exitCode: number | null;
}

export interface ShellCommandOptions {
  signal?: AbortSignal;
  /** Absolute path used once output must be persisted (over the preview budget, or a size-limit stop). */
  artifactPath?: string;
  /** Byte cap for the artifact. Defaults to SHELL_OUTPUT_MAX_BYTES. Not maxToolOutputChars. */
  maxOutputBytes?: number;
}

/** Wrap one chunk so no artifact line exceeds wrapLimit UTF-16 code units. */
export function wrapShellOutputChunk(
  chunk: string,
  lineChars: number,
  wrapLimit: number = SHELL_WRAP_LINE_CHARS,
): { text: string; lineChars: number } {
  if (!chunk) return { text: "", lineChars };
  const out: string[] = [];
  const limit = Math.max(1, wrapLimit);
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i]!;
    const code = ch.charCodeAt(0);
    const next = chunk[i + 1];
    const nextCode = next?.charCodeAt(0);
    const pair =
      next !== undefined &&
      code >= 0xd800 &&
      code <= 0xdbff &&
      nextCode !== undefined &&
      nextCode >= 0xdc00 &&
      nextCode <= 0xdfff;
    const width = pair ? 2 : 1;
    if (ch === "\n") {
      out.push(ch);
      lineChars = 0;
      continue;
    }
    if (ch === "\r") {
      out.push(ch);
      lineChars = 0;
      continue;
    }
    if (lineChars + width > limit && lineChars > 0) {
      out.push("\n");
      lineChars = 0;
    }
    out.push(ch);
    if (pair) {
      out.push(next!);
      i += 1;
    }
    lineChars += width;
    if (lineChars >= limit) {
      out.push("\n");
      lineChars = 0;
    }
  }
  return { text: out.join(""), lineChars };
}

/** Head about 20%, tail about 80%, totalling about previewMax characters. */
export function buildShellPreview(
  head: string,
  tail: string,
  totalChars: number,
  previewMax: number = SHELL_PREVIEW_MAX_CHARS,
): string {
  if (totalChars <= previewMax) return head;
  const marker = "\n…\n";
  const headBudget = Math.floor(previewMax * 0.2);
  const tailBudget = Math.max(0, previewMax - headBudget - marker.length);
  return `${head.slice(0, headBudget)}${marker}${tail.slice(-tailBudget)}`;
}

function truncateToUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  return buf.subarray(0, maxBytes).toString("utf8").replace(/\uFFFD$/u, "");
}

function failedShell(content: string, endedBy: ShellEndedBy): ShellCommandResult {
  return { content, is_error: true, endedBy, totalChars: 0, wroteArtifact: false, exitCode: null };
}

export function runShellCommand(
  kind: ShellKind,
  command: string,
  cwd: string,
  timeoutMs: number,
  opts?: ShellCommandOptions,
): Promise<ShellCommandResult> {
  if (kind !== platformShellKind()) {
    return Promise.resolve(failedShell(`Shell kind ${kind} is not supported on this platform`, "spawn_error"));
  }
  const signal = opts?.signal;
  const maxOutputBytes = Math.max(0, opts?.maxOutputBytes ?? SHELL_OUTPUT_MAX_BYTES);
  const artifactPath = opts?.artifactPath;
  if (signal?.aborted) {
    return Promise.resolve(failedShell("Command cancelled", "cancel"));
  }

  return new Promise((resolve) => {
    const child = spawnShell(kind, command, cwd);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let settled = false;
    let sizeCapped = false;
    let endedBy: ShellEndedBy = "exit";
    let wroteArtifact = false;
    let writer: WriteStream | undefined;
    let lineChars = 0;
    let full = "";
    let head = "";
    let tail = "";
    let overflowed = false;
    let totalChars = 0;
    let totalBytes = 0;
    let paused = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const headBudget = Math.floor(SHELL_PREVIEW_MAX_CHARS * 0.2);
    const tailBudget = SHELL_PREVIEW_MAX_CHARS - headBudget;

    const pauseChild = () => {
      if (paused) return;
      paused = true;
      child.stdout.pause();
      child.stderr.pause();
    };
    const resumeChild = () => {
      if (!paused) return;
      paused = false;
      child.stdout.resume();
      child.stderr.resume();
    };

    const openWriter = (): boolean => {
      if (writer) return true;
      if (!artifactPath) return false;
      try {
        mkdirSync(dirname(artifactPath), { recursive: true });
        writer = createWriteStream(artifactPath, { encoding: "utf8" });
        writer.on("error", (err) => {
          finish(failedShell(String(err), "spawn_error"));
        });
        wroteArtifact = true;
        return true;
      } catch (err) {
        finish(failedShell(String(err), "spawn_error"));
        return false;
      }
    };

    const emitWrite = (text: string): boolean => {
      if (!writer) return true;
      const ok = writer.write(text);
      if (!ok) {
        pauseChild();
        writer.once("drain", resumeChild);
      }
      return ok;
    };

    const writeCapture = (text: string) => {
      if (!overflowed) {
        full += text;
        totalChars = full.length;
        totalBytes = Buffer.byteLength(full, "utf8");
        if (full.length <= SHELL_PREVIEW_MAX_CHARS) return;
        overflowed = true;
        head = full.slice(0, headBudget);
        tail = full.slice(-tailBudget);
        if (openWriter()) emitWrite(full);
        full = "";
        return;
      }
      totalChars += text.length;
      totalBytes += Buffer.byteLength(text, "utf8");
      tail = (tail + text).slice(-tailBudget);
      emitWrite(text);
    };

    const snapshotPreview = (): string => {
      if (!overflowed) return full;
      return buildShellPreview(head, tail, totalChars);
    };

    const persistIfNeeded = () => {
      if (wroteArtifact || (!overflowed && endedBy !== "size_limit")) return;
      if (!openWriter()) return;
      if (!overflowed && full) emitWrite(full);
    };

    const appendEnding = (note: string) => {
      if (!note) return;
      const suffix = note.startsWith("\n") ? note : `\n${note}`;
      accept(suffix, true);
    };

    const accept = (chunk: string, ignoreCap = false) => {
      if (settled) return;
      if (sizeCapped && !ignoreCap) return;
      const wrapped = wrapShellOutputChunk(chunk, lineChars);
      lineChars = wrapped.lineChars;
      if (!wrapped.text) return;
      const bytes = Buffer.byteLength(wrapped.text, "utf8");
      if (!ignoreCap && totalBytes + bytes > maxOutputBytes) {
        const room = maxOutputBytes - totalBytes;
        if (room > 0) {
          const prefix = truncateToUtf8Bytes(wrapped.text, room);
          if (prefix) writeCapture(prefix);
        }
        sizeCapped = true;
        endedBy = "size_limit";
        if (timer !== undefined) clearTimeout(timer);
        persistIfNeeded();
        forceKillChild(child);
        return;
      }
      writeCapture(wrapped.text);
    };

    const finish = (result: ShellCommandResult) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      const done = () => resolve(result);
      resumeChild();
      if (writer) {
        const stream = writer;
        writer = undefined;
        stream.end(done);
      } else {
        done();
      }
    };

    timer = setTimeout(() => {
      if (settled || sizeCapped) return;
      endedBy = "timeout";
      forceKillChild(child);
      const note = `Command timeout after ${timeoutMs}ms`;
      if (snapshotPreview()) appendEnding(note);
      finish({
        content: snapshotPreview() || note,
        is_error: true,
        endedBy,
        totalChars,
        wroteArtifact,
        exitCode: null,
      });
    }, timeoutMs);

    const onAbort = () => {
      if (settled) return;
      endedBy = "cancel";
      forceKillChild(child);
      const note = "Command cancelled";
      if (snapshotPreview()) appendEnding(note);
      finish({
        content: snapshotPreview() || note,
        is_error: true,
        endedBy,
        totalChars,
        wroteArtifact,
        exitCode: null,
      });
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (d) => {
      accept(String(d));
    });
    child.stderr.on("data", (d) => {
      accept(String(d));
    });
    child.on("error", (err) => {
      endedBy = "spawn_error";
      finish(failedShell(String(err), "spawn_error"));
    });
    child.on("close", (code) => {
      if (settled) return;
      if (sizeCapped) endedBy = "size_limit";
      if (endedBy === "size_limit") persistIfNeeded();
      const preview = snapshotPreview();
      if (endedBy === "size_limit") {
        finish({
          content: preview,
          is_error: true,
          endedBy,
          totalChars,
          wroteArtifact,
          exitCode: code ?? null,
        });
        return;
      }
      finish({
        content: preview || `(exit ${code ?? "?"})`,
        is_error: code !== 0,
        endedBy: "exit",
        totalChars,
        wroteArtifact,
        exitCode: code ?? null,
      });
    });
  });
}

function runBash(command: string, ctx: ToolContext): Promise<ToolResult> {
  return runShellCommand(platformShellKind(), command, ctx.workspacePath, ctx.bashTimeoutMs, {
    signal: ctx.signal,
    maxOutputBytes: ctx.shellMaxOutputBytes ?? SHELL_OUTPUT_MAX_BYTES,
  }).then(({ content, is_error }) => ({ content, is_error }));
}
