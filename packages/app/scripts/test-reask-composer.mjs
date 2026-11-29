import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  planReaskComposerFill,
  readMessageComposerKind,
  stampMessageComposerKind,
} from "../dist/src/renderer/reaskComposer.js";

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const mp4 = "data:video/mp4;base64,AAAA";
const mp3 = "data:audio/mpeg;base64,AAAA";
const caps = { images: 4, videos: 1, audios: 1 };
const videoCaps = { images: 9, videos: 3, audios: 3 };

const textOnly = planReaskComposerFill(
  { text: "  在下新建一个文件夹  ", imageUrls: [], videoUrls: [], audioUrls: [] },
  caps,
);
assert.equal(textOnly.text, "在下新建一个文件夹");
assert.equal(textOnly.images.length, 0);
assert.equal(textOnly.videos.length, 0);
assert.equal(textOnly.audios.length, 0);
assert.equal(textOnly.submit, false);
assert.equal(textOnly.composerKind, null);
assert.deepEqual(textOnly.warnings, []);

const withMedia = planReaskComposerFill(
  {
    text: "看这些附件",
    imageUrls: [png],
    videoUrls: [mp4],
    audioUrls: [mp3],
    composerKind: "video",
  },
  videoCaps,
);
assert.equal(withMedia.submit, false);
assert.equal(withMedia.composerKind, "video");
assert.equal(withMedia.images.length, 1);
assert.equal(withMedia.images[0].mime, "image/png");
assert.equal(withMedia.images[0].previewUrl, png);
assert.ok(withMedia.images[0].base64.startsWith("iVBORw0KGgo"));
assert.equal(withMedia.videos.length, 1);
assert.equal(withMedia.videos[0].mime, "video/mp4");
assert.equal(withMedia.audios.length, 1);
assert.equal(withMedia.audios[0].mime, "audio/mpeg");
assert.deepEqual(withMedia.warnings, []);

const missing = planReaskComposerFill(
  {
    text: "还要把这句话填回去",
    imageUrls: [],
    videoUrls: [],
    audioUrls: [],
    picturesMissing: true,
    expectedImages: 1,
  },
  caps,
);
assert.equal(missing.text, "还要把这句话填回去");
assert.equal(missing.submit, false);
assert.equal(missing.images.length, 0);
assert.ok(missing.warnings.some((row) => row.includes("图片不在记录里")));

const unread = planReaskComposerFill(
  {
    text: "少了一张图",
    imageUrls: [png],
    videoUrls: [],
    audioUrls: [],
    expectedImages: 2,
  },
  caps,
);
assert.equal(unread.images.length, 1);
assert.equal(unread.submit, false);
assert.ok(unread.warnings.some((row) => row.includes("读不出来")));

const unsupported = planReaskComposerFill(
  {
    text: "gif",
    imageUrls: ["data:image/gif;base64,AAAA"],
    videoUrls: [],
    audioUrls: [],
  },
  caps,
);
assert.equal(unsupported.images.length, 0);
assert.equal(unsupported.submit, false);
assert.ok(unsupported.warnings.some((row) => row.includes("image/gif")));

const overflow = planReaskComposerFill(
  {
    text: "太多图",
    imageUrls: [png, png, png, png, png],
    videoUrls: [],
    audioUrls: [],
  },
  caps,
);
assert.equal(overflow.images.length, 4);
assert.equal(overflow.submit, false);
assert.ok(overflow.warnings.some((row) => row.includes("一次最多")));

if (typeof document !== "undefined") {
  const host = document.createElement("div");
  assert.equal(readMessageComposerKind(host), null);
  stampMessageComposerKind(host, "image");
  assert.equal(readMessageComposerKind(host), "image");
  stampMessageComposerKind(host, "nope");
  assert.equal(readMessageComposerKind(host), "image");
} else {
  // jsdom is not required: dataset helpers are covered when the document global exists.
  assert.equal(readMessageComposerKind(null), null);
}

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/renderer/main.ts"), "utf8");
const start = src.indexOf("async function reask(");
assert.ok(start >= 0, "reask handler is missing");
const next = src.indexOf("\nasync function ", start + 1);
assert.ok(next > start, "could not bound the reask handler");
const body = src.slice(start, next);
assert.equal(body.includes("window.agent.replay"), false, "reask must not replay");
assert.equal(body.includes("window.agent.submit"), false, "reask must not submit");
assert.equal(body.includes("sendMessage("), false, "reask must not send");
assert.equal(body.includes("planReaskComposerFill"), true, "reask must fill from the planner");
assert.equal(body.includes("inputEl.focus()"), true, "reask must focus the composer");
assert.equal(body.includes("appendUserQuestion"), false, "reask must not append a new user bubble");

console.log("reask composer tests passed");
