/**
 * An agent input box folds to its one-row form (the same look as the idle explain box) until it is
 * used. It stays open while the session has not started, while it has focus, while it holds a draft,
 * while the session task list is open, while a permission card is visible, and while the app is
 * waiting on it (an answer is due, or the box is locked or disabled).
 * A running turn is not held: leaving the box folds it, clicking it opens it again. A visible
 * permission card takes priority over that leave-to-fold rule: a press on the card or anywhere
 * else must not fold the box. The same gesture must not fold it after the card is dismissed.
 */
export interface CollapseFacts {
  /** The session has messages. A new or empty session keeps its box open. */
  started: boolean;
  focused: boolean;
  hasDraft: boolean;
  held: boolean;
  /** The session task list is open above the box. Same effect as a draft. */
  taskPanelOpen?: boolean;
  /** A permission confirm card is visible above the box. Same effect as a draft. */
  permissionCardOpen?: boolean;
}

export function composerCollapsed(facts: CollapseFacts): boolean {
  return (
    facts.started &&
    !facts.focused &&
    !facts.hasDraft &&
    !facts.held &&
    !facts.taskPanelOpen &&
    !facts.permissionCardOpen
  );
}

/**
 * A click or focus move keeps the box open if it is still inside the composer
 * container (tabs, input, toolbar, model picker, send button). A click on
 * padding or other chrome that does not take focus leaves relatedTarget empty;
 * pointerInside records that the press landed in the composer, so that blur
 * must not be treated as "clicked outside".
 */
export function composerFocusInside(opts: {
  relatedInside: boolean;
  relatedAbsent: boolean;
  pointerInside: boolean;
}): boolean {
  return opts.relatedInside || (opts.relatedAbsent && opts.pointerInside);
}

export function isComposerEventTarget(composer: Node, target: EventTarget | null): boolean {
  return target instanceof Node && composer.contains(target);
}

/**
 * The permission card is a sibling of `#composer`, not a child, so a press on
 * it looks like "outside". While the card is visible, any press keeps the box
 * open and marks a gesture so dismissing the card on this same click cannot
 * fold it. A later press outside the composer can fold again.
 */
export function composerPointerDownState(
  prev: { focused: boolean; permissionGesture: boolean },
  opts: { pointerInside: boolean; permissionCardOpen: boolean },
): {
  focused: boolean;
  permissionGesture: boolean;
  pointerInside: boolean;
  refresh: boolean;
} {
  if (opts.permissionCardOpen) {
    return { focused: true, permissionGesture: true, pointerInside: true, refresh: true };
  }
  if (prev.permissionGesture && !opts.pointerInside) {
    return { focused: false, permissionGesture: false, pointerInside: false, refresh: true };
  }
  if (opts.pointerInside) {
    return { focused: true, permissionGesture: false, pointerInside: true, refresh: true };
  }
  return { focused: prev.focused, permissionGesture: false, pointerInside: false, refresh: false };
}

export interface ComposerCollapse {
  /** Call after anything that changes the draft or the box state. Session changes are noticed on their own. */
  refresh(): void;
  /** Drop leftover focus and fold, if the other facts allow it. */
  collapse(): void;
}

const CLASS = "is-collapsed";

export function attachComposerCollapse(opts: {
  composer: HTMLElement;
  input: HTMLTextAreaElement;
  /** Where the messages are. An `.empty-state` inside it means the session has not started. */
  conversation: HTMLElement;
  hasDraft(): boolean;
  held(): boolean;
  /** Main composer only: an open task list keeps the box expanded, like a draft. */
  taskPanelOpen?(): boolean;
  /** Main composer only: a visible permission card keeps the box expanded, like a draft. */
  permissionCardOpen?(): boolean;
  onRefresh?(collapsed: boolean): void;
}): ComposerCollapse {
  let focused = false;
  let pointerInside = false;
  let permissionGesture = false;

  function permissionCardOpen(): boolean {
    return opts.permissionCardOpen?.() ?? false;
  }

  function refresh(): void {
    const collapsed = composerCollapsed({
      started: !opts.conversation.querySelector(".empty-state"),
      focused,
      hasDraft: opts.hasDraft(),
      held: opts.held(),
      taskPanelOpen: opts.taskPanelOpen?.() ?? false,
      permissionCardOpen: permissionCardOpen(),
    });
    opts.composer.classList.toggle(CLASS, collapsed);
    opts.onRefresh?.(collapsed);
  }

  function isInside(target: EventTarget | null): boolean {
    return isComposerEventTarget(opts.composer, target);
  }

  opts.composer.addEventListener("focusin", () => {
    focused = true;
    refresh();
  });
  opts.composer.addEventListener("focusout", (ev) => {
    // A visible permission card keeps the box open even when focus moves to
    // the card (a sibling) or anywhere else. Mark the gesture so dismissing
    // the card cannot fold the box on the same interaction.
    if (permissionCardOpen()) {
      focused = true;
      permissionGesture = true;
      refresh();
      return;
    }
    // Moving between the box's own controls keeps it open. A press on the
    // toolbar chrome has no relatedTarget; pointerInside still counts as inside.
    focused = composerFocusInside({
      relatedInside: isInside(ev.relatedTarget),
      relatedAbsent: ev.relatedTarget == null,
      pointerInside,
    });
    refresh();
  });
  // Capture first so an inside press is recorded before the input blurs.
  document.addEventListener(
    "pointerdown",
    (ev) => {
      const next = composerPointerDownState(
        { focused, permissionGesture },
        {
          pointerInside: isInside(ev.target),
          permissionCardOpen: permissionCardOpen(),
        },
      );
      focused = next.focused;
      permissionGesture = next.permissionGesture;
      pointerInside = next.pointerInside;
      if (next.refresh) refresh();
    },
    true,
  );
  // A folded box is one row; a click anywhere on it, not only on the text, opens it.
  opts.composer.addEventListener("pointerdown", (ev) => {
    if (!opts.composer.classList.contains(CLASS)) return;
    const target = ev.target;
    if (target instanceof Element && target.closest("button, select, input")) return;
    if (target !== opts.input) opts.input.focus();
  });
  opts.input.addEventListener("input", refresh);
  new MutationObserver(refresh).observe(opts.conversation, { childList: true, subtree: true });
  function collapse(): void {
    focused = false;
    refresh();
  }

  refresh();
  return { refresh, collapse };
}
