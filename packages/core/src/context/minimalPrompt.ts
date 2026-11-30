/** Built-in tools that survive the minimal and no-tools recovery passes. */
export const MINIMAL_TOOL_NAMES = [
  "read_file",
  "keyword_search",
  "list_dir",
  "write_file",
  "str_replace",
] as const;

export interface MinimalPromptInput {
  manifestPath: string;
  removedTools?: readonly string[];
  noTools?: boolean;
}

/** Small system prompt for the recovery request. It never pretends the missing text is present. */
export function minimalSystemPrompt(opts: MinimalPromptInput): string {
  const lines = [
    "You are a coding agent continuing a long task.",
    "Context is in minimal mode: earlier history and large tool results were moved out of this request.",
    `The full material is under ${opts.manifestPath}. Read the manifest first when you need earlier work.`,
    "Use read_file with a small offset/limit or keyword_search; write conclusions to a note instead of keeping text in the conversation.",
    "Do not invent facts that are not in the files or the excerpt below. If the task cannot continue without missing content, say exactly what is missing.",
  ];
  if (opts.removedTools?.length) {
    lines.push(
      `These tools are unavailable in this request: ${opts.removedTools.join(", ")}. Work within what is available.`,
    );
  }
  if (opts.noTools) {
    lines.push(
      "No tools are available in this request. You can only explain what you need or that you cannot continue.",
    );
  }
  return lines.join("\n");
}

export function minimalUserContent(input: {
  taskExcerpt: string;
  lastAssistant: string;
  currentMessage: string;
  manifestPath: string;
  mediaPaths?: readonly string[];
}): string {
  const lines = ["任务摘录：", input.taskExcerpt || "（无）"];
  if (input.lastAssistant) lines.push("", `最近状态：${input.lastAssistant}`);
  if (input.currentMessage) lines.push("", `当前消息：${input.currentMessage}`);
  if (input.mediaPaths?.length) {
    lines.push("", `附件路径：${input.mediaPaths.join("、")}`);
  }
  lines.push("", `完整材料：${input.manifestPath}`);
  return lines.join("\n");
}
