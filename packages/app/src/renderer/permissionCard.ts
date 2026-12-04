export type PermissionCardKind = "turn" | "mcp";

export function permissionCardCopy(kind: PermissionCardKind): {
  title: string;
  hint: string;
  allowOnceLabel: string | null;
  allowLabel: string;
  denyLabel: string;
  stopLabel: string;
} {
  if (kind === "mcp") {
    return {
      title: "需要确认这次 MCP 调用",
      hint: "只允许这一次调用。这一轮里的写操作、命令，以及其他 MCP 调用，仍会再问。停止会打断这一轮，但不会中止已经在后台运行的子代理。",
      allowOnceLabel: null,
      allowLabel: "允许这一次",
      denyLabel: "拒绝",
      stopLabel: "停止",
    };
  }
  return {
    title: "需要确认才能执行",
    hint: "停止会打断这一轮，但不会中止已经在后台运行的子代理。",
    allowOnceLabel: "只允许一次",
    allowLabel: "允许这一轮",
    denyLabel: "拒绝",
    stopLabel: "停止",
  };
}
