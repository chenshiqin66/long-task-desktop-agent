import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mainSrc = readFileSync(join(here, "..", "src", "renderer", "main.ts"), "utf8");
const panelSrc = readFileSync(join(here, "..", "src", "renderer", "taskPanelView.ts"), "utf8");

// The list must refresh as soon as the runtime claims a task, not only after
// the work tool finishes — a long deploy command would otherwise keep showing
// 「还没有人领取」 while the parent is already running that step.
assert.match(mainSrc, /e\.type === "tasks_changed"/);
assert.match(
  mainSrc,
  /tool_result[\s\S]{0,80}task_notification[\s\S]{0,80}tasks_changed[\s\S]{0,80}done/,
);

assert.match(panelSrc, /if \(!owner\) return "还没有人领取"/);
assert.match(panelSrc, /if \(owner === "main"\) return "主会话"/);

console.log("task panel status tests ok");
