/** Composer toolbar buttons that change with the kind tab. */

export type ComposerToolbarKind = "text" | "image" | "tts" | "video";

export type ComposerToolbarVisibility = {
  image: boolean;
  video: boolean;
  audio: boolean;
  mic: boolean;
  /** Session task panel entry. Only the Do-it (text) tab shows it. */
  tasks: boolean;
};

export type ComposerToolbarButtons = {
  image: { hidden: boolean };
  video: { hidden: boolean };
  audio: { hidden: boolean };
  mic: { hidden: boolean };
};

/** TTS keeps only the mic. Image generation keeps image upload and the mic. The task button is Do-it only. */
export function composerToolbarVisibility(kind: ComposerToolbarKind): ComposerToolbarVisibility {
  const tasks = kind === "text";
  if (kind === "tts") {
    return { image: false, video: false, audio: false, mic: true, tasks };
  }
  if (kind === "image") {
    return { image: true, video: false, audio: false, mic: true, tasks };
  }
  return { image: true, video: true, audio: true, mic: true, tasks };
}

/** The task button also stays hidden when the chat dock is away or the session has no tasks. */
export function composerTasksButtonVisible(
  kind: ComposerToolbarKind,
  facts: { chat: boolean; hasTasks: boolean },
): boolean {
  return facts.chat && facts.hasTasks && composerToolbarVisibility(kind).tasks;
}

export function paintComposerToolbarVisibility(
  kind: ComposerToolbarKind,
  buttons: ComposerToolbarButtons,
): void {
  const visible = composerToolbarVisibility(kind);
  buttons.image.hidden = !visible.image;
  buttons.video.hidden = !visible.video;
  buttons.audio.hidden = !visible.audio;
  buttons.mic.hidden = !visible.mic;
}
