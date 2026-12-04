/**
 * Log-page loads must use the session's own workspace, even when the
 * sidebar's last-activated workspace has the same path string — the
 * main-process global path can still be stale or different.
 *
 * Run: node --experimental-strip-types ./scripts/test-session-log-load.mjs
 * (also imports the TypeScript helper directly)
 */
import { sessionLogLoad } from "../src/renderer/sessionLogLoad.ts";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function eq(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg}: expected ${b}, got ${a}`);
}

const sessionId = "sess_16705e1aa4254f93aeb0f50141f6980e";
const workspaceA = "D:\\myAIrepo\\fromLongTaskAgent\\3jsTEST";
const workspaceB = "D:\\myAIrepo\\fromGrokBot\\multi-agents-for-video";

// Session lives in A while the sidebar is on B: must load from A.
eq(
  sessionLogLoad(sessionId, workspaceA, workspaceB),
  { via: "explicit", workspace: workspaceA, sessionId },
  "non-active workspace",
);

// Same path in the renderer is not enough to use the implicit global path.
eq(
  sessionLogLoad(sessionId, workspaceA, workspaceA),
  { via: "explicit", workspace: workspaceA, sessionId },
  "view workspace must stay explicit even when it matches the sidebar",
);

eq(sessionLogLoad(sessionId, "  " + workspaceA + "  ", workspaceB), { via: "explicit", workspace: workspaceA, sessionId }, "trim workspace");
eq(sessionLogLoad("", workspaceA, workspaceB), null, "empty session id");
eq(sessionLogLoad(sessionId, null, workspaceB), null, "unknown view workspace is not loaded via the implicit path");
eq(sessionLogLoad(sessionId, undefined, workspaceB), null, "missing view workspace is not loaded via the implicit path");

console.log("test-session-log-load: ok");
