/** Mark in front of a sidebar session title while that session still occupies a slot. */
export type SessionSidebarMark = "waiting" | "running";

/**
 * An unanswered ask_user or permission card shows the waiting mark.
 * After the user answers, waiting is false, so a still-running turn shows the green spinner.
 */
export function sessionSidebarMark(facts: { waiting: boolean; executing: boolean }): SessionSidebarMark | null {
  if (facts.waiting) return "waiting";
  if (facts.executing) return "running";
  return null;
}
