import { readFile } from "node:fs/promises";
import type { Tool, ToolResult } from "./types.js";
import {
  WRITE_MAX_CHARS,
  atomicWriteFile,
  countLines,
  assertWriteScope,
  policyOf,
} from "./write.js";

export const EDIT_TOOL_NAME = "edit";

export const editTool: Tool = {
  definition: {
    name: EDIT_TOOL_NAME,
    description:
      "Replace an exact substring that occurs once in a writable file. Read, then write atomically. Refuses symlink targets.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File to edit, relative to an allowed root or absolute." },
        old_string: { type: "string", description: "Exact text to find. It must occur exactly once." },
        new_string: { type: "string", description: "Replacement text." },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const pathArg = typeof args.path === "string" ? args.path.trim() : "";
    if (!pathArg) return { content: "Missing path", is_error: true };
    if (typeof args.old_string !== "string" || args.old_string.length === 0) {
      return { content: "Missing old_string", is_error: true };
    }
    if (args.new_string == null) return { content: "Missing new_string", is_error: true };
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };
    const scoped = await assertWriteScope(ctx, pathArg);
    if (scoped) return { content: scoped, is_error: true };
    const oldString = args.old_string;
    const newString = String(args.new_string);

    const resolved = await policyOf(ctx).resolveWritable(pathArg);
    if ("error" in resolved) return { content: resolved.error, is_error: true };

    try {
      const before = await readFile(resolved.real, "utf8");
      const count = before.split(oldString).length - 1;
      if (count === 0) return { content: `old_string not found in ${resolved.displayPath}`, is_error: true };
      if (count !== 1) {
        return {
          content: `old_string found ${count} times in ${resolved.displayPath}; it must occur exactly once`,
          is_error: true,
        };
      }
      const index = before.indexOf(oldString);
      const line = before.slice(0, index).split("\n").length;
      const after = before.slice(0, index) + newString + before.slice(index + oldString.length);
      if (after.length > WRITE_MAX_CHARS) {
        return {
          content: `Resulting file too large (${after.length} chars; max ${WRITE_MAX_CHARS}). This is an I/O limit, not a context budget.`,
          is_error: true,
        };
      }
      await atomicWriteFile(resolved.abs, after);
      const lines = countLines(after);
      return {
        content: `Updated ${resolved.displayPath}: replaced once starting at line ${line}; file now has ${lines} line${lines === 1 ? "" : "s"}`,
        is_error: false,
      };
    } catch (err) {
      return { content: String(err), is_error: true };
    }
  },
};
