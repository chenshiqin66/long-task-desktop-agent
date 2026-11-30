/**
 * Open, close, and refresh policy for the session task list.
 * The list is fully rebuilt on every paint, so close must not wait for click.
 */

/** After a load finishes, paint if the panel is open. Never start another load here. */
export function taskPanelAfterLoad(open: boolean): "paint" | "none" {
  return open ? "paint" : "none";
}

/** Opening shows cached rows, then reloads from disk for updates that arrived while closed. */
export function taskPanelOnToggleOpen(): { paint: true; reload: true } {
  return { paint: true, reload: true };
}

/**
 * The close button is recreated whenever the panel is painted. A click that
 * started on a node which is then replaced never fires. pointerdown closes
 * before a running turn's task refresh can swallow it. Keyboard still uses click.
 */
export function taskPanelCloseAppliesAt(
  phase: "pointerdown" | "pointerup" | "click",
  opts: { button?: number } = {},
): boolean {
  if (phase === "pointerdown") return (opts.button ?? 0) === 0;
  if (phase === "click") return true;
  return false;
}

/**
 * Whether a close gesture still wins if the panel is rebuilt after pointerdown.
 * A thinking turn reloads tasks often, so this must stay true in that state too.
 */
export function taskPanelCloseSurvivesRepaint(opts: {
  listenOn: "pointerdown" | "click";
  paintedBetweenPointerDownAndClick: boolean;
  thinking?: boolean;
}): boolean {
  void opts.thinking;
  if (opts.listenOn === "pointerdown") return true;
  return !opts.paintedBetweenPointerDownAndClick;
}

export function isTaskPanelCloseTarget(target: EventTarget | null): boolean {
  return (
    typeof target === "object" &&
    target !== null &&
    "closest" in target &&
    typeof (target as { closest?: unknown }).closest === "function" &&
    (target as { closest: (sel: string) => unknown }).closest(".task-panel-close") != null
  );
}
