/**
 * Mic dictation writes into the composer. The ASR session reports the
 * cumulative transcript of the recording now in progress (interim and
 * final text grow as speech continues). A new recording must replace
 * the box, not append onto the previous recording or onto text that
 * was already in the box.
 */
export interface MicDictationState {
  /** Transcript of the recording now in progress. Empty until the first result. */
  text: string;
}

export function createMicDictationState(): MicDictationState {
  return { text: "" };
}

/** Forget the previous recording so its final text cannot be prepended. */
export function beginMicDictation(state: MicDictationState): void {
  state.text = "";
}

/**
 * Replace the composer with this recording's current transcript.
 * `text` is the full result so far, not a delta, so callers must assign
 * the return value rather than concatenating it onto the existing box.
 */
export function applyMicAsrTranscript(state: MicDictationState, text: string): string {
  state.text = text;
  return state.text;
}

export const MIC_DICTATION_STATUS = "\u6b63\u5728\u542c\u5199\u2026";

/** Clear the listening hint when dictation stops; leave errors and other status alone. */
export function shouldClearDictationStatus(current: string): boolean {
  return current === MIC_DICTATION_STATUS;
}
