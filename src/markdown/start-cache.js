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
