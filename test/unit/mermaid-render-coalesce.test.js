import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

const html = readFileSync(
  new URL("../../src/index.html", import.meta.url),
  "utf8",
);
const { window: win } = new JSDOM(html, { url: "http://localhost/" });
globalThis.window = win;
globalThis.document = win.document;
globalThis.navigator ??= win.navigator;
globalThis.localStorage ??= win.localStorage;
globalThis.HTMLElement ??= win.HTMLElement;
globalThis.requestAnimationFrame ??= (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

const { hooks } = await import("../../src/app/hooks.js");
const { setPreviewElement, state, mermaidSources } = await import(
  "../../src/app/state.js"
);
const { renderMermaidDiagrams } = await import(
  "../../src/app/mermaid/render-layout.js"
);

const SVG_NS = "http://www.w3.org/2000/svg";

function stubHooks() {
  /** @type {{ source: string }[][]} */
  const calls = [];
  /** @type {(() => void)[]} */
  const releases = [];
  hooks.rememberMermaidSource = (el) => {
    if (!mermaidSources.has(el)) mermaidSources.set(el, el.textContent ?? "");
  };
  hooks.mermaidNodeIsVisible = () => true;
  hooks.mermaidHostWideEnough = () => true;
  hooks.mermaidNeedsSketch = () => false;
  hooks.ensureMermaidZoomControls = () => {};
  hooks.mermaidReuseKey = (src) => src;
  hooks.renderMermaidInSandbox = (items) => {
    calls.push(items);
    return new Promise((resolve) => {
      releases.push(() =>
        resolve(items.map(() => ({ svg: "<svg></svg>", scopeId: "" }))),
      );
    });
  };
  hooks.adoptSandboxMermaidSvg = (_result, doc) => {
    const svg = doc.createElementNS(SVG_NS, "svg");
    svg.appendChild(doc.createElementNS(SVG_NS, "rect"));
    return svg;
  };
  return { calls, releases };
}

describe("renderMermaidDiagrams coalescing", () => {
  it("sends one sandbox request for concurrent passes in the same generation", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<div class="mermaid">gantt\n  title T</div>';
    document.body.appendChild(root);
    setPreviewElement(root);
    const { calls, releases } = stubHooks();

    const first = renderMermaidDiagrams();
    const second = renderMermaidDiagrams();
    const third = renderMermaidDiagrams();
    assert.equal(second, third, "later callers share one follow-up pass");

    // Let the first pass reach the sandbox call.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 1);
    releases.shift()?.();
    await Promise.all([first, second, third]);

    assert.equal(calls.length, 1, "follow-up pass finds nothing pending");
    const host = root.querySelector(".mermaid");
    assert.equal(host?.hasAttribute("data-pending"), false);
    assert.ok(host?.querySelector(":scope > svg"));
    root.remove();
  });

  it("starts a fresh pass after the generation changes", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<div class="mermaid">gantt\n  title U</div>';
    document.body.appendChild(root);
    setPreviewElement(root);
    const { calls, releases } = stubHooks();

    const first = renderMermaidDiagrams();
    await new Promise((resolve) => setTimeout(resolve, 0));
    state.mermaidGen += 1;
    const second = renderMermaidDiagrams();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(calls.length, 2);
    for (const release of releases) release();
    await Promise.all([first, second]);
    root.remove();
  });
});
