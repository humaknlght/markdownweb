import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Marked } from "marked";
import { abbrExtension, findAbbrDefStart } from "../../src/markdown/abbr.js";
import {
  defListExtension,
  findDefListStart,
} from "../../src/markdown/deflist.js";
import {
  findFootnoteDefStart,
  footnoteExtension,
} from "../../src/markdown/footnotes.js";
import { blockStartIndex } from "../../src/markdown/start-cache.js";

const normalize = (i) => (typeof i === "number" && i >= 0 ? i : -1);

/** The straightforward scan: CRLF sources bypass the index. */
const naiveDefStart = (src) =>
  // Its offsets count one character per line break either way.
  findDefListStart(src.replaceAll("\n", "\r\n"));

const filler = (n) =>
  Array.from({ length: n }, (_, i) => `Paragraph ${i}.`).join("\n\n");

/** `marked` parse whose three block `start` hooks rescan on every call. */
function naiveParse(src) {
  const m = new Marked();
  for (const [ext, find] of [
    [defListExtension(), naiveDefStart],
    [footnoteExtension(), findFootnoteDefStart],
    [abbrExtension(), findAbbrDefStart],
  ]) {
    ext.extensions[0].start = find;
    m.use(ext);
  }
  return m.parse(src);
}

function indexedParse(src) {
  const m = new Marked();
  m.use(defListExtension()).use(footnoteExtension()).use(abbrExtension());
  return m.parse(src);
}

/** Check an extension against a direct scan on every suffix. */
function assertSuffixes(ext, find, src) {
  const { start } = ext.extensions[0];
  ext.hooks.preprocess(src);
  for (let i = 1; i <= src.length; i++) {
    const suffix = src.slice(i);
    assert.equal(normalize(start(suffix)), normalize(find(suffix)), suffix);
  }
}

/** Same checks, entering each block the way marked's top-level lexer does. */
function assertRootSuffixes(ext, find, src) {
  const { start, tokenizer } = ext.extensions[0];
  const lexer = { tokens: [], inlineTokens: () => [], blockTokens: () => [] };
  ext.hooks.preprocess(src);
  for (let i = 0; i < src.length; i++) {
    if (tokenizer.call({ lexer }, src.slice(i), lexer.tokens)) continue;
    const suffix = src.slice(i + 1);
    assert.equal(normalize(start(suffix)), normalize(find(suffix)), suffix);
  }
}

describe("indexed block start scans", () => {
  it("matches direct scans on every suffix", () => {
    const pool = [
      "term",
      "",
      "  ",
      "#head",
      "x# head",
      "    indented",
      ">quote",
      "\tmore",
      ": def",
      "  : def",
      "*[HTML]: Markup",
      "x*[CSS]: Styles",
      "*[X]:",
      "[^1]: note",
      "x[^2]: note",
    ];
    let seed = 11;
    for (let d = 0; d < 60; d++) {
      const lines = Array.from({ length: 12 }, () => {
        seed = (seed * 48271) % 2147483647;
        return pool[seed % pool.length];
      });
      const src = lines.join("\n");
      for (const check of [assertSuffixes, assertRootSuffixes]) {
        check(defListExtension(), naiveDefStart, src);
        check(abbrExtension(), findAbbrDefStart, src);
        check(footnoteExtension(), findFootnoteDefStart, src);
      }
    }
  });

  it("renders the same HTML as direct scans", () => {
    const table = `| a | b |\n| - | - |\n${"| 1 | 2 |\n".repeat(300)}`;
    const docs = [
      `${filler(200)}\n\nTerm\n: Def\n\n${filler(200)}\n\nRef[^a] HTML\n*[HTML]: Markup\n\nOther\n\n: Later\n[^a]: note`,
      filler(50),
      "- item\n\n  Term\n  : Def\n\n> Quote\n> : Def\n> *[Q]: Quoted\n\n> [^q]: in quote\n\nQ[^q]",
      `${table}\nTerm\n: Def\n`,
      `${table}: odd def\n`,
      "Intro\nTerm\n: Def\n\nRef[^c]\n[^c]: crlf\n\npara\n*[Z]: Zed Z\n",
    ];
    for (const doc of docs) {
      assert.equal(indexedParse(doc), naiveParse(doc));
      assert.equal(indexedParse(doc.replaceAll("\n", "\r\n")), naiveParse(doc));
    }
  });

  it("builds one index per top-level source", () => {
    let builds = 0;
    const index = blockStartIndex({
      mayMatch: (s) => s.includes("!"),
      build: (s) => {
        builds++;
        return s.indexOf("!");
      },
      find: (at, shift) => (at >= shift ? at - shift : -1),
      fallback: () => -1,
    });
    const src = `${"ab\n".repeat(100)}!`;
    const lexer = { tokens: [] };
    index.reset(src);
    for (let i = 0; i < src.length - 1; i += 3) {
      index.enter(lexer, src.slice(i), lexer.tokens);
      assert.equal(index.find(src.slice(i + 1)), src.length - 2 - i);
    }
    assert.equal(builds, 1);
  });
});
