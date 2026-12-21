/**
 * Side-by-side compare alignment. Spacer lines keep matching source lines on
 * the same row; extra spacers equalize wrapped row heights.
 */

import {
  DIFF_LINE_CELL_LIMIT,
  lcsTokenOps,
  prefixSuffixTokenOps,
} from "./text-diff.js";

/** Invisible sentinel for an alignment spacer line. */
export const COMPARE_SPACER = "\u200b";

/**
 * @typedef {{
 *   left: string | null,
 *   right: string | null,
 *   leftNo: number | null,
 *   rightNo: number | null,
 * }} CompareAlignRow
 */

/**
 * @typedef {{
 *   text: string,
 *   lineNos: Array<number | null>,
 * }} ComparePaddedSide
 */

/** @param {string} text */
export function splitSourceLines(text) {
  return String(text ?? "").split("\n");
}

/** @param {string} line */
export function isCompareSpacerLine(line) {
  return line === COMPARE_SPACER;
}

/**
 * Drop alignment spacer lines so the real document can be saved or rendered.
 * @param {string} text
 */
export function unpadCompareText(text) {
  return splitSourceLines(text)
    .filter((line) => !isCompareSpacerLine(line))
    .join("\n");
}

/**
 * @param {string[]} leftLines
 * @param {string[]} rightLines
 * @returns {Array<{ type: "equal"|"insert"|"delete", value: string }>}
 */
function diffSourceLines(leftLines, rightLines) {
  const cells = leftLines.length * rightLines.length;
  if (cells <= DIFF_LINE_CELL_LIMIT) return lcsTokenOps(leftLines, rightLines);
  return prefixSuffixTokenOps(leftLines, rightLines);
}

/**
 * @typedef {{ text: string, no: number }} NumberedLine
 */

/** @param {string} text @returns {NumberedLine[]} */
function numberedLines(text) {
  return splitSourceLines(text).map((line, index) => ({
    text: line,
    no: index + 1,
  }));
}

/** @param {NumberedLine[]} lines */
function countLineTexts(lines) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const line of lines) {
    counts.set(line.text, (counts.get(line.text) ?? 0) + 1);
  }
  return counts;
}

/**
 * Unique identical lines, in order, used as patience anchors.
 * @param {NumberedLine[]} left
 * @param {NumberedLine[]} right
 * @returns {Array<{ left: number, right: number }>}
 */
function uniqueAnchorPairs(left, right) {
  const leftCounts = countLineTexts(left);
  const rightCounts = countLineTexts(right);
  const isAnchor = (text) =>
    leftCounts.get(text) === 1 && rightCounts.get(text) === 1;
  const leftUnique = left
    .map((line, index) => ({ ...line, index }))
    .filter((line) => isAnchor(line.text));
  const rightUnique = right
    .map((line, index) => ({ ...line, index }))
    .filter((line) => isAnchor(line.text));
  if (!leftUnique.length || !rightUnique.length) return [];
  const ops = diffSourceLines(
    leftUnique.map((line) => line.text),
    rightUnique.map((line) => line.text),
  );
  /** @type {Array<{ left: number, right: number }>} */
  const pairs = [];
  let i = 0;
  let j = 0;
  for (const op of ops) {
    if (op.type === "equal") {
      pairs.push({ left: leftUnique[i].index, right: rightUnique[j].index });
      i += 1;
      j += 1;
    } else if (op.type === "delete") i += 1;
    else j += 1;
  }
  return pairs;
}

/** @param {string} line */
function lineWordCounts(line) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const word of line.match(/\S+/g) || []) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return counts;
}

/**
 * True when two changed lines share words and can sit on one row.
 * @param {string} left
 * @param {string} right
 */
function linesShareWords(left, right) {
  if (left === right) return true;
  if (!left.trim() || !right.trim()) return false;
  const leftCounts = lineWordCounts(left);
  const rightCounts = lineWordCounts(right);
  for (const [word, n] of leftCounts) {
    if ((rightCounts.get(word) ?? 0) > 0 && n > 0) return true;
  }
  return false;
}

/**
 * Ordered similar-line pairs inside a replace hunk.
 * @param {NumberedLine[]} deleted
 * @param {NumberedLine[]} inserted
 * @returns {Array<[number, number]>}
 */
function pairSimilarLines(deleted, inserted) {
  const n = deleted.length;
  const m = inserted.length;
  const sim = new Uint8Array(n * m);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      sim[i * m + j] = linesShareWords(deleted[i].text, inserted[j].text)
        ? 1
        : 0;
    }
  }
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = Math.max(
        dp[i + 1][j],
        dp[i][j + 1],
        sim[i * m + j] ? dp[i + 1][j + 1] + 1 : 0,
      );
    }
  }
  /** @type {Array<[number, number]>} */
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (sim[i * m + j] && dp[i][j] === dp[i + 1][j + 1] + 1) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

/**
 * @param {NumberedLine | null} left
 * @param {NumberedLine | null} right
 * @returns {CompareAlignRow}
 */
function alignRow(left, right) {
  return {
    left: left ? left.text : null,
    right: right ? right.text : null,
    leftNo: left ? left.no : null,
    rightNo: right ? right.no : null,
  };
}

/**
 * Align a gap with LCS, pairing only similar replaced lines.
 * @param {NumberedLine[]} left
 * @param {NumberedLine[]} right
 * @returns {CompareAlignRow[]}
 */
function alignGapLines(left, right) {
  const ops = diffSourceLines(
    left.map((line) => line.text),
    right.map((line) => line.text),
  );
  /** @type {CompareAlignRow[]} */
  const rows = [];
  let leftIndex = 0;
  let rightIndex = 0;
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === "equal") {
      rows.push(alignRow(left[leftIndex], right[rightIndex]));
      leftIndex += 1;
      rightIndex += 1;
      i += 1;
      continue;
    }
    /** @type {NumberedLine[]} */
    const deleted = [];
    /** @type {NumberedLine[]} */
    const inserted = [];
    while (i < ops.length && ops[i].type !== "equal") {
      if (ops[i].type === "delete") {
        deleted.push(left[leftIndex]);
        leftIndex += 1;
      } else {
        inserted.push(right[rightIndex]);
        rightIndex += 1;
      }
      i += 1;
    }
    const pairs = pairSimilarLines(deleted, inserted);
    let d = 0;
    let n = 0;
    let p = 0;
    while (d < deleted.length || n < inserted.length) {
      if (p < pairs.length && pairs[p][0] === d && pairs[p][1] === n) {
        rows.push(alignRow(deleted[d], inserted[n]));
        d += 1;
        n += 1;
        p += 1;
      } else if (p < pairs.length && pairs[p][1] === n) {
        rows.push(alignRow(deleted[d], null));
        d += 1;
      } else if (n < inserted.length) {
        rows.push(alignRow(null, inserted[n]));
        n += 1;
      } else {
        rows.push(alignRow(deleted[d], null));
        d += 1;
      }
    }
  }
  return rows;
}

/**
 * Keep identical lines on the same row. Unique matching lines are anchors;
 * leftover inserts and deletes get spacer rows on the opposite side.
 * @param {NumberedLine[]} left
 * @param {NumberedLine[]} right
 * @returns {CompareAlignRow[]}
 */
function alignNumberedLines(left, right) {
  if (!left.length && !right.length) return [];
  const anchors = uniqueAnchorPairs(left, right);
  if (!anchors.length) return alignGapLines(left, right);
  /** @type {CompareAlignRow[]} */
  const rows = [];
  let leftIndex = 0;
  let rightIndex = 0;
  for (const anchor of anchors) {
    rows.push(
      ...alignNumberedLines(
        left.slice(leftIndex, anchor.left),
        right.slice(rightIndex, anchor.right),
      ),
    );
    rows.push(alignRow(left[anchor.left], right[anchor.right]));
    leftIndex = anchor.left + 1;
    rightIndex = anchor.right + 1;
  }
  rows.push(
    ...alignNumberedLines(left.slice(leftIndex), right.slice(rightIndex)),
  );
  return rows;
}

/**
 * Align two documents so identical lines share a row.
 * @param {string} left
 * @param {string} right
 * @returns {CompareAlignRow[]}
 */
export function alignCompareLines(left, right) {
  return alignNumberedLines(numberedLines(left), numberedLines(right));
}

/**
 * @param {CompareAlignRow[]} rows
 * @param {"left"|"right"} side
 * @returns {ComparePaddedSide}
 */
export function paddedSideFromRows(rows, side) {
  /** @type {string[]} */
  const lines = [];
  /** @type {Array<number | null>} */
  const lineNos = [];
  for (const row of rows) {
    const line = side === "left" ? row.left : row.right;
    lines.push(line == null ? COMPARE_SPACER : line);
    lineNos.push(side === "left" ? row.leftNo : row.rightNo);
  }
  return { text: lines.join("\n"), lineNos };
}

/**
 * Insert spacer lines into highlight HTML so it matches the padded textarea.
 * @param {string} html
 * @param {ComparePaddedSide} side
 */
export function padHighlightHtml(html, side) {
  const raw = String(html ?? "");
  const srcLines = raw.endsWith("\n")
    ? raw.slice(0, -1).split("\n")
    : raw.split("\n");
  const paddedLines = splitSourceLines(side.text);
  /** @type {string[]} */
  const out = [];
  let src = 0;
  for (let i = 0; i < paddedLines.length; i++) {
    if (isCompareSpacerLine(paddedLines[i])) out.push(COMPARE_SPACER);
    else {
      out.push(srcLines[src] ?? "");
      src += 1;
    }
  }
  return out.join("\n");
}

/**
 * Map a caret offset in padded text to the real document.
 * @param {string} padded
 * @param {number} offset
 */
export function paddedOffsetToReal(padded, offset) {
  const lines = splitSourceLines(padded);
  let paddedPos = 0;
  let realPos = 0;
  const target = Math.max(0, offset);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nl = i < lines.length - 1 ? 1 : 0;
    const nextPadded = paddedPos + line.length + nl;
    if (isCompareSpacerLine(line)) {
      if (target < nextPadded) return realPos;
    } else if (target <= paddedPos + line.length) {
      return realPos + (target - paddedPos);
    } else {
      realPos += line.length + nl;
    }
    paddedPos = nextPadded;
  }
  return realPos;
}

/**
 * Map a real-document caret offset onto padded text.
 * @param {string} padded
 * @param {number} offset
 */
export function realOffsetToPadded(padded, offset) {
  const lines = splitSourceLines(padded);
  let paddedPos = 0;
  let realPos = 0;
  const target = Math.max(0, offset);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const nl = i < lines.length - 1 ? 1 : 0;
    if (isCompareSpacerLine(line)) {
      paddedPos += line.length + nl;
      continue;
    }
    if (target <= realPos + line.length) {
      return paddedPos + (target - realPos);
    }
    realPos += line.length + nl;
    paddedPos += line.length + nl;
  }
  return paddedPos;
}

/**
 * Insert height spacers on the shorter wrapped side of each aligned row.
 * @param {ComparePaddedSide} left
 * @param {ComparePaddedSide} right
 * @param {number[]} leftHeights
 * @param {number[]} rightHeights
 * @param {number} lineHeight
 * @returns {{ left: ComparePaddedSide, right: ComparePaddedSide }}
 */
export function equalizeCompareRowHeights(
  left,
  right,
  leftHeights,
  rightHeights,
  lineHeight,
) {
  const unit = lineHeight > 0 ? lineHeight : 1;
  const leftLines = splitSourceLines(left.text);
  const rightLines = splitSourceLines(right.text);
  const rowCount = Math.min(leftLines.length, rightLines.length);
  /** @type {string[]} */
  const leftOut = [];
  /** @type {string[]} */
  const rightOut = [];
  /** @type {Array<number | null>} */
  const leftNos = [];
  /** @type {Array<number | null>} */
  const rightNos = [];
  for (let i = 0; i < rowCount; i++) {
    leftOut.push(leftLines[i]);
    rightOut.push(rightLines[i]);
    leftNos.push(left.lineNos[i] ?? null);
    rightNos.push(right.lineNos[i] ?? null);
    const extra = Math.max(
      0,
      Math.round(
        Math.abs((leftHeights[i] ?? unit) - (rightHeights[i] ?? unit)) / unit,
      ),
    );
    if ((leftHeights[i] ?? unit) + 0.5 < (rightHeights[i] ?? unit)) {
      for (let k = 0; k < extra; k++) {
        leftOut.push(COMPARE_SPACER);
        leftNos.push(null);
      }
    } else if ((rightHeights[i] ?? unit) + 0.5 < (leftHeights[i] ?? unit)) {
      for (let k = 0; k < extra; k++) {
        rightOut.push(COMPARE_SPACER);
        rightNos.push(null);
      }
    }
  }
  for (let i = rowCount; i < leftLines.length; i++) {
    leftOut.push(leftLines[i]);
    leftNos.push(left.lineNos[i] ?? null);
  }
  for (let i = rowCount; i < rightLines.length; i++) {
    rightOut.push(rightLines[i]);
    rightNos.push(right.lineNos[i] ?? null);
  }
  return {
    left: { text: leftOut.join("\n"), lineNos: leftNos },
    right: { text: rightOut.join("\n"), lineNos: rightNos },
  };
}
