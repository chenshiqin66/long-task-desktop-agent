import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  composerTasksButtonVisible,
  composerToolbarVisibility,
  paintComposerToolbarVisibility,
} from "../dist/src/renderer/composerToolVisibility.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "src/renderer/index.html"), "utf8");
const tabs = html.match(/id="composer-kind"[\s\S]*?<\/div>/);
assert.ok(tabs, "composer-kind tablist is missing");
const block = tabs[0];

const textTab = block.match(/<button[^>]*data-kind="text"[^>]*>[\s\S]*?<\/button>/);
assert.ok(textTab, "text kind tab is missing");
assert.match(textTab[0], />Do-it<\/button>/);
assert.match(textTab[0], /aria-label="Do-it"/);
assert.match(textTab[0], /title="Do-it"/);
assert.doesNotMatch(textTab[0], />Chat</);
assert.match(textTab[0], /data-kind="text"/);

assert.match(block, /data-kind="image"[^>]*>图<\/button>/);
assert.match(block, /data-kind="tts"[^>]*>语音<\/button>/);
assert.match(block, /data-kind="video"[^>]*>视频<\/button>/);

const tools = html.match(/class="composer-tools"[\s\S]*?<\/div>/);
assert.ok(tools, "composer-tools is missing");
assert.match(tools[0], /id="btn-image"/);
assert.match(tools[0], /id="btn-video"/);
assert.match(tools[0], /id="btn-audio"/);
assert.match(tools[0], /id="btn-mic"/);

const allUploads = { image: true, video: true, audio: true, mic: true, tasks: false };
assert.deepEqual(composerToolbarVisibility("text"), { ...allUploads, tasks: true });
assert.deepEqual(composerToolbarVisibility("video"), allUploads);
assert.deepEqual(composerToolbarVisibility("image"), {
  image: true,
  video: false,
  audio: false,
  mic: true,
  tasks: false,
});
assert.deepEqual(composerToolbarVisibility("tts"), {
  image: false,
  video: false,
  audio: false,
  mic: true,
  tasks: false,
});

const buttons = {
  image: { hidden: false },
  video: { hidden: false },
  audio: { hidden: false },
  mic: { hidden: false },
};
paintComposerToolbarVisibility("tts", buttons);
assert.equal(buttons.image.hidden, true);
assert.equal(buttons.video.hidden, true);
assert.equal(buttons.audio.hidden, true);
assert.equal(buttons.mic.hidden, false);

paintComposerToolbarVisibility("image", buttons);
assert.equal(buttons.image.hidden, false);
assert.equal(buttons.video.hidden, true);
assert.equal(buttons.audio.hidden, true);
assert.equal(buttons.mic.hidden, false);

for (const kind of ["text", "video"]) {
  paintComposerToolbarVisibility(kind, buttons);
  assert.equal(buttons.image.hidden, false, kind);
  assert.equal(buttons.video.hidden, false, kind);
  assert.equal(buttons.audio.hidden, false, kind);
  assert.equal(buttons.mic.hidden, false, kind);
}

assert.equal(
  composerTasksButtonVisible("text", { chat: true, hasTasks: true }),
  true,
);
for (const kind of ["image", "tts", "video"]) {
  assert.equal(
    composerTasksButtonVisible(kind, { chat: true, hasTasks: true }),
    false,
    kind,
  );
}
assert.equal(
  composerTasksButtonVisible("text", { chat: false, hasTasks: true }),
  false,
);
assert.equal(
  composerTasksButtonVisible("text", { chat: true, hasTasks: false }),
  false,
);

console.log("composer kind tab tests ok");
