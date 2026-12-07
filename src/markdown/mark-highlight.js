/**
 * marked extension: highlight / mark spans.
 *
 * ==highlighted==  (Pandoc / markdown-it-mark)
 * ::highlighted::  (alternate Markdown Guide form)
 */

import { suffixStartCache } from "./start-cache.js";

/**
 * @param {string} src
 * @param {string} delim
 * @param {number} [from]
 * @param {number} [to]
 * @returns {number} index of a valid open delimiter in `[from, to)`, or -1
 */
function findDelim(src, delim, from = 0, to = src.length) {
  if (from >= to) return -1;
  const d0 = delim[0];
  const len = delim.length;
  for (
    let i = src.indexOf(delim, from);
    i !== -1 && i < to;
    i = src.indexOf(delim, i + 1)
  ) {
    // Don't treat a run of 3+ as an opener (`===`, `:::`).
    if (src[i + len] === d0) continue;
    const close = src.indexOf(delim, i + len);
    // Any later opener would need a closer past this point too.
    if (close === -1) return -1;
    if (src[close + len] === d0) continue;
    if (close === i + len) continue;
    if (/\s/.test(src[i + len]) || /\s/.test(src[close - 1])) continue;
    return i;
  }
  return -1;
}

/**
 * @param {string} src
 * @param {string} delim
 * @param {string} type
 */
function tokenizeDelim(src, delim, type) {
  if (!src.startsWith(delim)) return;
  if (src[delim.length] === delim[0]) return;
  const close = src.indexOf(delim, delim.length);
  if (close === -1) return;
  if (src[close + delim.length] === delim[0]) return;
  const text = src.slice(delim.length, close);
  if (!text || /^\s/.test(text) || /\s$/.test(text)) return;
  return {
    type,
    raw: src.slice(0, close + delim.length),
    text,
    tokens: this.lexer.inlineTokens(text),
  };
}

/** marked extension: `==text==` / `::text::` → `<mark>` */
export function markHighlightExtension() {
  const findEquals = suffixStartCache((src, from, to) =>
    findDelim(src, "==", from, to),
  );
  const findColons = suffixStartCache((src, from, to) =>
    findDelim(src, "::", from, to),
  );
  return {
    extensions: [
      {
        name: "markEquals",
        level: "inline",
        start(src) {
          const index = findEquals(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src) {
          return tokenizeDelim.call(this, src, "==", "markEquals");
        },
        renderer(token) {
          return `<mark>${this.parser.parseInline(token.tokens)}</mark>`;
        },
      },
      {
        name: "markColons",
        level: "inline",
        start(src) {
          const index = findColons(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src) {
          return tokenizeDelim.call(this, src, "::", "markColons");
        },
        renderer(token) {
          return `<mark>${this.parser.parseInline(token.tokens)}</mark>`;
        },
      },
    ],
  };
}
