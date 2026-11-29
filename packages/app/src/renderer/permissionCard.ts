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
    hint: "「只允许一次」只放行当前这一条写操作或命令，这一轮里后面再出现需要确认的，仍会再问。「允许这一轮」之后，这一轮剩下的写操作和命令不再逐条询问。停止会打断这一轮，但不会中止已经在后台运行的子代理。认得出的删盘根、格式化磁盘命令始终不执行。",
    allowOnceLabel: "只允许一次",
    allowLabel: "允许这一轮",
    denyLabel: "拒绝",
    stopLabel: "停止",
  };
}
