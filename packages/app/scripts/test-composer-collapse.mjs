import assert from "node:assert/strict";
import { composerCollapsed, composerFocusInside } from "../dist/src/renderer/composerCollapse.js";

const base = { started: true, focused: false, hasDraft: false, held: false };
const folded = (over) => composerCollapsed({ ...base, ...over });

// A started session with nothing going on folds to one row.
assert.equal(folded({}), true);

// A session that has not started keeps its box open, with or without focus.
assert.equal(folded({ started: false }), false);
assert.equal(folded({ started: false, focused: true }), false);

// Focus, a draft (text or an image), or the app waiting on the box keeps it open.
assert.equal(folded({ focused: true }), false);
assert.equal(folded({ hasDraft: true }), false);
assert.equal(folded({ held: true }), false);

// A running turn is not held. Leaving still folds; clicking back (focus) opens it.
assert.equal(folded({ focused: false, hasDraft: false, held: false }), true);
assert.equal(folded({ focused: true, hasDraft: false, held: false }), false);

// Leaving the box with nothing typed folds it again.
assert.equal(folded({ focused: false, hasDraft: false, held: false }), true);

// An open task panel keeps the box open, like a draft, even without focus.
assert.equal(folded({ taskPanelOpen: true }), false);
assert.equal(folded({ taskPanelOpen: false, focused: false, hasDraft: false, held: false }), true);

// Clicks on the composer toolbar, tabs, or other chrome that do not take focus
// must not be treated as "clicked outside".
assert.equal(
  composerFocusInside({ relatedInside: false, relatedAbsent: true, pointerInside: true }),
  true,
);
// Focus moved to a control still inside the composer (model picker, send, tab).
assert.equal(
  composerFocusInside({ relatedInside: true, relatedAbsent: false, pointerInside: true }),
  true,
);
assert.equal(
  composerFocusInside({ relatedInside: true, relatedAbsent: false, pointerInside: false }),
  true,
);
// A press outside the composer still folds it, even when relatedTarget is empty.
assert.equal(
  composerFocusInside({ relatedInside: false, relatedAbsent: true, pointerInside: false }),
  false,
);
// Tabbing to a target outside the composer folds it.
assert.equal(
  composerFocusInside({ relatedInside: false, relatedAbsent: false, pointerInside: false }),
  false,
);
// A previous inside press must not keep the box open after focus moves outside.
assert.equal(
  composerFocusInside({ relatedInside: false, relatedAbsent: false, pointerInside: true }),
  false,
);

console.log("composer collapse tests passed");
