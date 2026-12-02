/** Short work status that sits to the right of the robot avatar while a turn is in flight. */

export const MSG_RUN_STATUS_CLASS = "is-run-status";
export const MSG_RUN_STATUS_TEXT_CLASS = "msg-run-status";
export const MSG_RUN_STATUS_DOTS_CLASS = "msg-run-dots";
export const MSG_RUN_REASONING_CLASS = "msg-run-reasoning";
export const MSG_SHOWING_REASONING_CLASS = "is-showing-reasoning";
export const MSG_REASONING_SETTLED_CLASS = "is-reasoning-settled";

export const RUN_STATUS_THINKING = "正在思考…";
export const RUN_STATUS_TOOL = "正在使用工具";
export const RUN_STATUS_GENERATING_IMAGE = "正在生成图片";
export const RUN_STATUS_GENERATING_VIDEO = "正在生成视频";
export const RUN_STATUS_GENERATING_SPEECH = "正在合成语音";

export type AssistantRunPhase =
  | "thinking"
  | "tool"
  | "streaming"
  | "idle"
  | "generating_image"
  | "generating_video"
  | "generating_speech";

export type AssistantWaitPhase =
  | "thinking"
  | "tool"
  | "generating_image"
  | "generating_video"
  | "generating_speech";

export function assistantRunStatusLabel(phase: AssistantRunPhase): string | null {
  if (phase === "thinking") return RUN_STATUS_THINKING;
  if (phase === "tool") return RUN_STATUS_TOOL;
  if (phase === "generating_image") return RUN_STATUS_GENERATING_IMAGE;
  if (phase === "generating_video") return RUN_STATUS_GENERATING_VIDEO;
  if (phase === "generating_speech") return RUN_STATUS_GENERATING_SPEECH;
  return null;
}

export function assistantRunPhase(opts: {
  running: boolean;
  hasTools?: boolean;
  hasStreamText?: boolean;
  stopping?: boolean;
  asking?: boolean;
  placeholder?: boolean;
  generating?: "image" | "video" | "speech" | null;
}): AssistantRunPhase {
  if (opts.hasStreamText) return "streaming";
  if (opts.generating === "image") return "generating_image";
  if (opts.generating === "video") return "generating_video";
  if (opts.generating === "speech") return "generating_speech";
  if (!opts.running || opts.stopping || opts.asking || opts.placeholder) {
    return "idle";
  }
  if (opts.hasTools) return "tool";
  return "thinking";
}

/** Stem shown before the animated dots, so the thinking label does not grow a second ellipsis. */
export function assistantRunStatusStem(phase: AssistantWaitPhase): string {
  if (phase === "thinking") return "正在思考";
  if (phase === "tool") return RUN_STATUS_TOOL;
  if (phase === "generating_image") return RUN_STATUS_GENERATING_IMAGE;
  if (phase === "generating_video") return RUN_STATUS_GENERATING_VIDEO;
  return RUN_STATUS_GENERATING_SPEECH;
}

export function isAssistantWaitPhase(phase: AssistantRunPhase): phase is AssistantWaitPhase {
  return assistantRunStatusLabel(phase) !== null;
}

/** Show the current request's reasoning until that request has visible reply text or tool calls. */
export function shouldShowRunReasoning(opts: {
  hasReasoningText: boolean;
  hasVisibleReply: boolean;
}): boolean {
  return Boolean(opts.hasReasoningText) && !opts.hasVisibleReply;
}


export function paintMessageRunStatus(body: HTMLElement, phase: AssistantWaitPhase): void {
  const msg = body.closest(".msg");
  if (!(msg instanceof HTMLElement)) return;
  msg.classList.add(MSG_RUN_STATUS_CLASS);
  msg.classList.remove("is-blank");
  delete body.dataset.rawMd;
  msg.classList.remove(MSG_REASONING_SETTLED_CLASS);
  const existing = body.querySelector(`:scope > .${MSG_RUN_STATUS_TEXT_CLASS}`);
  const row = existing instanceof HTMLElement ? existing : document.createElement("span");
  if (row !== existing) {
    row.className = MSG_RUN_STATUS_TEXT_CLASS;
    body.insertBefore(row, body.firstChild);
  }
  const label = assistantRunStatusLabel(phase) ?? "";
  row.setAttribute("data-phase", phase);
  row.setAttribute("aria-live", "polite");
  row.setAttribute("aria-label", label);
  if (row.dataset.painted === phase && row.querySelector(`.${MSG_RUN_STATUS_DOTS_CLASS}`)) return;
  row.dataset.painted = phase;
  row.replaceChildren();
  row.append(document.createTextNode(assistantRunStatusStem(phase)));
  const dots = document.createElement("span");
  dots.className = MSG_RUN_STATUS_DOTS_CLASS;
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 3; i += 1) dots.append(document.createElement("span"));
  row.append(dots);
}

export function paintMessageRunReasoning(body: HTMLElement, text: string): void {
  const msg = body.closest(".msg");
  if (!(msg instanceof HTMLElement)) return;
  const existing = body.querySelector(`:scope > .${MSG_RUN_REASONING_CLASS}`);
  const box = existing instanceof HTMLElement ? existing : document.createElement("div");
  if (box !== existing) {
    box.className = MSG_RUN_REASONING_CLASS;
    body.append(box);
  }
  box.textContent = text;
  box.hidden = false;
  box.scrollTop = box.scrollHeight;
  msg.classList.add(MSG_SHOWING_REASONING_CLASS);
  msg.classList.remove("is-blank");
}

export function hideMessageRunReasoning(root: HTMLElement): void {
  const msg = root.closest(".msg") ?? root;
  if (!(msg instanceof HTMLElement)) return;
  msg.classList.remove(MSG_SHOWING_REASONING_CLASS, MSG_REASONING_SETTLED_CLASS);
  for (const node of Array.from(msg.querySelectorAll(`.${MSG_RUN_REASONING_CLASS}`))) {
    node.remove();
  }
}

/** Keep reasoning after the turn ends when there is still no reply text or tool row. */
export function settleMessageRunReasoning(body: HTMLElement, text: string): void {
  paintMessageRunReasoning(body, text);
  const msg = body.closest(".msg");
  if (!(msg instanceof HTMLElement)) return;
  msg.classList.add(MSG_RUN_STATUS_CLASS, MSG_REASONING_SETTLED_CLASS);
  msg.classList.remove("is-blank");
}

/** Strip the waiting chrome. Returns true when the bubble has no leftover reply and should be removed. */
export function clearMessageRunStatus(msg: HTMLElement): boolean {
  msg.classList.remove(MSG_RUN_STATUS_CLASS, MSG_SHOWING_REASONING_CLASS, MSG_REASONING_SETTLED_CLASS);
  for (const node of Array.from(msg.querySelectorAll(`.${MSG_RUN_STATUS_TEXT_CLASS}, .${MSG_RUN_REASONING_CLASS}`))) {
    node.remove();
  }
  const body = msg.querySelector(":scope > .msg-body");
  const text = (body?.textContent ?? "").trim();
  const media = msg.querySelector(".msg-images img, .msg-videos video, .msg-audios audio");
  return !text && !media;
}
