import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/renderer/models.ts"), "utf8");

assert.doesNotMatch(src, /if \(ev\.target === modal\) closeForm\(\)/);
assert.doesNotMatch(src, /modal\.addEventListener\("click"/);
assert.match(src, /cancelBtn\.onclick = \(\) => closeForm\(\)/);
assert.match(src, /modalClose\.addEventListener\("click", \(\) => closeForm\(\)\)/);
assert.match(
  src,
  /modal\.addEventListener\("cancel", \(ev\) => \{[\s\S]*?ev\.preventDefault\(\);[\s\S]*?closeForm\(\);/,
);

console.log("models modal tests ok");
