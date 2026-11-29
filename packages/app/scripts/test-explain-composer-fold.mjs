import assert from "node:assert/strict";
import { explainComposerShouldCollapseAfterRun } from "../dist/src/renderer/explainComposerFold.js";

// The box stays folded while this session's explain is running.
assert.equal(explainComposerShouldCollapseAfterRun(false, true), false);
assert.equal(explainComposerShouldCollapseAfterRun(true, true), false);

// When the run ends, fold again so the composer does not cover the answer.
assert.equal(explainComposerShouldCollapseAfterRun(true, false), true);

// Idle paints and mid-run paints must not steal an open box the user just opened.
assert.equal(explainComposerShouldCollapseAfterRun(false, false), false);

console.log("explain composer fold tests ok");
