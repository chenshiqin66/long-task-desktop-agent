/** Fill sanitized SVG into the graphic pane after formatMarkdown. */

import { sanitizeSvg } from "./svgSanitize.js";

export function selectSvgTab(block: HTMLElement, tab: "code" | "diagram"): void {
  const tabs = Array.from(block.querySelectorAll("[data-svg-tab]"));
  const panes = Array.from(block.querySelectorAll("[data-svg-pane]"));
  for (const btn of tabs) {
    if (!(btn instanceof HTMLElement)) continue;
    const on = btn.getAttribute("data-svg-tab") === tab;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  }
  for (const pane of panes) {
    if (!(pane instanceof HTMLElement)) continue;
    const on = pane.getAttribute("data-svg-pane") === tab;
    pane.classList.toggle("is-active", on);
    pane.hidden = !on;
  }
}

function bindTabs(block: HTMLElement): void {
  for (const btn of Array.from(block.querySelectorAll("[data-svg-tab]"))) {
    if (!(btn instanceof HTMLButtonElement)) continue;
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-svg-tab") === "code" ? "code" : "diagram";
      selectSvgTab(block, tab);
    });
  }
}

function showSvgError(block: HTMLElement, host: HTMLElement, detail: string): void {
  host.replaceChildren();
  const p = document.createElement("p");
  p.className = "md-svg-error";
  const suffix = detail.trim() ? ` ${detail.trim()}` : "";
  p.textContent = `这张图无法绘制。${suffix}`.trim();
  host.append(p);
  host.setAttribute("data-svg-error", "1");
  host.removeAttribute("data-svg-pending");
  selectSvgTab(block, "code");
}

function mountSanitizedSvg(host: HTMLElement, svg: string): boolean {
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  if (parsed.querySelector("parsererror")) return false;
  const el = parsed.documentElement;
  if (!el || el.tagName.toLowerCase() !== "svg") return false;
  host.replaceChildren(document.importNode(el, true));
  return true;
}

function renderSvg(block: HTMLElement): void {
  const host = block.querySelector(".md-svg-diagram");
  if (!(host instanceof HTMLElement)) return;
  if (host.querySelector("svg") && !host.hasAttribute("data-svg-error")) return;
  const code = block.querySelector('[data-svg-pane="code"] code');
  const source = (code?.textContent ?? "").trim();
  if (!source) {
    showSvgError(block, host, "缺少图形内容。");
    return;
  }
  const result = sanitizeSvg(source);
  if (!result.ok) {
    showSvgError(block, host, result.error);
    return;
  }
  try {
    if (!mountSanitizedSvg(host, result.svg)) {
      showSvgError(block, host, "SVG 无法解析。");
      return;
    }
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : String(err);
    showSvgError(block, host, message);
    return;
  }
  host.removeAttribute("data-svg-pending");
  host.removeAttribute("data-svg-error");
  selectSvgTab(block, "diagram");
}

export function enhanceSvgBlocks(root: HTMLElement): void {
  const blocks = root.classList.contains("md-svg")
    ? [root]
    : Array.from(root.querySelectorAll(".md-svg"));
  for (const node of blocks) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.dataset.svgBound !== "1") {
      node.dataset.svgBound = "1";
      bindTabs(node);
    }
    renderSvg(node);
  }
}

