import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

const html = readFileSync(
  new URL("../../src/index.html", import.meta.url),
  "utf8",
);
const { window: win } = new JSDOM(html, {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
globalThis.window = win;
globalThis.document = win.document;
globalThis.navigator ??= win.navigator;
globalThis.localStorage ??= win.localStorage;
globalThis.HTMLElement ??= win.HTMLElement;
globalThis.performance ??= win.performance;
globalThis.requestAnimationFrame ??= (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

const sandboxSrc = readFileSync(
  new URL("../../src/app/mermaid/sandbox.js", import.meta.url),
  "utf8",
);
const bootSrc = readFileSync(
  new URL("../../src/app/boot.js", import.meta.url),
  "utf8",
);
const layoutSrc = readFileSync(
  new URL("../../src/app/mermaid/render-layout.js", import.meta.url),
  "utf8",
);

const sandbox = await import("../../src/app/mermaid/sandbox.js");

describe("mermaid sandbox prewarm helpers", () => {
  it("boot schedules warmMermaidSandbox after ready", () => {
    assert.match(bootSrc, /warmMermaidSandbox\(\)/);
  });

  it("ensureSandboxFrame does not await rememberSandboxDocument", () => {
    const ensure = sandboxSrc.slice(
      sandboxSrc.indexOf("function ensureSandboxFrame"),
      sandboxSrc.indexOf("function startSandboxFrame"),
    );
    assert.match(ensure, /void rememberSandboxDocument\(url\)/);
    assert.doesNotMatch(ensure, /await rememberSandboxDocument/);
    assert.match(ensure, /const modulesPromise = loadSandboxModules\(\)/);
  });

  it("adopt pass yields between diagram batches", () => {
    assert.match(layoutSrc, /MERMAID_ADOPT_BATCH/);
    assert.match(layoutSrc, /yieldToPaint/);
    assert.match(layoutSrc, /mermaid-adopt/);
    // Finish each host before yielding so pending+SVG never paints together.
    assert.match(layoutSrc, /finishAdoptedMermaidHost/);
    const adoptLoop = layoutSrc.slice(
      layoutSrc.indexOf('markPerf("mermaid-adopt-start")'),
      layoutSrc.indexOf('markPerf("mermaid-adopt-end")'),
    );
    assert.ok(
      adoptLoop.indexOf("finishAdoptedMermaidHost") <
        adoptLoop.indexOf("yieldToPaint"),
    );
  });

  it("prewarmMermaidSandboxForSource ignores non-mermaid documents", () => {
    sandbox.prewarmMermaidSandboxForSource("# Hello\n\nNo diagrams.");
    assert.equal(document.getElementById("mermaid-sandbox-frame"), null);
  });

  it("warmMermaidSandbox schedules an idle callback", () => {
    /** @type {unknown[]} */
    const queued = [];
    const prevRic = globalThis.requestIdleCallback;
    globalThis.requestIdleCallback = (fn) => {
      queued.push(fn);
      return 1;
    };
    try {
      sandbox.warmMermaidSandbox();
      assert.equal(queued.length, 1);
      // Do not invoke — ensureSandboxFrame arms a long ready timeout in jsdom.
    } finally {
      if (prevRic) globalThis.requestIdleCallback = prevRic;
      else delete globalThis.requestIdleCallback;
    }
  });

  it("sandbox records User Timing marks for ready and render", () => {
    assert.match(sandboxSrc, /mermaid-sandbox-ready/);
    assert.match(sandboxSrc, /mermaid-sandbox-render/);
    assert.match(sandboxSrc, /action === "progress"/);
  });
});
