/**
 * marked extension: ASCII arrows in prose → Unicode arrows.
 *
 * ->  →  →
 * <-  →  ←
 *
 * Longer sequences (`-->`, `<--`, `<->`) stay as typed so a partial
 * replacement cannot turn them into `-→`, `←-`, or `←>`. Code spans,
 * fenced code, and URL-like tokens are left alone.
 */

import { suffixStartCache } from "./start-cache.js";

const URL_SCHEME_RE = /[a-z][a-z0-9+.-]*:\/\//iy;
const WWW_RE = /www\./iy;

/** Same set as the regex `\s`. */
function isWhitespaceCode(code) {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  if (code < 160) return false;
  return (
    code === 160 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/** Index of the first whitespace at or after `index` (or `src.length`). */
function tokenEnd(src, index) {
  let end = index;
  while (end < src.length && !isWhitespaceCode(src.charCodeAt(end))) end++;
  return end;
}

/**
 * True when `index` sits inside a URL-like token (http(s)://…, www.…, or a
 * mid-parse remnant starting with :// after the scheme was already consumed).
 */
function isInsideUrl(src, index) {
  let start = index;
  while (start > 0 && !isWhitespaceCode(src.charCodeAt(start - 1))) start--;
  URL_SCHEME_RE.lastIndex = start;
  if (URL_SCHEME_RE.test(src)) return true;
  WWW_RE.lastIndex = start;
  if (WWW_RE.test(src)) return true;
  return src.startsWith("://", start);
}

/**
 * Text before `src` can only change verdicts inside its first token: the URL
 * check, whose token start is clamped to 0. When `src` is cut from inside
 * `prevSrc`'s first token and both see the same URL verdict, only index 0
 * can differ.
 */
function arrowContextEnd(src, prevSrc, shift) {
  let sameToken = true;
  for (let k = 0; k < shift; k++) {
    if (isWhitespaceCode(prevSrc.charCodeAt(k))) {
      sameToken = false;
      break;
    }
  }
  if (sameToken && isInsideUrl(prevSrc, 0) === isInsideUrl(src, 0)) return 1;
  return tokenEnd(src, 0);
}

/**
 * @param {string} src
 * @param {number} i
 * @returns {{ raw: string, text: string } | null}
 */
function matchArrowAt(src, i) {
  if (
    src.startsWith("-->", i) ||
    src.startsWith("<--", i) ||
    src.startsWith("<->", i)
  ) {
    const raw = src.slice(i, i + 3);
    return { raw, text: raw };
  }
  if (src.startsWith("->", i)) return { raw: "->", text: "→" };
  if (src.startsWith("<-", i)) return { raw: "<-", text: "←" };
  return null;
}

/**
 * @param {string} src
 * @param {number} [from]
 * @param {number} [to]
 * @returns {number}
 */
function findArrowIndex(src, from = 0, to = src.length) {
  for (let i = from; i < to; i++) {
    const ch = src[i];
    if (ch !== "-" && ch !== "<") continue;
    if (!matchArrowAt(src, i)) continue;
    if (!isInsideUrl(src, i)) return i;
    i = tokenEnd(src, i) - 1;
  }
  return -1;
}

function escapeLiteral(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** marked extension: `->` → `→`, `<-` → `←` */
export function arrowExtension() {
  const findArrowStart = suffixStartCache(findArrowIndex, arrowContextEnd);
  return {
    extensions: [
      {
        name: "arrow",
        level: "inline",
        start(src) {
          const index = findArrowStart(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src) {
          if (isInsideUrl(src, 0)) return;
          const match = matchArrowAt(src, 0);
          if (!match) return;
          return {
            type: "arrow",
            raw: match.raw,
            text: match.text,
          };
        },
        renderer(token) {
          return token.text === token.raw
            ? escapeLiteral(token.text)
            : token.text;
        },
      },
    ],
  };
}
