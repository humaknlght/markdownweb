import {
  FLAT_POSTURE_MQ,
  FOLD_BOOK_MQ,
  FOLD_LAPTOP_MQ,
  FOLD_POSTURE_MQ,
} from "./constants.js";

/**
 * @param {string} query
 * @param {(query: string) => { matches: boolean }} [matchMedia]
 */
export function mediaMatches(query, matchMedia = defaultMatchMedia) {
  try {
    return Boolean(matchMedia(query)?.matches);
  } catch {
    return false;
  }
}

function defaultMatchMedia(query) {
  return globalThis.matchMedia?.(query) ?? { matches: false };
}

/**
 * Folded / spanning axis, or null when the viewport is a single flat segment.
 * Viewport segments decide left/right vs top/bottom. When the posture API is
 * present, a continuous (flat) posture keeps the normal wide/narrow layout.
 * @param {(query: string) => { matches: boolean }} [matchMedia]
 * @returns {"book" | "laptop" | null}
 */
export function foldSplitAxis(matchMedia = defaultMatchMedia) {
  const postureSupported =
    mediaMatches(FOLD_POSTURE_MQ, matchMedia) ||
    mediaMatches(FLAT_POSTURE_MQ, matchMedia);
  if (postureSupported && !mediaMatches(FOLD_POSTURE_MQ, matchMedia)) {
    return null;
  }
  if (mediaMatches(FOLD_BOOK_MQ, matchMedia)) return "book";
  if (mediaMatches(FOLD_LAPTOP_MQ, matchMedia)) return "laptop";
  return null;
}

/** @returns {DOMRect[] | null} */
export function readViewportSegments() {
  const segments = globalThis.viewport?.segments;
  if (!segments || segments.length < 2) return null;
  return [...segments];
}

/**
 * Split percent that places the splitter on the fold seam.
 * @param {"book" | "laptop"} axis
 * @param {{ left: number, top: number, width: number, height: number }} panesRect
 * @param {{ left?: number, right?: number, top?: number, bottom?: number, x?: number, y?: number, width?: number, height?: number }[]} segments
 * @returns {number | null}
 */
export function foldSeamSplitPercent(axis, panesRect, segments) {
  if (!panesRect || !segments || segments.length < 2) return null;
  const first = segments[0];
  const second = segments[1];
  if (axis === "book") {
    if (panesRect.width <= 0) return null;
    const leftRight = first.right ?? first.x + first.width;
    const rightLeft = second.left ?? second.x;
    const seam = (leftRight + rightLeft) / 2;
    return ((seam - panesRect.left) / panesRect.width) * 100;
  }
  if (panesRect.height <= 0) return null;
  const topBottom = first.bottom ?? first.y + first.height;
  const bottomTop = second.top ?? second.y;
  const seam = (topBottom + bottomTop) / 2;
  return ((seam - panesRect.top) / panesRect.height) * 100;
}
