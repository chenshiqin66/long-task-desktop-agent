import assert from "node:assert/strict";
import {
  MAP_HEIGHT_DEFAULT,
  MAP_HEIGHT_MAX,
  MAP_HEIGHT_MIN,
  MAP_THUMB_HEIGHT,
  MAP_THUMB_WIDTH,
  mapResizeHeight,
} from "../dist/src/renderer/mapResize.js";

assert.equal(MAP_HEIGHT_DEFAULT, 320);
assert.equal(MAP_HEIGHT_MIN, 220);
assert.equal(MAP_HEIGHT_MAX, 1000);
assert.equal(MAP_THUMB_WIDTH, 160);
assert.equal(MAP_THUMB_HEIGHT, 108);

assert.equal(mapResizeHeight(320, 400, 500), 420);
assert.equal(mapResizeHeight(320, 400, 200), 220);
assert.equal(mapResizeHeight(900, 400, 900), 1000);
assert.equal(mapResizeHeight(320, 400, 400), 320);

assert.equal(mapResizeHeight(320, 400, 300, 220, 1000, true), 420);
assert.equal(mapResizeHeight(320, 400, 500, 220, 1000, true), 220);
assert.equal(mapResizeHeight(900, 400, 100, 220, 1000, true), 1000);

console.log("map resize tests ok");