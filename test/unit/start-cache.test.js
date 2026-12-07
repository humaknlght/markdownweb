import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { suffixStartCache } from "../../src/markdown/start-cache.js";

/** First `!` in `[from, to)`. */
function findBang(src, from, to) {
  const i = src.indexOf("!", from);
  return i !== -1 && i < to ? i : -1;
}

/** Counts how much text `find` was asked to scan. */
function countingFind(find) {
  const counter = { scanned: 0 };
  const wrapped = (src, from, to) => {
    counter.scanned += to - from;
    return find(src, from, to);
  };
  return { wrapped, counter };
}

describe("suffixStartCache", () => {
  it("matches an uncached scan across successive suffixes", () => {
    const src = "ab!cd!ef  gh!";
    const start = suffixStartCache(findBang);
    for (let i = 0; i <= src.length; i++) {
      const suffix = src.slice(i);
      assert.equal(start(suffix), findBang(suffix, 0, suffix.length), suffix);
    }
  });

  it("reuses the previous hit instead of rescanning", () => {
    const src = `${"x".repeat(1000)}!`;
    const { wrapped, counter } = countingFind(findBang);
    const start = suffixStartCache(wrapped);
    assert.equal(start(src), 1000);
    counter.scanned = 0;
    assert.equal(start(src.slice(10)), 990);
    assert.equal(counter.scanned, 0);
  });

  it("remembers a miss for later suffixes", () => {
    const src = "y".repeat(1000);
    const { wrapped, counter } = countingFind(findBang);
    const start = suffixStartCache(wrapped);
    assert.equal(start(src), -1);
    counter.scanned = 0;
    assert.equal(start(src.slice(500)), -1);
    assert.equal(counter.scanned, 0);
  });

  it("rescans when the new source is not a suffix", () => {
    const start = suffixStartCache(findBang);
    assert.equal(start("abc!"), 3);
    assert.equal(start("!zz"), 0);
    assert.equal(start("bc"), -1);
  });

  it("rescans the context-sensitive prefix directly", () => {
    // Verdict depends on the char before: `!` only counts after a space or at
    // the start, so the first char of each suffix needs a fresh look.
    const find = (src, from, to) => {
      for (let i = from; i < to; i++) {
        if (src[i] === "!" && (i === 0 || src[i - 1] === " ")) return i;
      }
      return -1;
    };
    const src = "a!b !c";
    const start = suffixStartCache(find, (s) => Math.min(1, s.length));
    for (let i = 0; i <= src.length; i++) {
      const suffix = src.slice(i);
      assert.equal(start(suffix), find(suffix, 0, suffix.length), suffix);
    }
  });
});
