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

const {
  isPreviewScrollKey,
  markEditorLeads,
  markPreviewUserScroll,
  previewUserScrolledRecently,
} = await import("../../src/app/sync-scroll.js");
const { state } = await import("../../src/app/state.js");

describe("sync-scroll leader", () => {
  it("starts with the editor leading and no recent preview scroll", () => {
    assert.equal(state.syncScrollLeader, "editor");
    assert.equal(previewUserScrolledRecently(), false);
  });

  it("preview input leads and counts as a user scroll briefly", () => {
    state.previewScrollAnchor = { el: null, offset: 0 };
    markPreviewUserScroll();
    assert.equal(state.syncScrollLeader, "preview");
    assert.equal(state.previewScrollAnchor, null);
    const at = state.previewUserScrollAt;
    assert.equal(previewUserScrolledRecently(at + 100), true);
    assert.equal(previewUserScrolledRecently(at + 1000), false);
  });

  it("a held pointer (scrollbar drag) keeps counting as a user scroll", () => {
    markPreviewUserScroll();
    state.previewPointerHeld = true;
    assert.equal(
      previewUserScrolledRecently(state.previewUserScrollAt + 5000),
      true,
    );
    state.previewPointerHeld = false;
  });

  it("editor activity takes the lead back and drops the preview anchor", () => {
    markPreviewUserScroll();
    state.previewScrollAnchor = { el: null, offset: 0 };
    markEditorLeads();
    assert.equal(state.syncScrollLeader, "editor");
    assert.equal(state.previewScrollAnchor, null);
  });

  it("recognizes scroll keys only", () => {
    for (const key of ["PageDown", "PageUp", "ArrowDown", " ", "End"]) {
      assert.equal(isPreviewScrollKey({ key }), true, key);
    }
    for (const key of ["a", "Enter", "ArrowLeft"]) {
      assert.equal(isPreviewScrollKey({ key }), false, key);
    }
  });
});
