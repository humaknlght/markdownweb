/**
 * marked extension: PHP Markdown Extra abbreviations.
 *
 * *[HTML]: Hyper Text Markup Language
 *
 * The HTML specification…
 * → The <abbr title="Hyper Text Markup Language">HTML</abbr> specification…
 */

import { escapeHtml } from "./markdown-utils.js";
import { lineStartIndex } from "./start-cache.js";

/** @type {Map<string, string>} */
let abbrs = new Map();

const DEF_RE = /^\*\[([^\]]+)\]:\s+(.+?)(?:\r?\n|$)/;

/**
 * Parse one abbreviation definition at the start of `src`.
 * @param {string} src
 * @returns {{ raw: string, abbr: string, title: string }|null}
 */
export function parseAbbrDef(src) {
  const match = src.match(DEF_RE);
  if (!match) return null;
  return {
    raw: match[0],
    abbr: match[1],
    title: match[2].trim(),
  };
}

// Unanchored: DEF_RE can span lines, and nested blocks strip line prefixes.
const DEF_PROBE_RE = /\*\[[^\]]+\]:/;

/** @param {string} line */
function isAbbrDefLine(line) {
  return DEF_RE.test(`${line}\n`) || /^\*\[[^\]]+\]:\s+\S/.test(line);
}

/**
 * @param {string} src
 */
export function findAbbrDefStart(src) {
  const lines = src.split(/\r?\n/);
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    if (isAbbrDefLine(lines[i])) {
      return offset;
    }
    offset += lines[i].length;
    if (i < lines.length - 1) offset += 1;
  }
  return -1;
}

/**
 * Apply collected abbreviations to text segments outside HTML tags.
 * Skips content inside code, pre, kbd, samp, and existing abbr elements.
 * @param {string} html
 * @param {Map<string, string>} map
 */
export function applyAbbreviations(html, map = abbrs) {
  if (!map.size) return html;

  const entries = [...map.entries()].sort((a, b) => b[0].length - a[0].length);
  const patterns = entries.map(([abbr, title]) => ({
    abbr,
    title,
    re: new RegExp(`\\b${escapeRegExp(abbr)}\\b`, "g"),
  }));

  let skipDepth = 0;
  return html.replace(/(<[^>]+>)|([^<]+)/g, (_whole, tag, text) => {
    if (tag) {
      if (/^<\/(?:code|pre|kbd|samp|abbr)\b/i.test(tag)) {
        skipDepth = Math.max(0, skipDepth - 1);
      } else if (
        /^<(?:code|pre|kbd|samp|abbr)\b/i.test(tag) &&
        !/\/>$/.test(tag)
      ) {
        skipDepth += 1;
      }
      return tag;
    }
    if (skipDepth > 0) return text;

    let out = text;
    for (const { re, abbr, title } of patterns) {
      re.lastIndex = 0;
      out = out.replace(
        re,
        `<abbr title="${escapeHtml(title)}">${escapeHtml(abbr)}</abbr>`,
      );
    }
    return out;
  });
}

/**
 * @param {string} value
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** marked extension: `*[ABBR]: title` → `<abbr title>` on matching words */
export function abbrExtension() {
  const defStarts = lineStartIndex({
    mayMatch: (src) => DEF_PROBE_RE.test(src),
    candidates: /\*\[[^\]]+\]:/g,
    test: isAbbrDefLine,
    fallback: findAbbrDefStart,
  });
  return {
    hooks: {
      preprocess(src) {
        abbrs = new Map();
        defStarts.reset(src);
        return src;
      },
      postprocess(html) {
        defStarts.release();
        return applyAbbreviations(html, abbrs);
      },
    },
    extensions: [
      {
        name: "abbrDef",
        level: "block",
        start(src) {
          const index = defStarts.find(src);
          return index === -1 ? undefined : index;
        },
        tokenizer(src, tokens) {
          if (!defStarts.enabled) return;
          defStarts.enter(this.lexer, src, tokens);
          const parsed = parseAbbrDef(src);
          if (!parsed) return;
          if (!abbrs.has(parsed.abbr)) {
            abbrs.set(parsed.abbr, parsed.title);
          }
          return {
            type: "abbrDef",
            raw: parsed.raw,
            abbr: parsed.abbr,
            title: parsed.title,
          };
        },
        renderer() {
          return "";
        },
      },
    ],
  };
}

/** Abbreviations collected so far by the current parse. */
export function getAbbreviations() {
  return abbrs;
}

/** Use the whole document's abbreviations for a partial parse. */
export function setAbbreviations(map) {
  abbrs = new Map(map);
}

/** Reset parse state (tests). */
export function resetAbbrState() {
  abbrs = new Map();
}
