/**
 * Where to read a session's log files (meta / messages / trace / context).
 * Always the session's own workspace when it is known — never the sidebar's
 * last-activated workspace, which can lag or differ in the main process.
 */
export type SessionLogLoad = { via: "explicit"; workspace: string; sessionId: string };

export function sessionLogLoad(
  sessionId: string,
  viewWorkspace: string | null | undefined,
): SessionLogLoad | null {
  if (!sessionId) return null;
  const workspace = typeof viewWorkspace === "string" ? viewWorkspace.trim() : "";
  if (!workspace) return null;
  return { via: "explicit", workspace, sessionId };
}
