import { formatMarkdown } from "../dist/src/renderer/markdown.js";
import { parseMapSource, mapGraphicPlan } from "../dist/src/renderer/mapData.js";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const fence = formatMarkdown(
  '```map\n{"center":[116.397428,39.90923],"zoom":12,"markers":[{"lng":116.397428,"lat":39.90923,"title":"Tiananmen"}]}\n```',
);
assert(fence.includes("md-map"), "map wrapper");
assert(fence.includes(">代码<"), "code tab");
assert(fence.includes(">图形<"), "diagram tab");
assert(fence.includes('data-map-tab="code"'), "code tab button");
assert(fence.includes('data-map-tab="diagram"'), "diagram tab button");
assert(fence.includes('data-map-pane="code"'), "code pane");
assert(fence.includes('data-map-pane="diagram"') || fence.includes("md-map-canvas") || fence.includes("md-map-diagram"), "map graphic pane");
assert(fence.includes("116.397428"), "source coordinates visible");

const amapFence = formatMarkdown("```amap\n{\"markers\":[{\"lng\":121.47,\"lat\":31.23,\"title\":\"Shanghai\"}]}\n```");
assert(amapFence.includes("md-map"), "amap fence is a map block");

const upper = formatMarkdown("```MAP\n{\"lat\":39.9,\"lng\":116.4}\n```");
assert(upper.includes("md-map"), "MAP language is case-insensitive");

const ordinary = formatMarkdown("```js\nconsole.log(1)\n```");
assert(
  ordinary.includes('<pre class="md-code"><code class="lang-js">console.log(1)\n</code></pre>'),
  "ordinary fence markup unchanged",
);
assert(!ordinary.includes("md-map"), "ordinary fence is not a map block");
assert(!ordinary.includes("md-svg"), "ordinary js fence is not svg either");

const mermaidStill = formatMarkdown("```mermaid\ngraph TD;\nA-->B;\n```");
assert(mermaidStill.includes("md-mermaid"), "mermaid fences still work beside map support");
assert(!mermaidStill.includes("md-map"), "mermaid is not treated as a map");

const invalidFence = formatMarkdown("```map\n{not json\n```");
assert(invalidFence.includes("md-map"), "invalid map still gets tabs");
assert(invalidFence.includes("{not json") || invalidFence.includes("{not json"), "invalid source still exposed");

const geo = parseMapSource(
  JSON.stringify({
    status: "1",
    geocodes: [{ formatted_address: "北京市东城区天安门", location: "116.397428,39.90923" }],
  }),
);
assert(!("error" in geo), "geocode parse ok");
assert(!("error" in geo) && geo.markers.length === 1, "geocode yields a marker");
assert(!("error" in geo) && Math.abs(geo.markers[0].lng - 116.397428) < 1e-6, "geocode lng");
assert(!("error" in geo) && geo.markers[0].title.includes("天安门"), "geocode title");

const pois = parseMapSource(
  JSON.stringify({
    status: "1",
    pois: [
      { name: "公园A", location: "121.5,31.2", address: "南京路" },
      { name: "公园B", location: "121.51,31.21" },
    ],
  }),
);
assert(!("error" in pois) && pois.markers.length === 2, "poi search yields markers");

const route = parseMapSource(
  JSON.stringify({
    status: "1",
    route: {
      origin: "116.40,39.90",
      destination: "116.41,39.91",
      paths: [{ polyline: "116.40,39.90;116.405,39.905;116.41,39.91" }],
    },
  }),
);
assert(!("error" in route) && route.path && route.path.length >= 3, "directions yield a path");

const simple = parseMapSource('{"markers":[{"lng":116.4,"lat":39.9,"title":"Tiananmen"}]}');
assert(!("error" in simple) && simple.markers.length === 1, "documented fence format parses");

const missing = mapGraphicPlan(simple, "");
assert(missing.kind === "missing-key", "missing key degrades safely");
assert(typeof missing.message === "string" && missing.message.includes("MCP"), "missing key explains Web key");
assert(missing.view && missing.view.markers.length === 1, "missing key still keeps coordinates");

const ready = mapGraphicPlan(simple, "test-key");
assert(ready.kind === "map", "valid data plus key can render a map");

const badPlan = mapGraphicPlan(parseMapSource("{"), "test-key");
assert(badPlan.kind === "invalid", "invalid source does not claim to be a map");

const garbage = parseMapSource('{"hello":"world","count":3}');
assert("error" in garbage, "generic json is not treated as a map");

console.log("map fences, amap/geocode/poi/route parse, missing-key fallback, ordinary fences ok");

