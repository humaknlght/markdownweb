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
function lcsTokenOps(a, b) {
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
function prefixSuffixTokenOps(a, b) {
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
 * Expand line-level ops: word-diff each delete/insert hunk so only real edits highlight.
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
    const da = tokenizeForDiff(delText);
    const db = tokenizeForDiff(insText);
    if (da.length * db.length <= DIFF_TOKEN_CELL_LIMIT) {
      out.push(...lcsTokenOps(da, db));
    } else {
      if (delText) out.push({ type: "delete", value: delText });
      if (insText) out.push({ type: "insert", value: insText });
    }
  }
  return out;
}

/**
 * Word-level Myers/LCS ops from `before` → `after`.
 * Large inputs use a line-oriented pass first so a tiny edit does not
 * paint the entire document as changed.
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

  const a = tokenizeForDiff(left);
  const b = tokenizeForDiff(right);
  if (a.length * b.length <= DIFF_TOKEN_CELL_LIMIT) {
    return lcsTokenOps(a, b);
  }

  const aLines = tokenizeLinesForDiff(left);
  const bLines = tokenizeLinesForDiff(right);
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
  return ranges;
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
 * `<mark class="ai-diff">`. Marks close/reopen around tags so nesting stays valid.
 * @param {string} html
 * @param {Array<{ start: number, end: number }>} ranges
 * @returns {string}
 */
export function wrapTextRangesInHtml(html, ranges) {
  const src = String(html ?? "");
  if (!src || !ranges?.length) return src;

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
    out += '<mark class="ai-diff">';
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
