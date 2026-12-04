import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/renderer/homeLabel.ts"), "utf8");

assert.doesNotMatch(src, /if \(ev\.target === backdrop\) close\(\)/);
assert.doesNotMatch(src, /backdrop\.addEventListener\("click"/);
assert.match(src, /closeBtn\.addEventListener\("click", close\)/);
assert.match(src, /if \(ev\.key !== "Escape" \|\| ev\.isComposing\) return/);
assert.match(src, /skip\.addEventListener\("click"/);
assert.match(src, /ok\.addEventListener\("click"/);

console.log("home label modal tests ok");
