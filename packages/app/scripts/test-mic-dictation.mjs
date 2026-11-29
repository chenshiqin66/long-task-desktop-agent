import assert from "node:assert/strict";
import {
  MIC_DICTATION_STATUS,
  applyMicAsrTranscript,
  beginMicDictation,
  createMicDictationState,
  shouldClearDictationStatus,
} from "../dist/src/renderer/micDictation.js";

function composeFromSession(results, previousComposer = "") {
  const state = createMicDictationState();
  let composer = previousComposer;
  beginMicDictation(state);
  for (const text of results) {
    composer = applyMicAsrTranscript(state, text);
  }
  return composer;
}

const phrase = "\u5e86\u5386\u56db\u5e74\u6625\uff0c\u6ed5\u5b50\u4eac\u8c24\u5df4\u9675\u90e1\u3002\u8d8a\u660e\u5e74\uff0c\u653f\u901a\u4eba\u548c\uff0c\u4e43\u91cd\u4fee\u5cb3\u9633\u697c";
const longer = phrase + "\u5904\u4e8e";

// Streaming interim/final in one recording: the session text is already
// cumulative, so the box must show the latest result, not prior + latest.
assert.equal(composeFromSession(["\u5e86\u5386\u56db\u5e74\u6625", phrase]), phrase);
assert.equal(composeFromSession([phrase, longer]), longer);
assert.notEqual(composeFromSession([phrase, phrase]), phrase + phrase);
assert.notEqual(composeFromSession([phrase, longer]), phrase + longer);

// A later final in the same recording must still replace, even if the
// service repeats the earlier utterance inside the cumulative text.
assert.equal(composeFromSession([phrase, phrase + phrase]), phrase + phrase);

// A new recording replaces the previous recording's text (and anything
// that was already in the box). It must not append.
const state = createMicDictationState();
let composer = "typed draft";
beginMicDictation(state);
composer = applyMicAsrTranscript(state, phrase);
assert.equal(composer, phrase);
beginMicDictation(state);
composer = applyMicAsrTranscript(state, longer);
assert.equal(composer, longer);
assert.notEqual(composer, phrase + longer);
assert.notEqual(composer, "typed draft " + longer);

// Turning dictation off must drop the listening hint immediately.
assert.equal(shouldClearDictationStatus(MIC_DICTATION_STATUS), true);
assert.equal(shouldClearDictationStatus(""), false);
assert.equal(shouldClearDictationStatus("\u8bed\u97f3\u8bc6\u522b WebSocket \u51fa\u9519"), false);
assert.equal(MIC_DICTATION_STATUS, "\u6b63\u5728\u542c\u5199\u2026");

console.log("mic dictation tests passed");
