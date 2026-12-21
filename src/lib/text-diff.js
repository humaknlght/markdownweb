/**
 * Word-level diffs and corrected-text HTML highlighting.
 * Shared by Chrome AI proofread and history compare (eager, no AI globals).
 */

/**
 * Escape text for safe HTML insertion (mirrors markdown-utils escapeHtml).
 * @param {unknown} text
 * @returns {string}
 */
export function escapeAiHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Soft cap on O(n·m) word-diff DP cells before falling back to line-oriented diff. */
export const DIFF_TOKEN_CELL_LIMIT = 250_000;

/**
 * Soft cap for the line-token LCS pass. Higher than the word limit so typical
 * multi-hundred-line docs still get real diffs instead of paint-all.
 */
export const DIFF_LINE_CELL_LIMIT = 4_000_000;

/**
 * Split text into words and whitespace runs for diffing.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeForDiff(text) {
  return String(text ?? "").match(/\s+|[^\s]+/g) || [];
}

/**
 * Split into line bodies and newline tokens so large docs can LCS cheaply.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeLinesForDiff(text) {
  return String(text ?? "").match(/[^\n]+|\n/g) || [];
}

/**
 * Myers/LCS ops over pre-tokenized sequences.
 * @param {string[]} a
 * @param {string[]} b
 * @returns {Array<{ type: "equal"|"insert"|"delete", value: string }>}
 */
export function lcsTokenOps(a, b) {
  const n = a.length;
  const m = b.length;
  /** @type {Uint32Array[]} */
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  /** @type {Array<{ type: "equal"|"insert"|"delete", value: string }>} */
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: "equal", value: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "delete", value: a[i] });
      i += 1;
    } else {
      ops.push({ type: "insert", value: b[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: "delete", value: a[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: "insert", value: b[j] });
    j += 1;
  }
  return ops;
}

/**
 * Prefix/suffix line match for docs too large for a full LCS matrix.
 * Shared head/tail stay equal; only the middle hunk is treated as replaced.
 * @param {string[]} a
 * @param {string[]} b
 * @returns {Array<{ type: "equal"|"insert"|"delete", value: string }>}
 */
export function prefixSuffixTokenOps(a, b) {
  const n = a.length;
  const m = b.length;
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) start += 1;

  let endA = n;
  let endB = m;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  /** @type {Array<{ type: "equal"|"insert"|"delete", value: string }>} */
  const ops = [];
  for (let i = 0; i < start; i++) ops.push({ type: "equal", value: a[i] });
  for (let i = start; i < endA; i++) ops.push({ type: "delete", value: a[i] });
  for (let j = start; j < endB; j++) ops.push({ type: "insert", value: b[j] });
  for (let i = endA; i < n; i++) ops.push({ type: "equal", value: a[i] });
  return ops;
}

/**
 * Split a hunk into lines while keeping the trailing newline on each line.
 * @param {string} text
 * @returns {string[]}
 */
function splitLinesKeepEnds(text) {
  return String(text ?? "").match(/[^\n]*\n|[^\n]+/g) || [];
}

/**
 * Word-diff one replaced line so unchanged words stay unmarked.
 * @param {string} before
 * @param {string} after
 * @returns {Array<{ type: "equal"|"insert"|"delete", value: string }>}
 */
function diffLinePair(before, after) {
  if (before === after) {
    return before ? [{ type: "equal", value: before }] : [];
  }
  const da = tokenizeForDiff(before);
  const db = tokenizeForDiff(after);
  const beforeWords = new Set(da.filter((t) => /\S/.test(t)));
  const sharesWord = db.some((t) => beforeWords.has(t));
  if (sharesWord && da.length * db.length <= DIFF_TOKEN_CELL_LIMIT) {
    return lcsTokenOps(da, db);
  }
  // Nothing in common (or too long): one span per side, so shared spaces do
  // not chop a rewritten line into fragments. An unchanged newline stays equal.
  const keepNewline = before.endsWith("\n") && after.endsWith("\n");
  const delBody = keepNewline ? before.slice(0, -1) : before;
  const insBody = keepNewline ? after.slice(0, -1) : after;
  /** @type {Array<{ type: "equal"|"insert"|"delete", value: string }>} */
  const ops = [];
  if (delBody) ops.push({ type: "delete", value: delBody });
  if (insBody) ops.push({ type: "insert", value: insBody });
  if (keepNewline) ops.push({ type: "equal", value: "\n" });
  return ops;
}

/** Max deleted×inserted line pairs scored per hunk; larger hunks pair by position. */
const HUNK_PAIR_CELL_LIMIT = 10_000;

/**
 * @param {string} line
 * @returns {Map<string, number>}
 */
function lineWordCounts(line) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const word of line.match(/\S+/g) || []) {
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return counts;
}

/**
 * Dice overlap of the words on two lines (1 = identical, 0 = nothing shared).
 * @param {Map<string, number>} a
 * @param {Map<string, number>} b
 * @returns {number}
 */
function lineSimilarity(a, b) {
  let total = 0;
  let shared = 0;
  for (const [word, n] of a) {
    total += n;
    shared += Math.min(n, b.get(word) || 0);
  }
  for (const n of b.values()) total += n;
  return total ? (2 * shared) / total : 0;
}

/**
 * Pair deleted and inserted lines of one hunk by word overlap, in order, so an
 * added or removed line does not shift every later pair onto the wrong line.
 * @param {string[]} delLines
 * @param {string[]} insLines
 * @returns {Array<[number, number]>}
 */
function pairHunkLines(delLines, insLines) {
  const n = delLines.length;
  const m = insLines.length;
  if (n * m > HUNK_PAIR_CELL_LIMIT) {
    return Array.from({ length: Math.min(n, m) }, (_, k) => [k, k]);
  }
  const delCounts = delLines.map(lineWordCounts);
  const insCounts = insLines.map(lineWordCounts);
  const sim = new Float64Array(n * m);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      sim[i * m + j] =
        delLines[i] === insLines[j]
          ? 1
          : lineSimilarity(delCounts[i], insCounts[j]);
    }
  }
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const s = sim[i * m + j];
      dp[i][j] = Math.max(
        dp[i + 1][j],
        dp[i][j + 1],
        s > 0 ? dp[i + 1][j + 1] + s : 0,
      );
    }
  }
  /** @type {Array<[number, number]>} */
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const s = sim[i * m + j];
    if (s > 0 && dp[i][j] === dp[i + 1][j + 1] + s) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/**
 * Expand line-level ops: pair replaced lines and word-diff each pair so only
 * the changed parts of a line highlight.
 * @param {Array<{ type: "equal"|"insert"|"delete", value: string }>} lineOps
 * @returns {Array<{ type: "equal"|"insert"|"delete", value: string }>}
 */
function expandLineOpsToWordOps(lineOps) {
  /** @type {Array<{ type: "equal"|"insert"|"delete", value: string }>} */
  const out = [];
  let i = 0;
  while (i < lineOps.length) {
    if (lineOps[i].type === "equal") {
      out.push(lineOps[i]);
      i += 1;
      continue;
    }
    /** @type {string[]} */
    const deleted = [];
    /** @type {string[]} */
    const inserted = [];
    while (i < lineOps.length && lineOps[i].type !== "equal") {
      if (lineOps[i].type === "delete") deleted.push(lineOps[i].value);
      else inserted.push(lineOps[i].value);
      i += 1;
    }
    const delText = deleted.join("");
    const insText = inserted.join("");
    if (delText === insText) {
      if (insText) out.push({ type: "equal", value: insText });
      continue;
    }
    const delLines = splitLinesKeepEnds(delText);
    const insLines = splitLinesKeepEnds(insText);
    let d = 0;
    let k = 0;
    for (const [pd, pk] of [
      ...pairHunkLines(delLines, insLines),
      [delLines.length, insLines.length],
    ]) {
      // Lines between matched pairs that share no words: pair by position,
      // then the leftovers are whole-line deletes or inserts.
      for (; d < pd && k < pk; d++, k++) {
        out.push(...diffLinePair(delLines[d], insLines[k]));
      }
      for (; d < pd; d++) out.push({ type: "delete", value: delLines[d] });
      for (; k < pk; k++) out.push({ type: "insert", value: insLines[k] });
      if (pd < delLines.length && pk < insLines.length) {
        out.push(...diffLinePair(delLines[pd], insLines[pk]));
        d = pd + 1;
        k = pk + 1;
      }
    }
  }
  return out;
}

/**
 * Word-level Myers/LCS ops from `before` → `after`.
 * Lines are aligned first, then each replaced pair is word-diffed so a tiny
 * edit does not paint the whole line or document as changed.
 * @param {string} before
 * @param {string} after
 * @returns {Array<{ type: "equal"|"insert"|"delete", value: string }>}
 */
export function diffWords(before, after) {
  const left = String(before ?? "");
  const right = String(after ?? "");
  if (left === right) {
    return right ? [{ type: "equal", value: right }] : [];
  }
  if (left === lastDiff.before && right === lastDiff.after) return lastDiff.ops;
  const ops = computeDiffWords(left, right);
  lastDiff = { before: left, after: right, ops };
  return ops;
}

/**
 * History compare diffs the same pair for both panes on every keystroke.
 * Callers treat the returned ops as read-only.
 * @type {{ before: string | null, after: string | null, ops: Array<{ type: "equal"|"insert"|"delete", value: string }> }}
 */
let lastDiff = { before: null, after: null, ops: [] };

/**
 * @param {string} left
 * @param {string} right
 * @returns {Array<{ type: "equal"|"insert"|"delete", value: string }>}
 */
function computeDiffWords(left, right) {
  // Always align lines first, then word-diff replaced pairs. A document-wide
  // word LCS on a long wrapped paragraph can paint the whole line as changed.
  // Keep each newline on its line: separate "\n" tokens match freely and split
  // one replaced block into hunks whose lines then pair up wrongly.
  const aLines = splitLinesKeepEnds(left);
  const bLines = splitLinesKeepEnds(right);
  const lineCells = aLines.length * bLines.length;
  if (lineCells <= DIFF_LINE_CELL_LIMIT) {
    return expandLineOpsToWordOps(lcsTokenOps(aLines, bLines));
  }

  // Too large for a full line LCS — keep shared head/tail, refine the middle.
  return expandLineOpsToWordOps(prefixSuffixTokenOps(aLines, bLines));
}

/**
 * HTML for the corrected text with inserted/replaced spans highlighted.
 * Deleted original tokens are omitted (they are not in the corrected editor).
 * @param {string} original
 * @param {string} corrected
 * @returns {string}
 */
export function renderCorrectedDiffHtml(original, corrected) {
  const ops = diffWords(original, corrected);
  let html = "";
  let pendingInsert = "";

  const flushInsert = () => {
    if (!pendingInsert) return;
    html += `<mark class="ai-diff">${escapeAiHtml(pendingInsert)}</mark>`;
    pendingInsert = "";
  };

  for (const op of ops) {
    if (op.type === "equal") {
      flushInsert();
      html += escapeAiHtml(op.value);
    } else if (op.type === "insert") {
      pendingInsert += op.value;
    }
    // deletes: skip in corrected view
  }
  flushInsert();
  return html || escapeAiHtml(corrected);
}

/**
 * Join touching ranges so a phrase insert/delete is one highlight span.
 * @param {Array<{ start: number, end: number }>} ranges
 * @returns {Array<{ start: number, end: number }>}
 */
function mergeAdjacentRanges(ranges) {
  /** @type {Array<{ start: number, end: number }>} */
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return merged;
}

/**
 * Character ranges in `corrected` that are inserts/replacements vs `original`.
 * @param {string} original
 * @param {string} corrected
 * @returns {Array<{ start: number, end: number }>}
 */
export function correctedInsertRanges(original, corrected) {
  const ops = diffWords(original, corrected);
  /** @type {Array<{ start: number, end: number }>} */
  const ranges = [];
  let pos = 0;
  for (const op of ops) {
    if (op.type === "equal") {
      pos += op.value.length;
    } else if (op.type === "insert") {
      const start = pos;
      pos += op.value.length;
      if (pos > start) ranges.push({ start, end: pos });
    }
  }
  return mergeAdjacentRanges(ranges);
}

/**
 * Character ranges in `original` that are deletes/replacements vs `corrected`.
 * @param {string} original
 * @param {string} corrected
 * @returns {Array<{ start: number, end: number }>}
 */
export function originalDeleteRanges(original, corrected) {
  const ops = diffWords(original, corrected);
  /** @type {Array<{ start: number, end: number }>} */
  const ranges = [];
  let pos = 0;
  for (const op of ops) {
    if (op.type === "equal") {
      pos += op.value.length;
    } else if (op.type === "delete") {
      const start = pos;
      pos += op.value.length;
      if (pos > start) ranges.push({ start, end: pos });
    }
  }
  return mergeAdjacentRanges(ranges);
}

/**
 * Advance one decoded character in highlight HTML (entity or literal).
 * @param {string} html
 * @param {number} i
 * @returns {{ rawLen: number, next: number }}
 */
function consumeHtmlTextChar(html, i) {
  if (html[i] === "&") {
    const semi = html.indexOf(";", i + 1);
    if (semi !== -1 && semi - i < 16) {
      return { rawLen: semi - i + 1, next: semi + 1 };
    }
  }
  return { rawLen: 1, next: i + 1 };
}

/**
 * Wrap plain-text character ranges in already-highlighted HTML with
 * `<mark>`. Marks close/reopen around tags so nesting stays valid.
 * @param {string} html
 * @param {Array<{ start: number, end: number }>} ranges
 * @param {string} [className]
 * @returns {string}
 */
export function wrapTextRangesInHtml(html, ranges, className = "ai-diff") {
  const src = String(html ?? "");
  if (!src || !ranges?.length) return src;
  const markClass = className === "ai-diff-del" ? "ai-diff-del" : "ai-diff";

  /** @type {Array<{ start: number, end: number }>} */
  const merged = [];
  for (const r of [...ranges].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  )) {
    const start = Math.max(0, r.start);
    const end = Math.max(start, r.end);
    if (end <= start) continue;
    const last = merged[merged.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  if (!merged.length) return src;

  let out = "";
  let i = 0;
  let textPos = 0;
  let rangeIdx = 0;
  let markOpen = false;

  const inRange = () =>
    rangeIdx < merged.length &&
    textPos >= merged[rangeIdx].start &&
    textPos < merged[rangeIdx].end;

  const closeMark = () => {
    if (!markOpen) return;
    out += "</mark>";
    markOpen = false;
  };

  const openMark = () => {
    if (markOpen || !inRange()) return;
    out += `<mark class="${markClass}">`;
    markOpen = true;
  };

  while (i < src.length) {
    while (rangeIdx < merged.length && textPos >= merged[rangeIdx].end) {
      closeMark();
      rangeIdx += 1;
    }

    if (src[i] === "<") {
      closeMark();
      const end = src.indexOf(">", i);
      if (end === -1) {
        out += src.slice(i);
        break;
      }
      out += src.slice(i, end + 1);
      i = end + 1;
      openMark();
      continue;
    }

    openMark();
    const { next } = consumeHtmlTextChar(src, i);
    out += src.slice(i, next);
    i = next;
    textPos += 1;
  }
  closeMark();
  return out;
}

/**
 * Apply insert/replace marks onto syntax-highlighted HTML for `corrected`.
 * @param {string} highlightedHtml
 * @param {string} original
 * @param {string} corrected
 * @returns {string}
 */
export function applyDiffMarksToHighlightHtml(
  highlightedHtml,
  original,
  corrected,
) {
  return wrapTextRangesInHtml(
    highlightedHtml,
    correctedInsertRanges(original, corrected),
  );
}

/**
 * Apply delete/replace marks onto syntax-highlighted HTML for the before text.
 * @param {string} highlightedHtml
 * @param {string} original
 * @param {string} corrected
 * @returns {string}
 */
export function applyBeforeDiffMarksToHighlightHtml(
  highlightedHtml,
  original,
  corrected,
) {
  return wrapTextRangesInHtml(
    highlightedHtml,
    originalDeleteRanges(original, corrected),
    "ai-diff-del",
  );
}
