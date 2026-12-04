import { formatMarkdown } from "../dist/src/renderer/markdown.js";
import { sanitizeSvg } from "../dist/src/renderer/svgSanitize.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function count(html, needle) {
  let n = 0;
  let from = 0;
  while (true) {
    const i = html.indexOf(needle, from);
    if (i < 0) return n;
    n += 1;
    from = i + needle.length;
  }
}

const svgSrc = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="teal"/></svg>';
const fenced = formatMarkdown("见图：\n\n```svg\n" + svgSrc + "\n```\n");
assert(fenced.includes("md-svg"), "svg wrapper");
assert(fenced.includes(">代码<"), "code tab");
assert(fenced.includes(">图形<"), "diagram tab");
assert(fenced.includes('data-svg-tab="code"'), "code tab button");
assert(fenced.includes('data-svg-tab="diagram"'), "diagram tab button");
assert(fenced.includes('data-svg-pane="code"'), "code pane");
assert(fenced.includes('data-svg-pane="diagram"'), "diagram pane");
assert(fenced.includes("lang-svg"), "source as svg code");
assert(fenced.includes("&lt;svg") || fenced.includes("<svg"), "source visible");
assert(fenced.includes('aria-selected="true"'), "default tab selected in markup");

const upper = formatMarkdown("```SVG\n" + svgSrc + "\n```");
assert(upper.includes("md-svg"), "SVG language is case-insensitive");

const ordinary = formatMarkdown("```js\nconsole.log(1)\n```");
assert(
  ordinary.includes('<pre class="md-code"><code class="lang-js">console.log(1)\n</code></pre>'),
  "ordinary fence markup unchanged",
);
assert(!ordinary.includes("md-svg"), "ordinary fence is not an svg block");
assert(!ordinary.includes("md-map"), "ordinary fence is not a map block");

const disguised = formatMarkdown("```js\n<svg xmlns='http://www.w3.org/2000/svg'></svg>\n```");
assert(!disguised.includes("md-svg"), "js fence with svg-like body stays ordinary");

const multi = formatMarkdown("```svg\n" + svgSrc + "\n```\n\ntext\n\n```svg\n" + svgSrc + "\n```");
assert(count(multi, 'data-svg-tab="code"') === 2, "two svg blocks each have tabs");

const unsafeFence = formatMarkdown(
  '```svg\n<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><circle cx="1" cy="1" r="1"/></svg>\n```',
);
assert(unsafeFence.includes("md-svg"), "unsafe svg still gets tabs");
assert(unsafeFence.includes("alert(1)"), "unsafe source still exposed in 代码 pane");
assert(unsafeFence.includes("&lt;script&gt;") || unsafeFence.includes("&lt;script"), "script is escaped in markup");

const inline = formatMarkdown(
  '一段说明\n\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>\n',
);
assert(inline.includes("md-svg"), "inline svg in the message also gets tabs");
assert(inline.includes("rect"), "inline svg source kept");

const mermaidStill = formatMarkdown("```mermaid\ngraph TD;\nA-->B;\n```");
assert(mermaidStill.includes("md-mermaid"), "mermaid fences still work");
assert(!mermaidStill.includes("md-svg"), "mermaid is not treated as svg");

const safe = sanitizeSvg(svgSrc);
assert(safe.ok, "valid svg sanitizes");
assert(safe.ok && safe.svg.includes("<circle"), "safe circle kept");
assert(safe.ok && !safe.svg.includes("<script"), "valid svg has no script");

const withScript = sanitizeSvg(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><circle cx="5" cy="5" r="1"/></svg>',
);
assert(withScript.ok, "svg with script can be sanitized rather than rejected");
assert(withScript.ok && !withScript.svg.toLowerCase().includes("<script"), "script tag stripped");
assert(withScript.ok && withScript.svg.includes("<circle"), "safe siblings of script kept");

const withClick = sanitizeSvg(
  '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" onclick="alert(1)" onload="alert(1)"/></svg>',
);
assert(withClick.ok, "svg with handlers sanitizes");
assert(withClick.ok && !/on\w+\s*=/i.test(withClick.svg), "event handlers stripped");

const withJsUrl = sanitizeSvg(
  '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript:alert(1)"><text>x</text></a></svg>',
);
assert(withJsUrl.ok, "svg with javascript url sanitizes");
assert(withJsUrl.ok && !withJsUrl.svg.toLowerCase().includes("javascript:"), "javascript: URLs stripped");

const foreign = sanitizeSvg(
  '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="100" height="100"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></body></foreignObject><circle r="1"/></svg>',
);
assert(foreign.ok, "foreignObject svg sanitizes");
assert(foreign.ok && !foreign.svg.toLowerCase().includes("foreignobject"), "foreignObject stripped");
assert(foreign.ok && !foreign.svg.toLowerCase().includes("<script"), "script inside foreignObject stripped");

const notSvg = sanitizeSvg("hello");
assert(!notSvg.ok, "non-svg is rejected");

const imageJs = sanitizeSvg(
  '<svg xmlns="http://www.w3.org/2000/svg"><image href="javascript:alert(1)" /></svg>',
);
assert(imageJs.ok, "image with javascript href sanitizes");
assert(imageJs.ok && !imageJs.svg.toLowerCase().includes("javascript:"), "image javascript: href stripped");

console.log("svg fences, inline svg, sanitization, ordinary fences ok");

