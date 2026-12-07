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
globalThis.getComputedStyle ??= win.getComputedStyle.bind(win);
globalThis.CSSStyleSheet ??= class {
  replaceSync() {}
};
/** @type {unknown[]} */
const adopted = [];
// jsdom type-checks the real setter and rejects a fake sheet.
Object.defineProperty(win.document, "adoptedStyleSheets", {
  configurable: true,
  get: () => adopted,
  set: (next) => {
    adopted.length = 0;
    adopted.push(...next);
  },
});

const { invalidateScrollAnchors, measureEditorLineTops } = await import(
  "../../src/app/sync-scroll.js"
);
const { editor, state } = await import("../../src/app/state.js");

describe("editor line tops cache", () => {
  it("survives scroll-anchor invalidation while the editor text is unchanged", () => {
    editor.value = "a\nb\nc";
    const first = measureEditorLineTops();
    assert.equal(first.length, 3);

    invalidateScrollAnchors();
    assert.equal(state.editorLineTops, null);
    assert.equal(measureEditorLineTops(), first, "reuses the measured rows");
  });

  it("re-measures when the editor text changes", () => {
    editor.value = "a\nb";
    const first = measureEditorLineTops();
    editor.value = "a\nb\nc\nd";
    const next = measureEditorLineTops();
    assert.notEqual(next, first);
    assert.equal(next.length, 4);
  });
});
