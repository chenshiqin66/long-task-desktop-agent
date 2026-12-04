/** Draw Amap maps for ```map fences and for maps attached to the final answer. */

import {
  mapGraphicPlan,
  mapViewFromPayload,
  parseMapSource,
  summarizeMapView,
  type MapPayload,
  type MapView,
} from "./mapData.js";
import { attachMapResize, MAP_HEIGHT_DEFAULT, MAP_HEIGHT_MIN } from "./mapResize.js";

type AmapNs = {
  Map: new (container: HTMLElement, opts: Record<string, unknown>) => {
    add(item: unknown): void;
    setFitView(items?: unknown[], immediately?: boolean, offsets?: number[]): void;
    resize?: () => void;
    destroy(): void;
  };
  Marker: new (opts: Record<string, unknown>) => unknown;
  Polyline: new (opts: Record<string, unknown>) => unknown;
  Pixel: new (x: number, y: number) => unknown;
};

const AMAP_SCRIPT_PREFIX = "https://webapi.amap.com/maps?";
let amapLoader: Promise<AmapNs> | null = null;
let cachedKey: string | null | undefined;
let cachedKeyAt = 0;

export function selectMapTab(block: HTMLElement, tab: "code" | "diagram"): void {
  const tabs = Array.from(block.querySelectorAll("[data-map-tab]"));
  const panes = Array.from(block.querySelectorAll("[data-map-pane]"));
  for (const btn of tabs) {
    if (!(btn instanceof HTMLElement)) continue;
    const on = btn.getAttribute("data-map-tab") === tab;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  }
  for (const pane of panes) {
    if (!(pane instanceof HTMLElement)) continue;
    const on = pane.getAttribute("data-map-pane") === tab;
    pane.classList.toggle("is-active", on);
    pane.hidden = !on;
  }
}

function bindTabs(block: HTMLElement): void {
  for (const btn of Array.from(block.querySelectorAll("[data-map-tab]"))) {
    if (!(btn instanceof HTMLButtonElement)) continue;
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-map-tab") === "code" ? "code" : "diagram";
      selectMapTab(block, tab);
    });
  }
}

function mapSource(block: HTMLElement): string {
  const code = block.querySelector('[data-map-pane="code"] code');
  return code?.textContent ?? "";
}

function showMessage(host: HTMLElement, text: string, kind: "error" | "note"): void {
  host.replaceChildren();
  host.classList.remove("is-map");
  const p = document.createElement("p");
  p.className = kind === "error" ? "md-map-error" : "md-map-note";
  p.textContent = text;
  host.append(p);
}

function appendCoordList(host: HTMLElement, view: MapView): void {
  const pre = document.createElement("pre");
  pre.className = "md-map-coords";
  pre.textContent = summarizeMapView(view);
  host.append(pre);
}

/** The key comes from the configured Amap MCP server URL, not a separate file. */
async function readAmapKey(): Promise<string | null> {
  const now = Date.now();
  if (cachedKey !== undefined && now - cachedKeyAt < 3000) return cachedKey;
  const agent = (window as Window & { agent?: { getAmapKey?: () => Promise<string | null> } }).agent;
  if (!agent?.getAmapKey) {
    cachedKey = null;
    cachedKeyAt = now;
    return null;
  }
  try {
    cachedKey = (await agent.getAmapKey())?.trim() || null;
  } catch {
    cachedKey = null;
  }
  cachedKeyAt = now;
  return cachedKey;
}

export function clearAmapKeyCache(): void {
  cachedKey = undefined;
  cachedKeyAt = 0;
}

function officialScriptUrl(key: string): string {
  return `${AMAP_SCRIPT_PREFIX}v=2.0&key=${encodeURIComponent(key)}`;
}

function loadAmap(key: string): Promise<AmapNs> {
  const existing = (window as unknown as { AMap?: AmapNs }).AMap;
  if (existing) return Promise.resolve(existing);
  if (!amapLoader) {
    amapLoader = new Promise((resolve, reject) => {
      const url = officialScriptUrl(key);
      if (!url.startsWith(AMAP_SCRIPT_PREFIX)) {
        reject(new Error("地图脚本地址无效。"));
        return;
      }
      const script = document.createElement("script");
      script.src = url;
      script.async = true;
      script.addEventListener("load", () => {
        const api = (window as unknown as { AMap?: AmapNs }).AMap;
        if (!api) {
          reject(new Error("高德地图脚本没有加载成功。"));
          return;
        }
        resolve(api);
      });
      script.addEventListener("error", () => {
        amapLoader = null;
        reject(new Error("无法加载高德地图脚本。请检查高德 MCP 的地址与 key，以及控制台里的域名白名单（本应用是本地窗口，Key 不宜绑定到普通网站域名）。"));
      });
      document.head.append(script);
    });
  }
  return amapLoader;
}

const LABEL_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Label content is inserted as HTML by Amap, so a DOM node is not accepted. */
function labelHtml(text: string): string {
  return `<div class="md-map-label">${text.replace(/[&<>"']/g, (ch) => LABEL_ESCAPES[ch]!)}</div>`;
}

/** Amap's default marker icon is a protocol-relative URL, which breaks under file://. */
const MAP_PIN_HTML = '<div class="md-map-pin"></div>';
const SHRINK_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.4 6.4H9.6V2.6M2.6 9.6h3.8v3.8M9.6 6.4l3.8-3.8M6.4 9.6l-3.8 3.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const EXPAND_ICON =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.6 2.6h3.8v3.8M6.4 13.4H2.6V9.6M13.4 2.6 9.1 6.9M2.6 13.4l4.3-4.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function resizeGrip(where: "top" | "bottom"): HTMLElement {
  const grip = document.createElement("div");
  grip.className = `md-map-resize is-${where}`;
  grip.setAttribute("role", "separator");
  grip.setAttribute("aria-orientation", "horizontal");
  grip.setAttribute("aria-label", "拖动调整地图高度");
  grip.title = "拖动调整地图高度";
  return grip;
}

function renderInteractiveMap(host: HTMLElement, api: AmapNs, view: MapView): void {
  host.replaceChildren();
  host.classList.add("is-map");
  const frame = document.createElement("div");
  frame.className = "md-map-frame";
  const canvas = document.createElement("div");
  canvas.className = "md-map-canvas";
  const topGrip = resizeGrip("top");
  const bottomGrip = resizeGrip("bottom");
  const zoom = document.createElement("button");
  zoom.type = "button";
  zoom.className = "md-map-zoom";
  frame.append(topGrip, canvas, bottomGrip, zoom);
  host.append(frame);
  const map = new api.Map(canvas, {
    viewMode: "2D",
    zoom: view.zoom,
    center: [view.center.lng, view.center.lat],
  });
  let refitQueued = false;
  const refit = (): void => {
    if (refitQueued) return;
    refitQueued = true;
    requestAnimationFrame(() => {
      refitQueued = false;
      map.resize?.();
      // Amap 2.0 ignores resize() on container changes; only its window listener re-measures.
      window.dispatchEvent(new Event("resize"));
    });
  };
  attachMapResize(topGrip, canvas, refit, true);
  attachMapResize(bottomGrip, canvas, refit);

  const outer = host.closest<HTMLElement>(".msg-map, .md-map");
  let collapsed = false;
  let expandedHeight = MAP_HEIGHT_DEFAULT;
  const setCollapsed = (next: boolean): void => {
    collapsed = next;
    frame.classList.toggle("is-collapsed", collapsed);
    outer?.classList.toggle("is-collapsed", collapsed);
    zoom.innerHTML = collapsed ? EXPAND_ICON : SHRINK_ICON;
    const label = collapsed ? "放大" : "缩小";
    zoom.title = label;
    zoom.setAttribute("aria-label", label);
    zoom.setAttribute("aria-pressed", collapsed ? "true" : "false");
    if (collapsed) {
      expandedHeight = Math.max(MAP_HEIGHT_MIN, Math.round(canvas.getBoundingClientRect().height));
      canvas.style.removeProperty("height");
    } else {
      canvas.style.height = `${expandedHeight}px`;
    }
    refit();
  };
  zoom.innerHTML = SHRINK_ICON;
  zoom.title = "缩小";
  zoom.setAttribute("aria-label", "缩小");
  zoom.setAttribute("aria-pressed", "false");
  zoom.addEventListener("click", () => setCollapsed(!collapsed));

  const overlays: unknown[] = [];
  for (const marker of view.markers) {
    const title = marker.title ?? "";
    const opts: Record<string, unknown> = {
      position: [marker.lng, marker.lat],
      title,
      content: MAP_PIN_HTML,
      offset: new api.Pixel(-6, -6),
    };
    if (title) opts.label = { content: labelHtml(title), direction: "top" };
    const pin = new api.Marker(opts);
    map.add(pin);
    overlays.push(pin);
  }
  if (view.path && view.path.length >= 2) {
    const line = new api.Polyline({
      path: view.path.map((pt) => [pt.lng, pt.lat]),
      strokeColor: "#0b7c74",
      strokeWeight: 4,
      strokeOpacity: 0.9,
    });
    map.add(line);
    overlays.push(line);
  }
  if (overlays.length) map.setFitView(overlays, true, [40, 40, 40, 40]);
}

async function fillMapDiagram(host: HTMLElement, view: MapView): Promise<void> {
  const key = await readAmapKey();
  if (!host.isConnected) return;
  const plan = mapGraphicPlan(view, key);
  if (plan.kind === "missing-key") {
    showMessage(host, plan.message, "note");
    appendCoordList(host, plan.view);
    return;
  }
  if (plan.kind === "invalid") {
    showMessage(host, plan.message, "error");
    return;
  }
  try {
    const api = await loadAmap(key!);
    if (!host.isConnected) return;
    renderInteractiveMap(host, api, plan.view);
  } catch (err) {
    if (!host.isConnected) return;
    const message = err instanceof Error && err.message ? err.message : String(err);
    showMessage(host, `这张地图无法绘制。 ${message}`, "error");
    appendCoordList(host, plan.view);
  }
}

async function renderMapBlock(block: HTMLElement): Promise<void> {
  const host = block.querySelector(".md-map-diagram");
  if (!(host instanceof HTMLElement)) return;
  if (host.querySelector(".md-map-canvas") && !host.hasAttribute("data-map-error")) return;
  const parsed = parseMapSource(mapSource(block));
  if ("error" in parsed) {
    showMessage(host, parsed.error, "error");
    host.setAttribute("data-map-error", "1");
    host.removeAttribute("data-map-pending");
    selectMapTab(block, "code");
    return;
  }
  host.removeAttribute("data-map-pending");
  selectMapTab(block, "diagram");
  void fillMapDiagram(host, parsed);
}

export function enhanceMapBlocks(root: HTMLElement): void {
  const blocks = root.classList.contains("md-map")
    ? [root]
    : Array.from(root.querySelectorAll(".md-map"));
  for (const node of blocks) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.dataset.mapBound !== "1") {
      node.dataset.mapBound = "1";
      bindTabs(node);
    }
    void renderMapBlock(node);
  }
}

/**
 * Render the map container appended to the final answer. `payload` is already
 * parsed in core, so no JSON parsing happens here.
 */
export function renderAnswerMap(host: HTMLElement, payload: MapPayload): void {
  if (host.querySelector(".md-map-canvas")) return;
  host.replaceChildren();
  const coords = payload.markers.length || payload.path?.length;
  if (!coords) {
    showMessage(host, "这份地图没有可用的经纬度。", "note");
    return;
  }
  void fillMapDiagram(host, mapViewFromPayload(payload));
}
