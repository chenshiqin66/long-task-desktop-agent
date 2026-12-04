/** Render mermaid fences after formatMarkdown has placed the tab markup. */

type MermaidApi = {
  initialize(config: Record<string, unknown>): void;
  render(id: string, text: string): Promise<{ svg: string }>;
};

let mermaidPromise: Promise<MermaidApi> | null = null;
let mermaidSeq = 0;

function nextRenderId(): string {
  mermaidSeq += 1;
  return `md-mermaid-${mermaidSeq}`;
}

async function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import(new URL("./vendor/mermaid.esm.min.mjs", import.meta.url).href).then(
      (mod: { default: MermaidApi }) => {
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          htmlLabels: false,
          suppressErrorRendering: true,
          theme: "neutral",
          fontFamily:
            '"Microsoft YaHei UI", "PingFang SC", "Segoe UI Variable", "Segoe UI", sans-serif',
        });
        return mermaid;
      },
    );
  }
  return mermaidPromise;
}

export function selectMermaidTab(block: HTMLElement, tab: "code" | "diagram"): void {
  const tabs = Array.from(block.querySelectorAll("[data-mermaid-tab]"));
  const panes = Array.from(block.querySelectorAll("[data-mermaid-pane]"));
  for (const btn of tabs) {
    if (!(btn instanceof HTMLElement)) continue;
    const on = btn.getAttribute("data-mermaid-tab") === tab;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  }
  for (const pane of panes) {
    if (!(pane instanceof HTMLElement)) continue;
    const on = pane.getAttribute("data-mermaid-pane") === tab;
    pane.classList.toggle("is-active", on);
    pane.hidden = !on;
  }
}

function bindTabs(block: HTMLElement): void {
  for (const btn of Array.from(block.querySelectorAll("[data-mermaid-tab]"))) {
    if (!(btn instanceof HTMLButtonElement)) continue;
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-mermaid-tab") === "code" ? "code" : "diagram";
      selectMermaidTab(block, tab);
    });
  }
}

function mermaidSource(block: HTMLElement): string {
  const code = block.querySelector('[data-mermaid-pane="code"] code');
  return code?.textContent ?? "";
}

function showMermaidError(block: HTMLElement, host: HTMLElement, detail: string): void {
  host.replaceChildren();
  const p = document.createElement("p");
  p.className = "md-mermaid-error";
  const suffix = detail.trim() ? ` ${detail.trim()}` : "";
  p.textContent = `这张图无法绘制。${suffix}`.trim();
  host.append(p);
  host.setAttribute("data-mermaid-error", "1");
  host.removeAttribute("data-mermaid-pending");
  selectMermaidTab(block, "code");
}

async function renderDiagram(block: HTMLElement): Promise<void> {
  const host = block.querySelector(".md-mermaid-diagram");
  if (!(host instanceof HTMLElement)) return;
  if (host.querySelector("svg") && !host.hasAttribute("data-mermaid-error")) return;
  const source = mermaidSource(block).trim();
  if (!source) {
    showMermaidError(block, host, "缺少图形内容。");
    return;
  }
  try {
    const mermaid = await loadMermaid();
    if (!block.isConnected) return;
    const { svg } = await mermaid.render(nextRenderId(), source);
    if (!block.isConnected) return;
    host.innerHTML = svg;
    host.removeAttribute("data-mermaid-pending");
    host.removeAttribute("data-mermaid-error");
    selectMermaidTab(block, "diagram");
  } catch (err) {
    if (!block.isConnected) return;
    const message = err instanceof Error && err.message ? err.message : String(err);
    showMermaidError(block, host, message);
  }
}

/** Bind 代码/图形 tabs and draw any mermaid panes under root. */
export function enhanceMermaidBlocks(root: HTMLElement): void {
  const blocks = root.classList.contains("md-mermaid")
    ? [root]
    : Array.from(root.querySelectorAll(".md-mermaid"));
  for (const node of blocks) {
    if (!(node instanceof HTMLElement)) continue;
    if (node.dataset.mermaidBound !== "1") {
      node.dataset.mermaidBound = "1";
      bindTabs(node);
    }
    void renderDiagram(node);
  }
}
