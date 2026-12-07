import { nameToEmoji } from "gemoji";
import { suffixStartCache } from "./start-cache.js";

/**
 * Emoticon → gemoji short name (markdown-it-emoji / common Markdown shortcuts).
 * Longer forms are matched first at runtime.
 * Bare `8)` / `8-)` are omitted — they false-positive on `(see step 8)`.
 */
const EMOTICON_NAMES = {
  ">:(": "angry",
  ">:-(": "angry",
  ':")': "blush",
  ':-")': "blush",
  "</3": "broken_heart",
  ":/": "confused",
  ":-/": "confused",
  ":\\": "confused",
  ":-\\": "confused",
  ":'(": "cry",
  ":'-(": "cry",
  ":,(": "cry",
  ":,-(": "cry",
  ":(": "frowning",
  ":-(": "frowning",
  "<3": "heart",
  "]:(": "imp",
  "]:-(": "imp",
  "o:)": "innocent",
  "O:)": "innocent",
  "o:-)": "innocent",
  "O:-)": "innocent",
  "0:)": "innocent",
  "0:-)": "innocent",
  ":')": "joy",
  ":'-)": "joy",
  ":,)": "joy",
  ":,-)": "joy",
  ":*)": "joy",
  ":-*)": "joy",
  ":*": "kissing_heart",
  ":-*": "kissing_heart",
  "x-)": "laughing",
  "X-)": "laughing",
  ":|": "neutral_face",
  ":-|": "neutral_face",
  ":o": "open_mouth",
  ":-o": "open_mouth",
  ":O": "open_mouth",
  ":-O": "open_mouth",
  ":@": "rage",
  ":-@": "rage",
  ":)": "slightly_smiling_face",
  ":-)": "slightly_smiling_face",
  "=]": "slightly_smiling_face",
  "=)": "slightly_smiling_face",
  ":D": "smiley",
  ":-D": "smiley",
  "=D": "smiley",
  ":P": "stuck_out_tongue",
  ":-P": "stuck_out_tongue",
  ":p": "stuck_out_tongue",
  ":-p": "stuck_out_tongue",
  ",:(": "sweat",
  ",:-(": "sweat",
  ",:)": "sweat_smile",
  ",:-)": "sweat_smile",
  ":s": "unamused",
  ":-S": "unamused",
  ":z": "unamused",
  ":-Z": "unamused",
  ":$": "unamused",
  ":-$": "unamused",
  ";)": "wink",
  ";-)": "wink",
};

const EMOTICONS = Object.keys(EMOTICON_NAMES)
  .map((raw) => ({
    raw,
    emoji: nameToEmoji[EMOTICON_NAMES[raw]],
  }))
  .filter((entry) => entry.emoji)
  .sort((a, b) => b.raw.length - a.raw.length);

/** ASCII char code → 1 when some emoticon starts with that character. */
const EMOTICON_STARTERS = new Uint8Array(128);
for (const entry of EMOTICONS) EMOTICON_STARTERS[entry.raw.charCodeAt(0)] = 1;

const SHORTCODE_RE = /^:([a-z0-9_+-]+):/;
const URL_SCHEME_RE = /[a-z][a-z0-9+.-]*:\/\//iy;
const WWW_RE = /www\./iy;

/** True at string edges or when `ch` is not a letter, digit, or underscore. */
function isEmoticonBoundaryChar(ch) {
  if (ch == null || ch === "") return true;
  const code = ch.charCodeAt(0);
  if (code < 128) {
    return !(
      (code >= 48 && code <= 57) ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      code === 95
    );
  }
  return !/[\p{L}\p{N}_]/u.test(ch);
}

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

/**
 * Emoticons only match when isolated from word characters on both sides
 * (start/end, whitespace, or punctuation) — so `C:\Users` and `cost:$5` stay plain.
 */
function hasEmoticonBoundaries(src, start, length) {
  const before = start > 0 ? src[start - 1] : null;
  const after = start + length < src.length ? src[start + length] : null;
  return isEmoticonBoundaryChar(before) && isEmoticonBoundaryChar(after);
}

/**
 * True when `index` sits inside a URL-like token (http(s)://…, www.…, or a
 * mid-parse remnant starting with :// after the scheme was already consumed).
 * Prevents `:/` in `http://` and emoticons in query/path from converting.
 */
function isInsideUrl(src, index) {
  let start = index;
  while (start > 0 && !isWhitespaceCode(src.charCodeAt(start - 1))) start--;
  // The prefixes contain no whitespace, so matching at `start` stays inside
  // the whitespace-delimited token.
  URL_SCHEME_RE.lastIndex = start;
  if (URL_SCHEME_RE.test(src)) return true;
  WWW_RE.lastIndex = start;
  if (WWW_RE.test(src)) return true;
  return src.startsWith("://", start);
}

/** Index of the first whitespace at or after `index` (or `src.length`). */
function tokenEnd(src, index) {
  let end = index;
  while (end < src.length && !isWhitespaceCode(src.charCodeAt(end))) end++;
  return end;
}

/**
 * Text before `src` can only change verdicts inside its first token: the left
 * boundary at index 0, and the URL check, whose token start is clamped to 0.
 * When `src` is cut from inside `prevSrc`'s first token and both see the same
 * URL verdict, only index 0 can differ.
 */
function emojiContextEnd(src, prevSrc, shift) {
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

/** First `:` in `[from, to)` without reading past `to`, or -1. */
function colonIndex(src, from, to) {
  if (to >= src.length) return src.indexOf(":", from);
  for (let i = from; i < to; i++) {
    if (src.charCodeAt(i) === 58) return i;
  }
  return -1;
}

function findShortcodeIndex(src, from = 0, to = src.length) {
  let i = colonIndex(src, from, to);
  while (i !== -1) {
    if (!isInsideUrl(src, i)) return i;
    // Every later colon in the same token shares its URL verdict.
    i = colonIndex(src, tokenEnd(src, i), to);
  }
  return -1;
}

function findEmoticonIndex(src, from = 0, to = src.length) {
  for (let i = from; i < to; i++) {
    const code = src.charCodeAt(i);
    if (code >= 128 || EMOTICON_STARTERS[code] === 0) continue;
    if (!isEmoticonBoundaryChar(i > 0 ? src[i - 1] : null)) continue;
    let matched = false;
    for (const entry of EMOTICONS) {
      if (!src.startsWith(entry.raw, i)) continue;
      if (!hasEmoticonBoundaries(src, i, entry.raw.length)) continue;
      matched = true;
      break;
    }
    if (!matched) continue;
    if (!isInsideUrl(src, i)) return i;
    i = tokenEnd(src, i);
  }
  return -1;
}

function matchEmoticon(src) {
  if (isInsideUrl(src, 0)) return null;
  for (const entry of EMOTICONS) {
    if (!src.startsWith(entry.raw)) continue;
    // Left boundary was enforced in start(); right varies by match length.
    if (!isEmoticonBoundaryChar(src[entry.raw.length] ?? null)) continue;
    return entry;
  }
  return null;
}

/** marked extension: `:wink:` shortcodes + `:-)`-style emoticons → Unicode emoji */
export function emojiExtension() {
  const findShortcodeStart = suffixStartCache(
    findShortcodeIndex,
    emojiContextEnd,
  );
  const findEmoticonStart = suffixStartCache(
    findEmoticonIndex,
    emojiContextEnd,
  );
  return {
    extensions: [
      {
        name: "emojiShortcode",
        level: "inline",
        start(src) {
          const index = findShortcodeStart(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src) {
          if (isInsideUrl(src, 0)) return;
          const match = SHORTCODE_RE.exec(src);
          if (!match) return;
          const emoji = nameToEmoji[match[1]];
          if (!emoji) return;
          return {
            type: "emojiShortcode",
            raw: match[0],
            name: match[1],
            emoji,
          };
        },
        renderer(token) {
          return token.emoji;
        },
      },
      {
        name: "emojiEmoticon",
        level: "inline",
        start(src) {
          const index = findEmoticonStart(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src) {
          const entry = matchEmoticon(src);
          if (!entry) return;
          return {
            type: "emojiEmoticon",
            raw: entry.raw,
            emoji: entry.emoji,
          };
        },
        renderer(token) {
          return token.emoji;
        },
      },
    ],
  };
}
