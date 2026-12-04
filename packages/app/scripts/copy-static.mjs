import { mkdir, copyFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const destDir = join(root, "dist/src/renderer");
await mkdir(destDir, { recursive: true });
await copyFile(join(root, "src/renderer/index.html"), join(destDir, "index.html"));
await copyFile(join(root, "src/renderer/styles.css"), join(destDir, "styles.css"));

// Mermaid ships a chunked ESM build. Copy it next to the renderer so file:// can import it.
const require = createRequire(import.meta.url);
const mermaidEsm = require.resolve("mermaid/dist/mermaid.esm.min.mjs");
const mermaidDist = dirname(mermaidEsm);
const vendorDir = join(destDir, "vendor");
const chunkDest = join(vendorDir, "chunks", "mermaid.esm.min");
await mkdir(chunkDest, { recursive: true });
await copyFile(mermaidEsm, join(vendorDir, "mermaid.esm.min.mjs"));
const chunkSrc = join(mermaidDist, "chunks", "mermaid.esm.min");
for (const name of await readdir(chunkSrc)) {
  if (!name.endsWith(".mjs")) continue;
  await copyFile(join(chunkSrc, name), join(chunkDest, name));
}

// Sandboxed preload must be CJS with a .cjs extension (package.json has "type":"module").
const electronDir = join(root, "dist/electron");
await mkdir(electronDir, { recursive: true });
await copyFile(join(root, "dist/preload-cjs/preload.js"), join(electronDir, "preload.cjs"));
