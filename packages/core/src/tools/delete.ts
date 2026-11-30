import { lstat, unlink } from "node:fs/promises";
import type { Tool, ToolResult } from "./types.js";
import { assertWriteScope, policyOf } from "./write.js";

export const DELETE_TOOL_NAME = "delete";

export const deleteTool: Tool = {
  definition: {
    name: DELETE_TOOL_NAME,
    description:
      "Delete a single file under a writable workspace or additional root. Does not delete directories. Refuses symlink targets.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File to delete, relative to an allowed root or absolute." },
      },
      required: ["path"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const pathArg = typeof args.path === "string" ? args.path.trim() : "";
    if (!pathArg) return { content: "Missing path", is_error: true };
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };
    const scoped = await assertWriteScope(ctx, pathArg);
    if (scoped) return { content: scoped, is_error: true };

    const resolved = await policyOf(ctx).resolveWritable(pathArg);
    if ("error" in resolved) return { content: resolved.error, is_error: true };

    try {
      const info = await lstat(resolved.abs);
      if (info.isSymbolicLink()) return { content: "Refusing to write a symlink target", is_error: true };
      if (info.isDirectory()) return { content: `Not a file (directories are not deleted): ${resolved.displayPath}`, is_error: true };
      if (!info.isFile()) return { content: `Not a file: ${resolved.displayPath}`, is_error: true };
      await unlink(resolved.abs);
      return { content: `Deleted ${resolved.displayPath}`, is_error: false };
    } catch (err) {
      return { content: String(err), is_error: true };
    }
  },
};
