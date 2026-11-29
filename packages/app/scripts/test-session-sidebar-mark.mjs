import assert from "node:assert/strict";
import { sessionSidebarMark } from "../dist/src/renderer/sessionSidebarMark.js";

// Still waiting for ask_user or a permission decision: keep the blocked mark,
// even if the turn is otherwise running.
assert.equal(sessionSidebarMark({ waiting: true, executing: true }), "waiting");
assert.equal(sessionSidebarMark({ waiting: true, executing: false }), "waiting");

// After the user answers, a thinking or tool-running turn is the green spinner.
assert.equal(sessionSidebarMark({ waiting: false, executing: true }), "running");

// Idle: no mark.
assert.equal(sessionSidebarMark({ waiting: false, executing: false }), null);

console.log("session sidebar mark tests ok");
