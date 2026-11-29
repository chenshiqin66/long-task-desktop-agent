/** After an explain run ends, fold the composer so it does not cover the answer. */
export function explainComposerShouldCollapseAfterRun(wasThinking: boolean, thinking: boolean): boolean {
  return wasThinking && !thinking;
}
