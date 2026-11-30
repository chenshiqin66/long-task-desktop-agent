import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  composerCollapsed,
  composerFocusInside,
  composerPointerDownState,
} from "../dist/src/renderer/composerCollapse.js";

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

// A visible permission card keeps the box open, even without focus, and even
// when the press is outside the composer (the card is a sibling).
assert.equal(folded({ permissionCardOpen: true }), false);
assert.equal(folded({ permissionCardOpen: true, taskPanelOpen: false, focused: false }), false);
assert.equal(folded({ permissionCardOpen: false, focused: false, hasDraft: false, held: false }), true);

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

const idle = { focused: false, permissionGesture: false };

// A press on the permission card (outside #composer) keeps the box open.
const onCard = composerPointerDownState(idle, { pointerInside: false, permissionCardOpen: true });
assert.equal(onCard.focused, true);
assert.equal(onCard.permissionGesture, true);
assert.equal(onCard.pointerInside, true);
assert.equal(onCard.refresh, true);
assert.equal(
  folded({ focused: onCard.focused, permissionCardOpen: true }),
  false,
);

// A press anywhere else while the card is visible also keeps the box open.
const elsewhere = composerPointerDownState(idle, { pointerInside: false, permissionCardOpen: true });
assert.equal(elsewhere.focused, true);
assert.equal(elsewhere.permissionGesture, true);
assert.equal(folded({ focused: elsewhere.focused, permissionCardOpen: true }), false);

// Allow/deny dismisses the card on the same click; that refresh must not fold.
assert.equal(
  folded({ focused: onCard.focused, permissionCardOpen: false, hasDraft: false, held: false }),
  false,
);

// A later press outside the composer, after the card is gone, can fold again.
const after = composerPointerDownState(
  { focused: onCard.focused, permissionGesture: onCard.permissionGesture },
  { pointerInside: false, permissionCardOpen: false },
);
assert.equal(after.focused, false);
assert.equal(after.permissionGesture, false);
assert.equal(after.refresh, true);
assert.equal(folded({ focused: after.focused, permissionCardOpen: false }), true);

// A later press back on the composer stays open and clears the gesture.
const backInside = composerPointerDownState(
  { focused: onCard.focused, permissionGesture: onCard.permissionGesture },
  { pointerInside: true, permissionCardOpen: false },
);
assert.equal(backInside.focused, true);
assert.equal(backInside.permissionGesture, false);
assert.equal(folded({ focused: backInside.focused, permissionCardOpen: false }), false);

// Without a permission gesture, an outside press does not refresh here; blur does.
const outside = composerPointerDownState(idle, { pointerInside: false, permissionCardOpen: false });
assert.equal(outside.refresh, false);
assert.equal(outside.focused, false);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mainSrc = readFileSync(join(root, "src/renderer/main.ts"), "utf8");
assert.match(mainSrc, /permissionCardOpen:\s*\(\)\s*=>/);
assert.match(mainSrc, /prompt\?\.kind === "permission"/);
assert.match(mainSrc, /permissionDock\.hidden/);

console.log("composer collapse tests passed");
