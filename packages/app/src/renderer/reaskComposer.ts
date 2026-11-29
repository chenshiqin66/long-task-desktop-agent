/**
 * "重新问" fills the composer with that user turn's text and attachments.
 * It must not submit or replay; the user edits and sends afterwards.
 */
import { parseDataUrl } from "../mediaExport.js";

export type ReaskComposerKind = "text" | "image" | "tts" | "video";

export type ReaskPendingImage = {
  previewUrl: string;
  mime: "image/png" | "image/jpeg";
  base64: string;
};
export type ReaskPendingVideo = {
  previewUrl: string;
  mime: "video/mp4" | "video/webm" | "video/quicktime";
  base64: string;
};
export type ReaskPendingAudio = {
  previewUrl: string;
  mime: "audio/mpeg" | "audio/wav" | "audio/webm" | "audio/mp4" | "audio/ogg";
  base64: string;
};

export type ReaskMediaCaps = { images: number; videos: number; audios: number };

export type ReaskFillInput = {
  text: string;
  imageUrls: string[];
  videoUrls: string[];
  audioUrls: string[];
  expectedImages?: number;
  expectedVideos?: number;
  expectedAudios?: number;
  picturesMissing?: boolean;
  videosMissing?: boolean;
  audiosMissing?: boolean;
  composerKind?: ReaskComposerKind | null;
};

export type ReaskFillPlan = {
  text: string;
  images: ReaskPendingImage[];
  videos: ReaskPendingVideo[];
  audios: ReaskPendingAudio[];
  composerKind: ReaskComposerKind | null;
  warnings: string[];
  /** Always false. "重新问" only fills the box. */
  submit: false;
};

const IMAGE_MIMES = ["image/png", "image/jpeg"] as const;
const VIDEO_MIMES = ["video/mp4", "video/webm", "video/quicktime"] as const;
const AUDIO_MIMES = ["audio/mpeg", "audio/wav", "audio/webm", "audio/mp4", "audio/ogg"] as const;

export function isReaskComposerKind(raw: unknown): raw is ReaskComposerKind {
  return raw === "text" || raw === "image" || raw === "tts" || raw === "video";
}

/** Stamp the kind this user bubble was sent with, so "重新问" can restore the tab. */
export function stampMessageComposerKind(host: HTMLElement, kind: unknown): void {
  if (!isReaskComposerKind(kind)) return;
  host.dataset.composerKind = kind;
}

/** Missing or unknown marks must not default to Chat. */
export function readMessageComposerKind(host: Element | null | undefined): ReaskComposerKind | null {
  if (!host || typeof HTMLElement === "undefined" || !(host instanceof HTMLElement)) return null;
  const raw = host.dataset.composerKind;
  return isReaskComposerKind(raw) ? raw : null;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin);
}

function base64FromDataUrl(dataUrl: string, bytes: Uint8Array): string {
  const marker = ";base64,";
  const index = dataUrl.indexOf(marker);
  if (index >= 0) return dataUrl.slice(index + marker.length);
  return bytesToBase64(bytes);
}

function pendingFromDataUrl<T extends string>(
  dataUrl: string,
  allowed: readonly T[],
): { previewUrl: string; mime: T; base64: string } | { mime: string } | null {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;
  const mime = parsed.mime as T;
  if (!(allowed as readonly string[]).includes(parsed.mime)) return { mime: parsed.mime };
  return {
    previewUrl: dataUrl.trim(),
    mime,
    base64: base64FromDataUrl(dataUrl.trim(), parsed.bytes),
  };
}

function collectPending<T extends string>(
  urls: string[],
  allowed: readonly T[],
  cap: number,
  unit: string,
  overflowLabel: string,
  unsupportedLabel: (mime: string) => string,
  unreadableLabel: string,
): { items: Array<{ previewUrl: string; mime: T; base64: string }>; warnings: string[] } {
  const warnings: string[] = [];
  const items: Array<{ previewUrl: string; mime: T; base64: string }> = [];
  let skippedCap = 0;
  for (const url of urls) {
    const got = pendingFromDataUrl(url, allowed);
    if (!got) {
      warnings.push(unreadableLabel);
      continue;
    }
    if (!("previewUrl" in got)) {
      warnings.push(unsupportedLabel(got.mime));
      continue;
    }
    if (items.length >= cap) {
      skippedCap += 1;
      continue;
    }
    items.push(got);
  }
  if (skippedCap) warnings.push(`${overflowLabel}${cap} ${unit}，多出的没有填回`);
  return { items, warnings };
}

/**
 * Build the composer contents for "重新问". Callers apply this to the input
 * and attachment area and must not submit.
 */
export function planReaskComposerFill(input: ReaskFillInput, caps: ReaskMediaCaps): ReaskFillPlan {
  const warnings: string[] = [];
  if (input.picturesMissing) warnings.push("原来的图片不在记录里，没有填回输入框");
  if (input.videosMissing) warnings.push("原来的视频不在记录里，没有填回输入框");
  if (input.audiosMissing) warnings.push("原来的音频不在记录里，没有填回输入框");

  const expectedImages = input.expectedImages ?? input.imageUrls.length;
  const expectedVideos = input.expectedVideos ?? input.videoUrls.length;
  const expectedAudios = input.expectedAudios ?? input.audioUrls.length;
  if (!input.picturesMissing && expectedImages > input.imageUrls.length) {
    warnings.push("有的图片读不出来，没有全部填回");
  }
  if (!input.videosMissing && expectedVideos > input.videoUrls.length) {
    warnings.push("有的视频读不出来，没有全部填回");
  }
  if (!input.audiosMissing && expectedAudios > input.audioUrls.length) {
    warnings.push("有的音频读不出来，没有全部填回");
  }

  const images = collectPending(
    input.imageUrls,
    IMAGE_MIMES,
    caps.images,
    "张图片",
    "一次最多 ",
    (mime) => `有一份图片格式无法填回输入框（${mime}）`,
    "有一份图片读不出来，没有填回",
  );
  const videos = collectPending(
    input.videoUrls,
    VIDEO_MIMES,
    caps.videos,
    "个视频",
    "一次最多 ",
    (mime) => `有一份视频格式无法填回输入框（${mime}）`,
    "有一份视频读不出来，没有填回",
  );
  const audios = collectPending(
    input.audioUrls,
    AUDIO_MIMES,
    caps.audios,
    "段音频",
    "一次最多 ",
    (mime) => `有一份音频格式无法填回输入框（${mime}）`,
    "有一份音频读不出来，没有填回",
  );
  warnings.push(...images.warnings, ...videos.warnings, ...audios.warnings);

  return {
    text: input.text.trim(),
    images: images.items as ReaskPendingImage[],
    videos: videos.items as ReaskPendingVideo[],
    audios: audios.items as ReaskPendingAudio[],
    composerKind: isReaskComposerKind(input.composerKind) ? input.composerKind : null,
    warnings,
    submit: false,
  };
}
