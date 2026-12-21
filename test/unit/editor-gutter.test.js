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
Object.defineProperty(win.document, "adoptedStyleSheets", {
  configurable: true,
  get: () => adopted,
  set: (next) => {
    adopted.length = 0;
    adopted.push(...next);
  },
});

const { gutterDigitCount, refreshEditorGutters, sourceLineCount } =
  await import("../../src/app/editor-gutter.js");
const { editor, editorGutterInner } = await import("../../src/app/state.js");

describe("editor line-number gutter", () => {
  it("counts source lines including a trailing empty line", () => {
    assert.equal(sourceLineCount(""), 1);
    assert.equal(sourceLineCount("one"), 1);
    assert.equal(sourceLineCount("one\n"), 2);
    assert.equal(sourceLineCount("one\ntwo\nthree"), 3);
  });

  it("uses at least two digits and grows with the line count", () => {
    assert.equal(gutterDigitCount(1), 2);
    assert.equal(gutterDigitCount(99), 2);
    assert.equal(gutterDigitCount(100), 3);
  });

  it("renders a number for each editor source line", () => {
    editor.value = "alpha\nbeta\n";
    refreshEditorGutters();
    const nums = [
      ...editorGutterInner.querySelectorAll(".editor-gutter-num"),
    ].map((el) => el.textContent);
    assert.deepEqual(nums, ["1", "2", "3"]);
  });
});
