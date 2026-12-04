import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  mcpFormTarget,
  planMcpSave,
  shouldCloseMcpModalOnOverlayClick,
  unusedName,
} from "../dist/src/renderer/mcp.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/renderer/mcp.ts"), "utf8");

const modal = { id: "mcp-modal" };
assert.equal(shouldCloseMcpModalOnOverlayClick(modal, modal), false);
assert.equal(shouldCloseMcpModalOnOverlayClick(null, modal), false);
assert.doesNotMatch(src, /if \(ev\.target === modal\) closeForm\(\)/);
assert.match(src, /shouldCloseMcpModalOnOverlayClick\(ev\.target, modal\)/);
assert.match(src, /cancelBtn\.onclick = \(\) => closeForm\(\)/);
assert.match(src, /modalClose\.onclick = \(\) => closeForm\(\)/);

assert.deepEqual(planMcpSave({ editing: null, name: "amap", taken: ["amap"] }), {
  action: "add",
  name: "amap-2",
});
assert.deepEqual(planMcpSave({ editing: null, name: "example", taken: ["amap"] }), {
  action: "add",
  name: "example",
});
assert.deepEqual(planMcpSave({ editing: "amap", name: "notes", taken: ["amap", "notes"] }), {
  action: "update",
  name: "amap",
});
assert.equal(planMcpSave({ editing: "amap", name: "notes", taken: ["amap"] }).action, "update");
assert.notEqual(planMcpSave({ editing: null, name: "amap", taken: ["amap"] }).action, "update");

assert.equal(unusedName("amap", []), "amap");
assert.equal(unusedName("amap", ["amap"]), "amap-2");
assert.equal(unusedName("amap", ["amap", "amap-2"]), "amap-3");

assert.equal(mcpFormTarget(undefined), undefined);
assert.equal(mcpFormTarget({ preventDefault() {}, currentTarget: modal }), undefined);
assert.equal(mcpFormTarget({ name: "amap", label: "maps" })?.name, "amap");
assert.equal(mcpFormTarget({ name: "" }), undefined);

console.log("mcp modal tests ok");
