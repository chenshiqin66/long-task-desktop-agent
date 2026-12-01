import { readdir, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { isPathInside } from "../pathSandbox.js";
import type { Tool, ToolResult } from "./types.js";
import { listingReceipt, persistToolArtifact, shouldReceiptListing } from "./toolReceipt.js";
import { policyOf } from "./write.js";

export const LIST_TOOL_NAME = "list";
export { LISTING_RECEIPT_MAX_CHARS, LISTING_RECEIPT_MAX_ENTRIES } from "./toolReceipt.js";
const DEFAULT_MAX_RESULTS = 500;

export const listTool: Tool = {
  definition: {
    name: LIST_TOOL_NAME,
    description:
      "List one directory under a workspace or additional root. Not recursive. Directories are marked with a trailing slash. Returns the names directly when there are at most 50 entries and 2000 characters; otherwise returns a receipt with the count and the workspace-relative path of the saved listing, which you can read with offset and limit. Use glob to search deeper.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Directory to list. Defaults to the workspace root." },
        max_results: { type: "number", description: "Maximum entries to return. Default 500." },
      },
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const pathArg = typeof args.path === "string" && args.path.trim() ? args.path.trim() : ".";
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };
    const maxResults =
      typeof args.max_results === "number" && Number.isFinite(args.max_results)
        ? Math.max(0, Math.floor(args.max_results))
        : DEFAULT_MAX_RESULTS;

    const resolved = await policyOf(ctx).resolveExisting(pathArg);
    if ("error" in resolved) return { content: resolved.error, is_error: true };

    try {
      const info = await stat(resolved.real);
      if (!info.isDirectory()) return { content: `Not a directory: ${resolved.displayPath}`, is_error: true };
      const entries = await readdir(resolved.real, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      const names: string[] = [];
      for (const entry of entries) {
        const abs = resolve(resolved.real, entry.name);
        let isDir = entry.isDirectory();
        try {
          const real = await realpath(abs);
          if (!isPathInside(resolved.root.path, real)) continue;
          isDir = (await stat(real)).isDirectory();
        } catch {
          continue;
        }
        names.push(isDir ? `${entry.name}/` : entry.name);
      }
      if (shouldReceiptListing(names)) {
        const dump = await persistToolArtifact(ctx, "list", names.join("\n"));
        return { content: listingReceipt(names.length, dump), is_error: false };
      }
      const shown = names.slice(0, maxResults);
      const truncated = names.length > shown.length;
      let content = shown.join("\n");
      if (truncated) {
        content = `${content}${content ? "\n" : ""}... truncated; ${shown.length} of ${names.length} entries`;
      }
      return { content, is_error: false };
    } catch (err) {
      return { content: String(err), is_error: true };
    }
  },
};
