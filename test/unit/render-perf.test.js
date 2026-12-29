import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Marked } from "marked";
import { abbrExtension } from "../../src/markdown/abbr.js";
import { defListExtension } from "../../src/markdown/deflist.js";
import { footnoteExtension } from "../../src/markdown/footnotes.js";
import { parseMarkdown } from "../helpers/render.js";

/** Catch quadratic regressions (many seconds); keep loose under loaded pre-commit. */
const BUDGET_MS = 15_000;

/**
 * @param {string} source
 * @returns {{ html: string, ms: number }}
 */
function timeParse(source) {
  parseMarkdown("warm up :) ==x== H~2~O");
  const start = performance.now();
  const html = parseMarkdown(source);
  return { html, ms: performance.now() - start };
}

describe("large document render performance", () => {
  it("parses long prose paragraphs in linear time", () => {
    const sentence =
      "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do " +
      "eiusmod tempor incididunt ut labore et dolore magna aliqua. Visit " +
      "https://example.com/some/long/path?with=query for docs. ";
    const source = Array.from({ length: 60 }, () => sentence.repeat(80)).join(
      "\n\n",
    );
    const { html, ms } = timeParse(source);
    assert.match(html, /<p>Lorem ipsum/);
    assert.ok(ms < BUDGET_MS, `long paragraphs took ${ms.toFixed(0)}ms`);
  });

  it("parses long unbroken tokens without rescanning them", () => {
    const token = `data:${"ABCDoxyz0123:".repeat(4000)}`;
    const source = Array.from({ length: 10 }, () => token).join("\n\n");
    const { ms } = timeParse(source);
    assert.ok(ms < BUDGET_MS, `long tokens took ${ms.toFixed(0)}ms`);
  });

  it("parses paragraphs dense with emoji, mark, and sub/sup candidates", () => {
    const words = [
      "foo",
      "box",
      "o:)",
      ":wink:",
      "http://a.com/:)",
      "www.x.org/:-)",
      "==hi==",
      "::m::",
      "H~2~O",
      "x^2^",
      "~~s~~",
      "a:b",
      "cost:$5",
    ];
    let source = "";
    for (let p = 0; p < 40; p++) {
      let line = "";
      for (let w = 0; w < 600; w++) line += `${words[(p * 7 + w) % 13]} `;
      source += `${line}\n\n`;
    }
    const { html, ms } = timeParse(source);
    assert.match(html, /😇/);
    assert.match(html, /<mark>hi<\/mark>/);
    assert.match(html, /H<sub>2<\/sub>O/);
    assert.ok(ms < BUDGET_MS, `dense candidates took ${ms.toFixed(0)}ms`);
  });

  const paragraphs = (n, text) =>
    Array.from({ length: n }, (_, i) => `${text} ${i}`).join("\n\n");
  const tail =
    "\n\nRef[^0] ABBR\n\nTerm\n: Def\n\n*[ABBR]: Title\n\n[^0]: Last footnote\n";

  it("parses tens of thousands of short paragraphs in linear time", () => {
    // The second document keeps all three block scans enabled throughout.
    for (const source of [
      paragraphs(20_000, "Short paragraph"),
      paragraphs(20_000, "Note: paragraph") + tail,
    ]) {
      const { html, ms } = timeParse(source);
      assert.match(html, /19999<\/p>/);
      assert.ok(ms < BUDGET_MS, `many paragraphs took ${ms.toFixed(0)}ms`);
    }
  });

  it("scans past a long table in linear time", () => {
    const rows = Array.from({ length: 6_000 }, (_, i) => `| row ${i} |`);
    const source = `| a |\n| - |\n${rows.join("\n")}${tail}`;
    const { html, ms } = timeParse(source);
    assert.match(html, /<dt>Term<\/dt>/);
    assert.ok(ms < BUDGET_MS, `long table took ${ms.toFixed(0)}ms`);
  });

  it("bounds the text scanned by block extensions in a parse", () => {
    const source = `${paragraphs(300, "Quote para")}\n\n> one\n>\n> two\n\n- three${tail}`;
    const m = new Marked();
    const proto = String.prototype;
    const { split, slice } = proto;
    let scanned = 0;
    let calls = 0;
    let inside = false;
    const measure = (fn) =>
      function (...args) {
        const outer = inside;
        inside = true;
        calls++;
        try {
          return fn.apply(this, args);
        } finally {
          inside = outer;
        }
      };
    for (const ext of [
      defListExtension(),
      footnoteExtension(),
      abbrExtension(),
    ]) {
      const block = ext.extensions[0];
      block.start = measure(block.start);
      block.tokenizer = measure(block.tokenizer);
      m.use(ext);
    }
    proto.split = function (...args) {
      if (inside) scanned += this.length;
      return split.apply(this, args);
    };
    proto.slice = function (from, to) {
      const out = slice.call(this, from, to);
      if (inside) scanned += out.length;
      return out;
    };
    let html;
    try {
      html = m.parse(source);
    } finally {
      Object.assign(proto, { split, slice });
    }
    assert.match(html, /<dt>Term<\/dt>/);
    assert.ok(calls > 1_800, `only ${calls} block hook calls`);
    // Rescanning the remainder at each paragraph costs ~150x the source.
    assert.ok(
      scanned > 0 && scanned < 8 * source.length,
      `scanned ${scanned} chars for ${source.length}`,
    );
  });
});
