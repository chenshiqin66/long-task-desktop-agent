/** A file a read_file call targeted. Skill files carry the skill name. */
export interface ReadTarget {
  path: string;
  skill?: string;
}

/** Parse read_file arguments. Missing or malformed arguments yield null. */
export function readTargetFromArguments(argumentsText: string | undefined): ReadTarget | null {
  if (!argumentsText) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(argumentsText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const row = parsed as { path?: unknown; skill?: unknown };
  const path = typeof row.path === "string" ? row.path.trim() : "";
  if (!path) return null;
  const skill = typeof row.skill === "string" ? row.skill.trim() : "";
  return skill ? { path, skill } : { path };
}

/** Stable ledger key: workspace paths and skill files never collide. */
export function readTargetKey(target: ReadTarget): string {
  const path = target.path.replace(/\\/g, "/").replace(/^\.\//, "");
  return target.skill ? `skill:${target.skill}:${path}` : `workspace:${path}`;
}
