import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";

const html = readFileSync(
  new URL("../../src/index.html", import.meta.url),
  "utf8",
);
const { window: win } = new JSDOM(html, { url: "http://localhost/" });
win.HTMLCanvasElement.prototype.getContext = () => null;
globalThis.window = win;
globalThis.document = win.document;
globalThis.navigator ??= win.navigator;
globalThis.localStorage ??= win.localStorage;
globalThis.HTMLElement ??= win.HTMLElement;
globalThis.getComputedStyle ??= win.getComputedStyle.bind(win);
let dynamicCss = "";
globalThis.CSSStyleSheet ??= class {
  replaceSync(css) {
    dynamicCss = css;
  }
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

const {
  gutterDigitCount,
  refreshEditorGutters,
  sourceLineCount,
  syncEditorGutterScroll,
} = await import("../../src/app/editor-gutter.js");
const { EDITOR_GUTTER_FULL_MAX } = await import("../../src/app/constants.js");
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

describe("editor gutter for very large documents", () => {
  const row = `${"x".repeat(9_999)}\n`;
  const lines = Math.ceil(EDITOR_GUTTER_FULL_MAX / row.length) + 50;
  const large = row.repeat(lines - 1);
  const root = win.document.documentElement;
  const gutter = editorGutterInner.parentElement;
  const numbers = () =>
    editorGutterInner.textContent.split("\n").map((n) => Number(n));
  const transform = () =>
    Number(
      /#editor-gutter-inner\{transform:translateY\(([-\d.]+)px/.exec(
        dynamicCss,
      )[1],
    );

  it("hides the gutter while wrap is on", () => {
    root.dataset.lineWrap = "on";
    editor.value = large;
    refreshEditorGutters();
    assert.equal(gutter.hidden, true);
    assert.equal(editorGutterInner.childElementCount, 0);
    assert.equal(editor.dataset.noGutter, "1");
  });

  it("draws only nearby rows while wrap is off", () => {
    root.dataset.lineWrap = "off";
    editor.value = large;
    Object.defineProperty(editor, "clientHeight", {
      configurable: true,
      value: 400,
    });
    editor.scrollTop = 0;
    refreshEditorGutters();
    assert.equal(gutter.hidden, false);
    assert.equal(editor.dataset.noGutter, undefined);
    assert.equal(numbers()[0], 1);
    assert.ok(numbers().length < 60);
    assert.equal(transform(), 0);

    editor.scrollTop = 2170;
    syncEditorGutterScroll();
    const [first] = numbers();
    assert.ok(first > 90 && first <= 101, `first visible row ${first}`);
    const pitch = 21.7;
    assert.ok(Math.abs(transform() - ((first - 1) * pitch - 2170)) < 0.01);

    editor.scrollTop = 1e6;
    syncEditorGutterScroll();
    assert.equal(numbers().at(-1), lines);

    editor.value = `${large}\nmore`;
    refreshEditorGutters();
    assert.equal(numbers().at(-1), lines + 1);
    delete editor.clientHeight;
  });

  it("keeps full rows during a comparison", () => {
    const wrap = win.document.getElementById("ai-proof-editor-wrap");
    win.document.body.dataset.aiProofPreview = "1";
    wrap.hidden = false;
    editor.value = large;
    refreshEditorGutters();
    assert.equal(
      editorGutterInner.querySelectorAll(".editor-gutter-num").length,
      lines,
    );
    delete win.document.body.dataset.aiProofPreview;
    wrap.hidden = true;
    refreshEditorGutters();
    assert.equal(editorGutterInner.childElementCount, 1);
  });

  it("restores the full gutter for a smaller document", () => {
    for (const wrapMode of ["on", "off"]) {
      root.dataset.lineWrap = wrapMode;
      editor.scrollTop = 5;
      editor.value = "alpha\nbeta";
      refreshEditorGutters();
      editor.value = large;
      refreshEditorGutters();
      editor.value = "alpha\nbeta";
      refreshEditorGutters();
      assert.equal(gutter.hidden, false);
      assert.equal(editor.dataset.noGutter, undefined);
      const nums = [
        ...editorGutterInner.querySelectorAll(".editor-gutter-num"),
      ].map((el) => el.textContent);
      assert.deepEqual(nums, ["1", "2"]);
      assert.equal(transform(), -5);
    }
    delete root.dataset.lineWrap;
    editor.scrollTop = 0;
  });
});
