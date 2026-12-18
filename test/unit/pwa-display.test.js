import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { flattenCssFileSync } from "../../scripts/css-entry.mjs";
import { buildManifest } from "../../scripts/pwa.mjs";
import { THEME_COLORS, THEMES } from "../../src/app/constants.js";
import { applyPwaDisplayAttrs } from "../../src/app/pwa-display-attrs.js";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

describe("applyPwaDisplayAttrs", () => {
  it("sets data-pwa for an installed window and clears data-wco when the overlay is off", () => {
    const { document } = new JSDOM("<!DOCTYPE html><html></html>").window;
    applyPwaDisplayAttrs(document.documentElement, {
      standalone: true,
      wcoVisible: false,
    });
    assert.equal(document.documentElement.hasAttribute("data-pwa"), true);
    assert.equal(document.documentElement.hasAttribute("data-wco"), false);
  });

  it("sets both data-pwa and data-wco when the overlay is visible", () => {
    const { document } = new JSDOM("<!DOCTYPE html><html></html>").window;
    applyPwaDisplayAttrs(document.documentElement, {
      standalone: true,
      wcoVisible: true,
    });
    assert.equal(document.documentElement.hasAttribute("data-pwa"), true);
    assert.equal(document.documentElement.hasAttribute("data-wco"), true);
  });

  it("clears both attributes in a normal browser tab", () => {
    const { document } = new JSDOM(
      "<!DOCTYPE html><html data-pwa data-wco></html>",
    ).window;
    applyPwaDisplayAttrs(document.documentElement, {
      standalone: false,
      wcoVisible: false,
    });
    assert.equal(document.documentElement.hasAttribute("data-pwa"), false);
    assert.equal(document.documentElement.hasAttribute("data-wco"), false);
  });
});

describe("PWA toolbar border CSS", () => {
  it("adds top+bottom borders for installed PWA with the system title bar", async () => {
    const css = flattenCssFileSync(path.join(root, "src/styles/styles.css"));
    assert.match(
      css,
      /html\[data-pwa\]:not\(\[data-wco\]\)\s*\.toolbar\s*\{[^}]*border-top:\s*1px solid var\(--chrome-border\)/s,
    );
    assert.match(
      css,
      /html\[data-pwa\]:not\(\[data-wco\]\)\s*\.toolbar\s*\{[^}]*border-bottom:\s*1px solid var\(--chrome-border\)/s,
    );
  });

  it("removes top+bottom borders when the button bar is in the title bar (WCO)", async () => {
    const css = flattenCssFileSync(path.join(root, "src/styles/styles.css"));
    assert.match(css, /html\[data-wco\]\s*\.toolbar\s*\{[^}]*border-top:\s*0/s);
    assert.match(
      css,
      /html\[data-wco\]\s*\.toolbar\s*\{[^}]*border-bottom:\s*0/s,
    );
  });

  it("makes titlebar toolbar buttons borderless icon chrome under WCO", async () => {
    const css = flattenCssFileSync(path.join(root, "src/styles/styles.css"));
    assert.match(
      css,
      /html\[data-wco\]\s*\.toolbar\s*\.btn:not\(\.btn-spin-border\),\s*html\[data-wco\]\s*\.toolbar\s*#share-btn/s,
    );
    assert.match(
      css,
      /html\[data-wco\]\s*\.toolbar\s*\.btn:not\(\.btn-spin-border\),[\s\S]*?\{[^}]*border-color:\s*transparent/s,
    );
    assert.match(
      css,
      /html\[data-wco\]\s*\.toolbar\s*\.btn:not\(\.btn-spin-border\),[\s\S]*?\{[^}]*background:\s*transparent/s,
    );
  });

  it("keeps the default browser toolbar border-bottom outside PWA selectors", async () => {
    const css = flattenCssFileSync(path.join(root, "src/styles/styles.css"));
    const toolbarBlock = css.match(/(?:^|\n)\.toolbar\s*\{[^}]+\}/);
    assert.ok(toolbarBlock, "expected a base .toolbar rule");
    assert.match(
      toolbarBlock[0],
      /border-bottom:\s*1px solid var\(--chrome-border\)/,
    );
    assert.doesNotMatch(toolbarBlock[0], /border-top:/);
  });

  it("insets the mermaid zoom dialog below the WCO titlebar", async () => {
    const css = flattenCssFileSync(path.join(root, "src/styles/styles.css"));
    const block = css.match(
      /html\[data-wco\]\s*\.mermaid-zoom-dialog\s*\{[^}]+\}/,
    );
    assert.ok(block, "expected html[data-wco] .mermaid-zoom-dialog rule");
    assert.match(
      block[0],
      /max-height:\s*calc\(100%\s*-\s*var\(--toolbar-h\)\s*-\s*1\.5rem\)/,
    );
    assert.match(
      block[0],
      /margin:\s*calc\(var\(--toolbar-h\)\s*\+\s*0\.75rem\)\s+auto\s+0\.75rem/,
    );
  });
});

describe("PWA manifest + theme-color", () => {
  it("opts into window-controls-overlay with a standalone fallback", () => {
    const m = JSON.parse(buildManifest());
    assert.deepEqual(m.display_override, ["window-controls-overlay"]);
    assert.equal(m.display, "standalone");
  });

  it("defines a theme-color for every theme (WCO chrome blend)", () => {
    for (const theme of THEMES) {
      assert.equal(typeof THEME_COLORS[theme], "string");
      assert.match(THEME_COLORS[theme], /^#[0-9a-fA-F]{6}$/);
    }
  });
});
