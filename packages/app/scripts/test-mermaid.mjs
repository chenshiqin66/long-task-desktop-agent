import { formatMarkdown } from "../dist/src/renderer/markdown.js";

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

const mermaid = formatMarkdown(
  "见下图：\n\n```mermaid\ngraph TD;\n  A-->B;\n```\n",
);
assert(mermaid.includes("md-mermaid"), "mermaid wrapper");
assert(mermaid.includes(">代码<"), "code tab label");
assert(mermaid.includes(">图形<"), "diagram tab label");
assert(mermaid.includes('data-mermaid-tab="code"'), "code tab button");
assert(mermaid.includes('data-mermaid-tab="diagram"'), "diagram tab button");
assert(mermaid.includes('data-mermaid-pane="code"'), "code pane");
assert(mermaid.includes('data-mermaid-pane="diagram"'), "diagram pane");
assert(mermaid.includes('class="lang-mermaid"'), "source kept as mermaid code");
assert(mermaid.includes("graph TD;"), "source text in markup");
assert(mermaid.includes("A--&gt;B;") || mermaid.includes("A-->B;"), "arrow in source pane");
assert(
  mermaid.includes('data-mermaid-tab="diagram"') &&
    mermaid.includes('aria-selected="true"'),
  "diagram tab selected by default in markup",
);

const ordinary = formatMarkdown("```js\nconsole.log(1)\n```");
assert(
  ordinary.includes('<pre class="md-code"><code class="lang-js">console.log(1)\n</code></pre>'),
  "ordinary fence markup unchanged",
);
assert(!ordinary.includes("md-mermaid"), "ordinary fence is not a mermaid block");
assert(!ordinary.includes(">代码<"), "ordinary fence has no 代码 tab");
assert(!ordinary.includes(">图形<"), "ordinary fence has no 图形 tab");

const disguised = formatMarkdown("```js\ngraph TD;\n  A-->B;\n```");
assert(!disguised.includes("md-mermaid"), "js fence with mermaid-like body stays ordinary");

const multi = formatMarkdown(
  "```mermaid\ngraph TD;\nA-->B;\n```\n\ntext\n\n```mermaid\nflowchart LR\nC-->D\n```",
);
assert(count(multi, "md-mermaid") >= 2, "each mermaid fence gets its own block");
assert(count(multi, 'data-mermaid-tab="code"') === 2, "two code tabs");
assert(count(multi, 'data-mermaid-tab="diagram"') === 2, "two diagram tabs");
assert(multi.includes("A-->B;") || multi.includes("A--&gt;B;"), "first source present");
assert(multi.includes("C-->D") || multi.includes("C--&gt;D"), "second source present");

const failed = formatMarkdown("```mermaid\nthis is not valid <<<\n```");
assert(failed.includes("md-mermaid"), "invalid mermaid still gets tabs");
assert(failed.includes("this is not valid &lt;&lt;&lt;") || failed.includes("this is not valid <<<"), "failed mermaid still exposes source");
assert(failed.includes(">代码<"), "failed mermaid has 代码 tab");
assert(failed.includes('data-mermaid-pane="code"'), "failed mermaid has source pane");

const upper = formatMarkdown("```MERMAID\ngraph TD;\nA-->B;\n```");
assert(upper.includes("md-mermaid"), "MERMAID language is case-insensitive");

const xss = formatMarkdown('```mermaid\ngraph TD;\nA[\"<script>alert(1)</script>\"]\n```');
assert(!xss.includes("<script>alert"), "script tags in mermaid source are escaped");
assert(xss.includes("&lt;script&gt;"), "script tags appear escaped in the code pane");

console.log("mermaid fences: tabs, panes, ordinary fences, failed source ok");
