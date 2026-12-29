/**
 * Memoize a marked inline `start(src)` scan.
 *
 * Marked calls `start` on successive suffixes of the same inline source, so a
 * plain forward scan re-reads the rest of a paragraph on every text token.
 * When the new `src` is a suffix of a recent one, reuse that hit (shifted)
 * instead of rescanning.
 */

/** Nested inline parses (emphasis, link text) interleave with the outer one. */
const MAX_RECENT = 8;

/**
 * @param {(src: string, from: number, to: number) => number} find
 *   First match index in `[from, to)`, or -1.
 * @param {(src: string, prevSrc: string, shift: number) => number} [contextEnd]
 *   First index of `src` from which verdicts match those at `index + shift` in
 *   `prevSrc` (where `src === prevSrc.slice(shift)`).
 * @returns {(src: string) => number}
 */
export function suffixStartCache(find, contextEnd = () => 0) {
  /** @type {{ src: string, index: number }[]} */
  const recent = [];
  return (src) => {
    let index = -1;
    let hit = false;
    for (let k = 0; k < recent.length; k++) {
      const prev = recent[k];
      const shift = prev.src.length - src.length;
      // `slice` + `===` compares flat strings far faster than `endsWith` in V8.
      if (shift < 0 || prev.src.slice(shift) !== src) continue;
      const safe = Math.min(contextEnd(src, prev.src, shift), src.length);
      index = find(src, 0, safe);
      if (index === -1 && prev.index !== -1) {
        index =
          prev.index - shift >= safe
            ? prev.index - shift
            : find(src, safe, src.length);
      }
      recent.splice(k, 1);
      hit = true;
      break;
    }
    if (!hit) index = find(src, 0, src.length);
    recent.unshift({ src, index });
    if (recent.length > MAX_RECENT) recent.pop();
    return index;
  };
}

/** Outer document plus a few nested block sources (lists, quotes, footnotes). */
const MAX_BLOCK_SOURCES = 4;

/**
 * First index in sorted `values` whose value is >= `target`.
 * @param {number[]} values
 * @param {number} target
 */
export function lowerBound(values, target) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Index a marked block `start(src)` scan once per parse.
 *
 * Marked calls each block `start` with the rest of the document before every
 * paragraph, so rescanning there is quadratic. `build` collects the matches
 * for a whole source once; later suffixes of that source reuse the index.
 *
 * @template T
 * @param {{
 *   mayMatch: (src: string) => boolean,
 *   build: (src: string) => T,
 *   find: (index: T, shift: number, src: string) => number,
 *   fallback: (src: string) => number,
 * }} opts
 *   `mayMatch` is an unanchored probe: false means no match is possible, even
 *   after nested blocks strip their prefixes. `find` answers for `src`, the
 *   suffix of the indexed source at `shift`. Sources with `\r` use `fallback`.
 */
export function blockStartIndex({ mayMatch, build, find, fallback }) {
  /** @type {{ src: string, index: T }[]} */
  let entries = [];
  /** @type {{ src: string, index: T, lexer: object } | null} */
  let root = null;
  let rootStartLength = -1;
  let active = false;
  let enabled = true;

  return {
    get enabled() {
      return enabled;
    },
    /** @param {string} src Whole document, before lexing. */
    reset(src) {
      entries = [];
      root = null;
      rootStartLength = -1;
      active = true;
      enabled = mayMatch(String(src ?? ""));
    },
    release() {
      entries = [];
      root = null;
      rootStartLength = -1;
      active = false;
      enabled = true;
    },
    /**
     * Call from the extension's tokenizer, which sees the token list. The
     * lexer only ever drops a prefix of the document, so lookups inside that
     * top-level loop skip comparing the whole remaining text.
     * @param {{ tokens: unknown[] } | undefined} lexer
     * @param {string} src
     * @param {unknown[]} tokens
     */
    enter(lexer, src, tokens) {
      rootStartLength = -1;
      if (!enabled || !active || !lexer || tokens !== lexer.tokens) return;
      if (!root) root = { src, lexer, index: build(src) };
      if (root.lexer === lexer && src.length <= root.src.length) {
        rootStartLength = src.length - 1;
      }
    },
    /** @param {string} src */
    find(src) {
      if (!enabled) return -1;
      if (root && src.length === rootStartLength) {
        rootStartLength = -1;
        return find(root.index, root.src.length - src.length, src);
      }
      if (src.includes("\r")) return fallback(src);
      for (const entry of entries) {
        const shift = entry.src.length - src.length;
        if (shift < 0 || entry.src.slice(shift) !== src) continue;
        return find(entry.index, shift, src);
      }
      if (!mayMatch(src)) return -1;
      const entry = { src, index: build(src) };
      // Keep the longest (outermost) source pinned in front.
      entries.splice(
        entries.length && entries[0].src.length > src.length ? 1 : 0,
        0,
        entry,
      );
      if (entries.length > MAX_BLOCK_SOURCES) entries.pop();
      return find(entry.index, 0, src);
    },
  };
}

/**
 * Block start index for syntax decided by a single line.
 * @param {{
 *   mayMatch: (src: string) => boolean,
 *   candidates: RegExp,
 *   test: (line: string) => boolean,
 *   fallback: (src: string) => number,
 * }} opts `candidates` is a global regex that finds every possible match.
 */
export function lineStartIndex({ mayMatch, candidates, test, fallback }) {
  return blockStartIndex({
    mayMatch,
    fallback,
    build(src) {
      /** @type {number[]} */
      const offsets = [];
      candidates.lastIndex = 0;
      for (let m = candidates.exec(src); m; m = candidates.exec(src)) {
        const begin =
          m.index === 0 ? 0 : src.lastIndexOf("\n", m.index - 1) + 1;
        const nl = src.indexOf("\n", begin);
        if (test(src.slice(begin, nl === -1 ? undefined : nl))) {
          offsets.push(begin);
        }
        if (nl === -1) break;
        candidates.lastIndex = nl + 1;
      }
      return offsets;
    },
    find(offsets, shift, src) {
      if (shift > 0) {
        const nl = src.indexOf("\n");
        if (test(nl === -1 ? src : src.slice(0, nl))) return 0;
        if (nl === -1) return -1;
        const k = lowerBound(offsets, shift + nl + 1);
        return k < offsets.length ? offsets[k] - shift : -1;
      }
      return offsets.length ? offsets[0] : -1;
    },
  });
}
