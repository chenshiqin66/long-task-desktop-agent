import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isPathInside } from "../pathSandbox.js";
import { resolveSkillScope } from "../skills/installedSkills.js";
import type { Tool, ToolResult } from "./types.js";

export const SKILL_TOOL_NAME = "skill";

function hasParentSegment(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).some((part) => part === "..");
}

export const skillTool: Tool = {
  definition: {
    name: SKILL_TOOL_NAME,
    description:
      "Load an installed skill resource. Omit path to read SKILL.md. Set path to a support file inside that skill. Read-only; paths must stay inside the skill directory and cannot be absolute or contain ..",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Installed skill name." },
        path: { type: "string", description: "Optional path relative to the skill directory. Omit to load SKILL.md." },
      },
      required: ["name"],
    },
  },
  async execute(args, ctx): Promise<ToolResult> {
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (!name) return { content: "Missing name", is_error: true };
    if (ctx.signal?.aborted) return { content: "Cancelled", is_error: true };

    const relative = typeof args.path === "string" ? args.path.trim() : "";
    if (relative) {
      if (isAbsolute(relative)) return { content: `技能路径必须是相对路径：${relative}`, is_error: true };
      if (hasParentSegment(relative)) return { content: `路径超出技能目录：${relative}`, is_error: true };
    }

    if (!relative && ctx.attachedSkillNames?.has(name)) {
      return { content: "已在上下文中", is_error: false };
    }

    const scoped = await resolveSkillScope(name, relative || undefined, ctx.skillsRoot);
    if ("error" in scoped) return { content: scoped.error, is_error: true };

    const target = relative ? scoped.target : join(scoped.target, "SKILL.md");
    try {
      const real = await realpath(target);
      if (!isPathInside(scoped.root, real) && real !== scoped.root) {
        return { content: `路径超出技能目录：${relative || "SKILL.md"}`, is_error: true };
      }
      const info = await stat(real);
      if (!info.isFile()) return { content: `Not a file: ${relative || "SKILL.md"}`, is_error: true };
      const buf = await readFile(real);
      if (buf.includes(0)) {
        return { content: `Binary file, ${buf.length} bytes`, is_error: true };
      }
      return { content: buf.toString("utf8"), is_error: false };
    } catch (err) {
      return { content: String(err), is_error: true };
    }
  },
};
