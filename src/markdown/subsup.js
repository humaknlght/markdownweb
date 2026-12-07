/**
 * marked extension: Pandoc-style subscript and superscript.
 *
 * H~2~O   → H<sub>2</sub>O
 * X^2^    → X<sup>2</sup>
 *
 * Single-tilde subscript only matches when the content has no whitespace, so
 * GFM `~~strike~~` and spaced `~strike through~` stay strikethrough. Bare
 * `~word~` (no spaces) becomes subscript — the usual tradeoff vs GFM's
 * single-tilde strikethrough.
 */

import { suffixStartCache } from "./start-cache.js";

/**
 * @param {string} src
 * @param {string} ch
 * @param {number} [from]
 * @param {number} [to]
 * @returns {number} index of a valid opener in `[from, to)`, or -1
 */
function findWrapped(src, ch, from = 0, to = src.length) {
  if (from >= to) return -1;
  let i = src.indexOf(ch, from);
  while (i !== -1 && i < to) {
    const next = src.indexOf(ch, i + 1);
    // No later marker means no later opener can close either.
    if (next === -1) return -1;
    // Leave doubled markers to GFM strikethrough / other syntax.
    if (
      next !== i + 1 &&
      src[next + 1] !== ch &&
      !/\s/.test(src.slice(i + 1, next))
    ) {
      return i;
    }
    i = next;
  }
  return -1;
}

/**
 * @param {string} src
 * @param {string} ch
 * @param {string} type
 */
function tokenizeWrapped(src, ch, type) {
  if (src[0] !== ch || src[1] === ch) return;
  const close = src.indexOf(ch, 1);
  if (close <= 1) return;
  if (src[close + 1] === ch) return;
  const text = src.slice(1, close);
  if (!text || /[\s]/.test(text)) return;
  return {
    type,
    raw: src.slice(0, close + 1),
    text,
    tokens: this.lexer.inlineTokens(text),
  };
}

/** marked extension: `~sub~` → `<sub>`, `^sup^` → `<sup>` */
export function subSupExtension() {
  const findSub = suffixStartCache((src, from, to) =>
    findWrapped(src, "~", from, to),
  );
  const findSup = suffixStartCache((src, from, to) =>
    findWrapped(src, "^", from, to),
  );
  return {
    extensions: [
      {
        name: "subscript",
        level: "inline",
        start(src) {
          const index = findSub(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src) {
          return tokenizeWrapped.call(this, src, "~", "subscript");
        },
        renderer(token) {
          return `<sub>${this.parser.parseInline(token.tokens)}</sub>`;
        },
      },
      {
        name: "superscript",
        level: "inline",
        start(src) {
          const index = findSup(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src) {
          return tokenizeWrapped.call(this, src, "^", "superscript");
        },
        renderer(token) {
          return `<sup>${this.parser.parseInline(token.tokens)}</sup>`;
        },
      },
    ],
  };
}
