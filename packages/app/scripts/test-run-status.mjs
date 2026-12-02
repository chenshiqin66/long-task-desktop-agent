import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MSG_RUN_REASONING_CLASS,
  MSG_RUN_STATUS_CLASS,
  MSG_RUN_STATUS_DOTS_CLASS,
  MSG_RUN_STATUS_TEXT_CLASS,
  MSG_REASONING_SETTLED_CLASS,
  MSG_SHOWING_REASONING_CLASS,
  RUN_STATUS_GENERATING_IMAGE,
  RUN_STATUS_GENERATING_SPEECH,
  RUN_STATUS_GENERATING_VIDEO,
  RUN_STATUS_THINKING,
  RUN_STATUS_TOOL,
  assistantRunPhase,
  assistantRunStatusLabel,
  assistantRunStatusStem,
  isAssistantWaitPhase,
  shouldShowRunReasoning,
} from "../dist/src/renderer/runStatus.js";

assert.equal(MSG_RUN_STATUS_CLASS, "is-run-status");
assert.equal(MSG_RUN_STATUS_TEXT_CLASS, "msg-run-status");
assert.equal(MSG_RUN_STATUS_DOTS_CLASS, "msg-run-dots");
assert.equal(MSG_RUN_REASONING_CLASS, "msg-run-reasoning");
assert.equal(MSG_SHOWING_REASONING_CLASS, "is-showing-reasoning");
assert.equal(MSG_REASONING_SETTLED_CLASS, "is-reasoning-settled");
assert.equal(RUN_STATUS_THINKING, "正在思考…");
assert.equal(RUN_STATUS_TOOL, "正在使用工具");
assert.equal(assistantRunStatusLabel("thinking"), "正在思考…");
assert.equal(assistantRunStatusLabel("tool"), "正在使用工具");
assert.equal(assistantRunStatusLabel("generating_image"), "正在生成图片");
assert.equal(assistantRunStatusLabel("generating_video"), "正在生成视频");
assert.equal(assistantRunStatusLabel("generating_speech"), "正在合成语音");
assert.equal(assistantRunStatusLabel("streaming"), null);
assert.equal(assistantRunStatusLabel("idle"), null);
assert.equal(RUN_STATUS_GENERATING_IMAGE, "正在生成图片");
assert.equal(RUN_STATUS_GENERATING_VIDEO, "正在生成视频");
assert.equal(RUN_STATUS_GENERATING_SPEECH, "正在合成语音");
assert.equal(isAssistantWaitPhase("thinking"), true);
assert.equal(isAssistantWaitPhase("tool"), true);
assert.equal(isAssistantWaitPhase("generating_image"), true);
assert.equal(isAssistantWaitPhase("generating_video"), true);
assert.equal(isAssistantWaitPhase("generating_speech"), true);
assert.equal(isAssistantWaitPhase("streaming"), false);
assert.equal(isAssistantWaitPhase("idle"), false);

// Reasoning stays visible only until this request has reply text or a tool call.
assert.equal(shouldShowRunReasoning({ hasReasoningText: true, hasVisibleReply: false }), true);
assert.equal(shouldShowRunReasoning({ hasReasoningText: true, hasVisibleReply: true }), false);
assert.equal(shouldShowRunReasoning({ hasReasoningText: false, hasVisibleReply: false }), false);
assert.equal(shouldShowRunReasoning({ hasReasoningText: false, hasVisibleReply: true }), false);

// The thinking label keeps the ellipsis in aria text; the painted stem does not,
// so the bouncing dots do not grow a second set of dots.
assert.equal(assistantRunStatusStem("thinking"), "正在思考");
assert.equal(assistantRunStatusStem("tool"), "正在使用工具");
assert.equal(assistantRunStatusStem("generating_image"), "正在生成图片");
assert.equal(assistantRunStatusStem("generating_video"), "正在生成视频");
assert.equal(assistantRunStatusStem("generating_speech"), "正在合成语音");

assert.equal(assistantRunPhase({ running: true }), "thinking");
assert.equal(assistantRunPhase({ running: true, hasTools: false, hasStreamText: false }), "thinking");
assert.equal(assistantRunPhase({ running: true, hasTools: true }), "tool");
assert.equal(assistantRunPhase({ running: true, hasTools: true, hasStreamText: false }), "tool");
assert.equal(assistantRunPhase({ running: true, hasTools: true, hasStreamText: true }), "streaming");
assert.equal(assistantRunPhase({ running: true, hasStreamText: true }), "streaming");
assert.equal(assistantRunPhase({ running: false, hasStreamText: true }), "streaming");
assert.equal(assistantRunPhase({ running: false }), "idle");
assert.equal(assistantRunPhase({ running: true, stopping: true }), "idle");
assert.equal(assistantRunPhase({ running: true, stopping: true, hasStreamText: true }), "streaming");
assert.equal(assistantRunPhase({ running: true, asking: true }), "idle");
assert.equal(assistantRunPhase({ running: true, placeholder: true }), "idle");
assert.equal(assistantRunPhase({ running: true, hasTools: true, placeholder: true }), "idle");
assert.equal(assistantRunPhase({ running: true, hasTools: true, stopping: true }), "idle");
assert.equal(assistantRunPhase({ running: true, generating: "image" }), "generating_image");
assert.equal(assistantRunPhase({ running: true, generating: "video" }), "generating_video");
assert.equal(assistantRunPhase({ running: true, generating: "speech" }), "generating_speech");
// Dots stay on the placeholder after the turn ends, until media arrives.
assert.equal(assistantRunPhase({ running: false, generating: "image" }), "generating_image");
assert.equal(assistantRunPhase({ running: true, stopping: true, generating: "image" }), "generating_image");
assert.equal(assistantRunPhase({ running: true, placeholder: true, generating: "image" }), "generating_image");
// Streamed text still wins, so a reply is never covered by the waiting row.
assert.equal(assistantRunPhase({ running: true, hasStreamText: true, generating: "image" }), "streaming");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const statusSrc = readFileSync(join(root, "src/renderer/runStatus.ts"), "utf8");
const uiSrc = readFileSync(join(root, "src/renderer/ui.ts"), "utf8");
const mainSrc = readFileSync(join(root, "src/renderer/main.ts"), "utf8");
const css = readFileSync(join(root, "src/renderer/styles.css"), "utf8");

assert.doesNotMatch(statusSrc, /正在输入/);
assert.doesNotMatch(uiSrc, /正在输入/);
assert.doesNotMatch(mainSrc, /正在输入/);
assert.doesNotMatch(css, /正在输入/);

// Waiting row is never treated as a hidden blank gap, so the robot stays visible.
assert.match(uiSrc, /function isBlankGap[\s\S]*classList\.contains\(MSG_RUN_STATUS_CLASS\)\) return false/);

// Status is painted on send, follows tool and text events, and is cleared on end.
// "重新问" only fills the composer, so it no longer paints a thinking row.
assert.match(mainSrc, /paintMessageRunStatus\(run\.streamingEl, "thinking"\)/);
assert.doesNotMatch(mainSrc, /paintMessageRunStatus\(next\.streamingEl, "thinking"\)/);
assert.match(mainSrc, /function syncAssistantRunStatus/);
assert.match(mainSrc, /showRunStatus[\s\S]*syncAssistantRunStatus\(run\)/);
assert.match(mainSrc, /if \(run\.streamBuffer\.trim\(\)\) \{[\s\S]*currentRequestHasVisible = true;[\s\S]*syncAssistantRunStatus\(run, host\)/);
assert.match(mainSrc, /if \(!parentId\) run\.currentRequestHasVisible = true/);
assert.match(mainSrc, /e\.type === "reasoning"/);
assert.match(mainSrc, /function beginLlmReasoning/);
assert.match(mainSrc, /settleMessageRunReasoning/);
assert.match(mainSrc, /shouldShowRunReasoning/);
assert.match(statusSrc, /export function shouldShowRunReasoning/);
assert.match(statusSrc, /export function paintMessageRunReasoning/);
assert.match(statusSrc, /export function hideMessageRunReasoning/);
assert.match(css, /\.msg-run-reasoning\s*\{/);
assert.match(css, /is-reasoning-settled/);
assert.match(mainSrc, /syncAssistantRunStatus\(run, host, true\)/);
assert.match(mainSrc, /clearMessageRunStatus/);

// Image / video / speech waiting bubbles reuse the same three bouncing dots.
assert.match(mainSrc, /paintMessageRunStatus\(run\.streamingEl, "generating_image"\)/);
assert.match(mainSrc, /paintMessageRunStatus\(run\.streamingEl, "generating_video"\)/);
assert.match(mainSrc, /paintMessageRunStatus\(run\.streamingEl, "generating_speech"\)/);
assert.match(mainSrc, /function generatingKindOf/);
assert.match(mainSrc, /generating,/);
assert.match(mainSrc, /if \(filled instanceof HTMLElement\) clearMessageRunStatus\(filled\)/);

// Composer copy stays on its own labels; the row does not invent a conflicting phrase.
assert.match(mainSrc, /思考中/);

assert.match(css, /\.msg\.assistant\.is-run-status\s*\{/);
assert.match(css, /\.msg-run-status\s*\{/);
assert.match(css, /\.msg-run-dots\s*\{/);
assert.match(css, /@keyframes\s+msg-run-dot/);
assert.match(css, /prefers-reduced-motion:\s*reduce/);
assert.match(css, /\.msg-run-dots span\s*\{[\s\S]*background:\s*var\(--accent\)/);
assert.match(css, /\.msg\.assistant\.is-run-status\s*\{[\s\S]*min-height:\s*30px/);

// Fold cue and first-visible-reply avatar must still be in the same stylesheet.
assert.match(css, /#main \.turn > \.msg\.assistant:not\(\.is-blank\)::before/);
assert.match(css, /#main \.turn > \.tool-group::after/);
assert.match(css, /\.msg-collapse-toggle\s*\{/);
assert.match(css, /\.msg\.assistant \.msg-body\.is-collapsed::after\s*\{/);

console.log("run status tests ok");
