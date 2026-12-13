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

const { editor } = await import("../../src/app/state.js");
const { isSlideNavTypingOrControl } = await import(
  "../../src/app/view-present.js"
);

describe("isSlideNavTypingOrControl", () => {
  it("blocks all slide keys in the editor", () => {
    assert.equal(isSlideNavTypingOrControl(editor, "ArrowRight"), true);
    assert.equal(isSlideNavTypingOrControl(editor, " "), true);
  });

  it("allows arrows on a focused toolbar button but keeps Space", () => {
    const btn = document.getElementById("view-mode-main-btn");
    assert.ok(btn);
    assert.equal(isSlideNavTypingOrControl(btn, "ArrowRight"), false);
    assert.equal(isSlideNavTypingOrControl(btn, "ArrowLeft"), false);
    assert.equal(isSlideNavTypingOrControl(btn, " "), true);
  });

  it("blocks arrows on menu items and the splitter", () => {
    const item = document.createElement("button");
    item.setAttribute("role", "menuitem");
    document.body.appendChild(item);
    assert.equal(isSlideNavTypingOrControl(item, "ArrowRight"), true);

    const split = document.createElement("div");
    split.className = "splitter";
    const handle = document.createElement("span");
    split.appendChild(handle);
    document.body.appendChild(split);
    assert.equal(isSlideNavTypingOrControl(handle, "ArrowLeft"), true);

    item.remove();
    split.remove();
  });

  it("does not block body / null", () => {
    assert.equal(isSlideNavTypingOrControl(document.body, "ArrowRight"), false);
    assert.equal(isSlideNavTypingOrControl(null, "ArrowRight"), false);
  });
});
