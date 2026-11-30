import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { composerCollapsed } from "../dist/src/renderer/composerCollapse.js";
import {
  isTaskPanelCloseTarget,
  taskPanelAfterLoad,
  taskPanelCloseAppliesAt,
  taskPanelCloseSurvivesRepaint,
  taskPanelOnToggleOpen,
} from "../dist/src/renderer/taskPanelEvents.js";

const here = dirname(fileURLToPath(import.meta.url));
const mainSrc = readFileSync(join(here, "..", "src", "renderer", "main.ts"), "utf8");

function fnBody(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `missing ${name}`);
  const brace = src.indexOf("{", start);
  assert.ok(brace >= 0, `missing body for ${name}`);
  let depth = 0;
  for (let i = brace; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed ${name}`);
}

// A finished load may paint. It must not start another load (that loop rebuilt
// the × button under a click in progress, so the panel sometimes would not close).
assert.equal(taskPanelAfterLoad(true), "paint");
assert.equal(taskPanelAfterLoad(false), "none");
const refreshBody = fnBody(mainSrc, "refreshTasks");
assert.doesNotMatch(refreshBody, /void refreshTasks\s*\(/);
assert.equal([...refreshBody.matchAll(/refreshTasks\s*\(/g)].length, 1, refreshBody);
assert.match(refreshBody, /taskPanelAfterLoad\s*\(\s*taskPanelOpen\s*\)/);

// Opening paints cached rows, then reloads once from disk.
assert.deepEqual(taskPanelOnToggleOpen(), { paint: true, reload: true });
const toggleBody = fnBody(mainSrc, "toggleTaskPanel");
assert.match(toggleBody, /taskPanelOnToggleOpen\s*\(/);
assert.match(toggleBody, /void refreshTasks\s*\(/);

// Mouse close is on pointerdown so a mid-gesture repaint cannot drop it.
// Keyboard activation still uses click. Right-click does not close.
assert.equal(taskPanelCloseAppliesAt("pointerdown", { button: 0 }), true);
assert.equal(taskPanelCloseAppliesAt("pointerdown", { button: 2 }), false);
assert.equal(taskPanelCloseAppliesAt("click"), true);
assert.equal(taskPanelCloseAppliesAt("pointerup", { button: 0 }), false);
assert.match(mainSrc, /taskPanelEl\.addEventListener\(\s*"pointerdown"/);
assert.match(mainSrc, /taskPanelCloseAppliesAt\(\s*"pointerdown"/);
assert.match(mainSrc, /isTaskPanelCloseTarget/);

assert.equal(
  taskPanelCloseSurvivesRepaint({
    listenOn: "pointerdown",
    paintedBetweenPointerDownAndClick: true,
    thinking: true,
  }),
  true,
);
assert.equal(
  taskPanelCloseSurvivesRepaint({
    listenOn: "click",
    paintedBetweenPointerDownAndClick: true,
    thinking: true,
  }),
  false,
);
assert.equal(
  taskPanelCloseSurvivesRepaint({
    listenOn: "click",
    paintedBetweenPointerDownAndClick: false,
  }),
  true,
);

assert.equal(
  isTaskPanelCloseTarget({ closest: (sel) => (sel === ".task-panel-close" ? {} : null) }),
  true,
);
assert.equal(
  isTaskPanelCloseTarget({ closest: (sel) => (sel === ".task-panel-close" ? null : {}) }),
  false,
);
assert.equal(isTaskPanelCloseTarget(null), false);
assert.equal(isTaskPanelCloseTarget({}), false);

// After × closes the list, the composer stays open because the close path
// focuses the box. That holds during a thinking turn, which is not "held".
const afterClose = { started: true, focused: true, hasDraft: false, held: false, taskPanelOpen: false };
assert.equal(composerCollapsed(afterClose), false);
assert.equal(composerCollapsed({ ...afterClose, focused: false, taskPanelOpen: true }), false);
assert.equal(composerCollapsed({ ...afterClose, focused: false }), true);

// Closing on pointerdown must swallow the leftover click, with a timeout so
// the swallow cannot get stuck (clicking around would otherwise "unstick" it).
assert.match(mainSrc, /function suppressFollowingClick\s*\(/);
const suppressBody = fnBody(mainSrc, "suppressFollowingClick");
assert.match(suppressBody, /addEventListener\(\s*"click"/);
assert.match(suppressBody, /setTimeout/);

console.log("task panel close tests ok");
