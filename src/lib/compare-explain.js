/**
 * Compact change lists and Prompt API copy for explaining a side-by-side compare.
 */

import {
  DIFF_LINE_CELL_LIMIT,
  diffWords,
  lcsTokenOps,
  prefixSuffixTokenOps,
} from "./text-diff.js";

/** Words too common to prove that two changed lines are the same line edited. */
const EXPLAIN_STOP_WORDS = new Set(
  "a an and as at by for from in is it its of on or that the this to with".split(
    " ",
  ),
);

/** Minimum meaningful-word Dice score for pairing two changed lines. */
const EXPLAIN_LINE_PAIR_MIN = 0.34;

/** System instructions for on-device compare explanations. */
export const PROMPT_EXPLAIN_SYSTEM =
  "You explain how a later document differs from an earlier document. The prompt labels which text is earlier and which is later. Start with a TLDR line, then write one or two short paragraphs. Describe how the later text changes the earlier text: meaning, tone, and content. Keep every detail attached to the labeled version that contains it. Do not swap the earlier and later versions. Do not list word-by-word substitutions. Do not invent changes. Do not wrap the answer in a code fence.";

/** Soft cap so a huge diff still fits Gemini Nano’s input quota. */
export const COMPARE_EXPLAIN_MAX_CHARS = 6000;

/** Soft cap for one quoted snippet in the factual explanation. */
export const COMPARE_EXPLAIN_SNIPPET_CHARS = 280;

/**
 * @typedef {{ left: string, right: string }} CompareHunk
 */

/**
 * @param {string} text
 * @returns {string[]}
 */
function splitExplainLines(text) {
  return String(text ?? "").match(/[^\n]*\n|[^\n]+/g) || [];
}

/**
 * @param {string} line
 * @returns {string}
 */
function explainLineBody(line) {
  return String(line ?? "").replace(/\n$/, "");
}

/**
 * @param {string} line
 * @returns {Map<string, number>}
 */
function meaningfulWordCounts(line) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const word of explainLineBody(line).match(/\S+/g) || []) {
    const key = word.toLowerCase();
    if (EXPLAIN_STOP_WORDS.has(key)) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

/**
 * @param {Map<string, number>} a
 * @param {Map<string, number>} b
 * @returns {number}
 */
function meaningfulLineDice(a, b) {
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
 * Group word-diff ops into left-only / right-only hunks, dropping unchanged spans.
 * @param {string} left
 * @param {string} right
 * @returns {CompareHunk[]}
 */
function collectWordHunks(left, right) {
  const before = String(left ?? "");
  const after = String(right ?? "");
  if (before === after) return [];
  const ops = diffWords(before, after);
  /** @type {CompareHunk[]} */
  const hunks = [];
  let leftOnly = "";
  let rightOnly = "";

  const flush = () => {
    const leftText = leftOnly.replace(/\n$/, "");
    const rightText = rightOnly.replace(/\n$/, "");
    if (leftText || rightText) hunks.push({ left: leftText, right: rightText });
    leftOnly = "";
    rightOnly = "";
  };

  for (const op of ops) {
    if (op.type === "equal") {
      flush();
      continue;
    }
    if (op.type === "delete") leftOnly += op.value;
    else rightOnly += op.value;
  }
  flush();
  return hunks;
}

/**
 * @param {CompareHunk[]} hunks
 * @param {string} left
 * @param {string} right
 */
function pushExplainHunk(hunks, left, right) {
  const leftText = explainLineBody(left);
  const rightText = explainLineBody(right);
  if (leftText || rightText) hunks.push({ left: leftText, right: rightText });
}

/**
 * Pair changed lines that still share enough distinctive words.
 * @param {string[]} delLines
 * @param {string[]} insLines
 * @returns {Array<[number, number]>}
 */
function pairRelatedExplainLines(delLines, insLines) {
  const n = delLines.length;
  const m = insLines.length;
  if (!n || !m) return [];
  const delCounts = delLines.map(meaningfulWordCounts);
  const insCounts = insLines.map(meaningfulWordCounts);
  const sim = new Float64Array(n * m);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      const score =
        explainLineBody(delLines[i]) === explainLineBody(insLines[j])
          ? 1
          : meaningfulLineDice(delCounts[i], insCounts[j]);
      sim[i * m + j] = score >= EXPLAIN_LINE_PAIR_MIN ? score : 0;
    }
  }
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const score = sim[i * m + j];
      dp[i][j] = Math.max(
        dp[i + 1][j],
        dp[i][j + 1],
        score > 0 ? dp[i + 1][j + 1] + score : 0,
      );
    }
  }
  /** @type {Array<[number, number]>} */
  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const score = sim[i * m + j];
    if (score > 0 && dp[i][j] === dp[i + 1][j + 1] + score) {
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
 * @param {string[]} delLines
 * @param {string[]} insLines
 * @returns {CompareHunk[]}
 */
function collectRegionHunks(delLines, insLines) {
  /** @type {CompareHunk[]} */
  const hunks = [];
  const related = pairRelatedExplainLines(delLines, insLines);
  const anchors = [...related, [delLines.length, insLines.length]];
  let d = 0;
  let k = 0;
  for (const [pd, pk] of anchors) {
    const gapDel = delLines.slice(d, pd);
    const gapIns = insLines.slice(k, pk);
    if (gapDel.length > 0 && gapDel.length === gapIns.length) {
      for (let i = 0; i < gapDel.length; i++) {
        hunks.push(
          ...collectWordHunks(
            explainLineBody(gapDel[i]),
            explainLineBody(gapIns[i]),
          ),
        );
      }
    } else {
      for (const line of gapDel) pushExplainHunk(hunks, line, "");
      for (const line of gapIns) pushExplainHunk(hunks, "", line);
    }
    if (pd < delLines.length && pk < insLines.length) {
      hunks.push(
        ...collectWordHunks(
          explainLineBody(delLines[pd]),
          explainLineBody(insLines[pk]),
        ),
      );
    }
    d = pd + 1;
    k = pk + 1;
  }
  return hunks;
}

/**
 * Collect explanation hunks from a line alignment, then word-diff only lines
 * that are still the same line after edits.
 * @param {string} left
 * @param {string} right
 * @returns {CompareHunk[]}
 */
export function collectCompareHunks(left, right) {
  const before = String(left ?? "");
  const after = String(right ?? "");
  if (before === after) return [];
  const beforeLines = splitExplainLines(before);
  const afterLines = splitExplainLines(after);
  const lineOps =
    beforeLines.length * afterLines.length <= DIFF_LINE_CELL_LIMIT
      ? lcsTokenOps(beforeLines, afterLines)
      : prefixSuffixTokenOps(beforeLines, afterLines);

  /** @type {CompareHunk[]} */
  const hunks = [];
  let i = 0;
  while (i < lineOps.length) {
    if (lineOps[i].type === "equal") {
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
    hunks.push(...collectRegionHunks(deleted, inserted));
  }
  return hunks;
}

/**
 * Group word-diff ops into left-only / right-only hunks, dropping unchanged spans.
 * @param {string} left
 * @param {string} right
 * @returns {string}
 */
export function formatCompareChanges(left, right) {
  return collectCompareHunks(left, right)
    .map((hunk) => {
      const parts = [];
      if (hunk.left) parts.push(`Only on the left:\n${hunk.left}`);
      if (hunk.right) parts.push(`Only on the right:\n${hunk.right}`);
      return parts.join("\n\n");
    })
    .join("\n\n");
}

/**
 * @param {string} label
 * @returns {string}
 */
function sentenceLabel(label) {
  const value = String(label ?? "").trim() || "document";
  return value.charAt(0).toLowerCase() + value.slice(1);
}

/**
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {string}
 */
export function quoteCompareSnippet(
  text,
  maxChars = COMPARE_EXPLAIN_SNIPPET_CHARS,
) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!value) return '""';
  const limit = Math.max(
    24,
    Math.floor(maxChars) || COMPARE_EXPLAIN_SNIPPET_CHARS,
  );
  const clipped =
    value.length > limit
      ? `${value.slice(0, limit).replace(/\s+\S*$/, "")}…`
      : value;
  return `"${clipped}"`;
}

/**
 * Distinctive phrases from one hunk, used to check a model summary.
 * @param {CompareHunk} hunk
 * @returns {string[]}
 */
export function compareHunkNeedles(hunk) {
  /** @type {string[]} */
  const needles = [];
  for (const side of [hunk?.left, hunk?.right]) {
    const value = String(side ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (!value) continue;
    needles.push(value.length <= 40 ? value : value.slice(0, 40).trim());
  }
  return needles;
}

/**
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {{ text: string, truncated: boolean }}
 */
export function truncateCompareExplainText(
  text,
  maxChars = COMPARE_EXPLAIN_MAX_CHARS,
) {
  const value = String(text ?? "");
  const limit = Math.max(
    200,
    Math.floor(maxChars) || COMPARE_EXPLAIN_MAX_CHARS,
  );
  if (value.length <= limit) return { text: value, truncated: false };
  return {
    text: `${value.slice(0, limit).replace(/\s+\S*$/, "")}\n\n[Diff truncated]`,
    truncated: true,
  };
}

/**
 * @param {string} text
 * @returns {string[]}
 */
export function splitCompareParagraphs(text) {
  return String(text ?? "")
    .replace(/\u200b/g, "")
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/**
 * @typedef {{ left: string, right: string }} CompareParagraphChange
 */

/**
 * Align paragraphs and keep the ones that changed, were added, or were removed.
 * @param {string} left
 * @param {string} right
 * @returns {CompareParagraphChange[]}
 */
export function collectCompareParagraphChanges(left, right) {
  const before = splitCompareParagraphs(left);
  const after = splitCompareParagraphs(right);
  if (!before.length && !after.length) return [];
  const ops =
    before.length * after.length <= DIFF_LINE_CELL_LIMIT
      ? lcsTokenOps(before, after)
      : prefixSuffixTokenOps(before, after);
  /** @type {CompareParagraphChange[]} */
  const changes = [];
  let i = 0;
  while (i < ops.length) {
    if (ops[i].type === "equal") {
      i += 1;
      continue;
    }
    /** @type {string[]} */
    const deleted = [];
    /** @type {string[]} */
    const inserted = [];
    while (i < ops.length && ops[i].type !== "equal") {
      if (ops[i].type === "delete") deleted.push(ops[i].value);
      else inserted.push(ops[i].value);
      i += 1;
    }
    const n = Math.max(deleted.length, inserted.length);
    for (let k = 0; k < n; k++) {
      changes.push({
        left: deleted[k] || "",
        right: inserted[k] || "",
      });
    }
  }
  return changes;
}

/**
 * @param {string} text
 * @returns {string[]}
 */
function distinctiveCompareTerms(text) {
  /** @type {string[]} */
  const terms = [];
  const seen = new Set();
  for (const word of String(text ?? "").match(/[A-Za-z][A-Za-z'’-]{3,}/g) ||
    []) {
    const key = word.toLowerCase();
    if (EXPLAIN_STOP_WORDS.has(key) || seen.has(key)) continue;
    seen.add(key);
    terms.push(word);
  }
  return terms;
}

/**
 * @param {string[]} leftTerms
 * @param {string[]} rightTerms
 * @returns {{ leftOnly: string[], rightOnly: string[] }}
 */
function uniqueCompareTerms(leftTerms, rightTerms) {
  const right = new Set(rightTerms.map((term) => term.toLowerCase()));
  const left = new Set(leftTerms.map((term) => term.toLowerCase()));
  return {
    leftOnly: leftTerms.filter((term) => !right.has(term.toLowerCase())),
    rightOnly: rightTerms.filter((term) => !left.has(term.toLowerCase())),
  };
}

/**
 * @param {string} text
 * @returns {string}
 */
function firstCompareSentence(text) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const sentences = value.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [value];
  let out = sentences[0].trim();
  if (out.length < 24 && sentences[1]) out = `${out} ${sentences[1].trim()}`;
  return out;
}

/**
 * @param {{
 *   leftLabel?: string,
 *   rightLabel?: string,
 *   earlierSide?: string,
 * }} sides
 * @returns {{
 *   leftLabel: string,
 *   rightLabel: string,
 *   earlierSide: "left"|"right",
 *   laterSide: "left"|"right",
 *   earlierLabel: string,
 *   laterLabel: string,
 * }}
 */
export function compareExplainOrder(sides = {}) {
  const leftLabel = sides.leftLabel || "Current document";
  const rightLabel = sides.rightLabel || "Compared version";
  const earlierSide = sides.earlierSide === "left" ? "left" : "right";
  const laterSide = earlierSide === "left" ? "right" : "left";
  return {
    leftLabel,
    rightLabel,
    earlierSide,
    laterSide,
    earlierLabel: earlierSide === "left" ? leftLabel : rightLabel,
    laterLabel: laterSide === "left" ? leftLabel : rightLabel,
  };
}

/**
 * Compact paragraph brief for the on-device model.
 * Earlier passages are listed before later passages so the model does not
 * treat the left pane as the original.
 * @param {{
 *   leftText: string,
 *   rightText: string,
 *   leftLabel?: string,
 *   rightLabel?: string,
 *   earlierSide?: string,
 * }} sides
 * @returns {{ text: string, truncated: boolean, changes: CompareParagraphChange[] }}
 */
export function buildCompareExplainBrief(sides) {
  const order = compareExplainOrder(sides);
  const changes = collectCompareParagraphChanges(
    sides.leftText,
    sides.rightText,
  );
  const lines = [
    `Earlier text: ${order.earlierLabel} (${order.earlierSide} pane).`,
    `Later text: ${order.laterLabel} (${order.laterSide} pane).`,
    "Changed passages, earlier version first:",
  ];
  changes.forEach((change, index) => {
    const earlier = change[order.earlierSide];
    const later = change[order.laterSide];
    lines.push(`${index + 1}.`);
    if (earlier) {
      lines.push(
        `Earlier — ${order.earlierLabel}: ${quoteCompareSnippet(earlier, 360).slice(1, -1)}`,
      );
    } else {
      lines.push(`Earlier — ${order.earlierLabel}: [no matching passage]`);
    }
    if (later) {
      lines.push(
        `Later — ${order.laterLabel}: ${quoteCompareSnippet(later, 360).slice(1, -1)}`,
      );
    } else {
      lines.push(`Later — ${order.laterLabel}: [no matching passage]`);
    }
  });
  const clipped = truncateCompareExplainText(lines.join("\n"));
  return {
    text: clipped.text,
    truncated: clipped.truncated,
    changes,
  };
}

/**
 * Written TLDR and paragraphs describing the compare, used when the model
 * cannot produce a usable summary.
 * @param {{
 *   leftText: string,
 *   rightText: string,
 *   leftLabel?: string,
 *   rightLabel?: string,
 * }} sides
 * @returns {{
 *   identical: boolean,
 *   text: string,
 *   hunks: CompareHunk[],
 *   truncated: boolean,
 * }}
 */
export function describeCompareChanges(sides) {
  const leftText = String(sides.leftText ?? "");
  const rightText = String(sides.rightText ?? "");
  const leftLabel = sentenceLabel(sides.leftLabel || "Left pane");
  const rightLabel = sentenceLabel(sides.rightLabel || "Right pane");
  if (leftText === rightText) {
    return {
      identical: true,
      text: "The two documents are identical.",
      hunks: [],
      truncated: false,
    };
  }

  const hunks = collectCompareHunks(leftText, rightText);
  const changes = collectCompareParagraphChanges(leftText, rightText);
  const rewritten = changes.filter(
    (change) => change.left && change.right,
  ).length;
  const added = changes.filter((change) => change.left && !change.right).length;
  const removed = changes.filter(
    (change) => !change.left && change.right,
  ).length;
  const counts = [];
  if (rewritten) {
    counts.push(`rewrites ${rewritten} passage${rewritten === 1 ? "" : "s"}`);
  }
  if (added) {
    counts.push(`adds ${added} passage${added === 1 ? "" : "s"}`);
  }
  if (removed) {
    counts.push(`drops ${removed} passage${removed === 1 ? "" : "s"}`);
  }
  const tldr = `TLDR: The ${leftLabel} ${counts.join(", ") || "changes wording"} compared with the ${rightLabel}.`;

  const detail = [];
  const samples = changes.slice(0, 3);
  for (const change of samples) {
    if (change.left && change.right) {
      detail.push(
        `One passage in the ${leftLabel} now opens with ${quoteCompareSnippet(firstCompareSentence(change.left), 140)}, while the ${rightLabel} opens with ${quoteCompareSnippet(firstCompareSentence(change.right), 140)}.`,
      );
    } else if (change.left) {
      detail.push(
        `The ${leftLabel} adds a passage that opens with ${quoteCompareSnippet(firstCompareSentence(change.left), 140)}.`,
      );
    } else {
      detail.push(
        `The ${rightLabel} still has a passage that opens with ${quoteCompareSnippet(firstCompareSentence(change.right), 140)}, which the ${leftLabel} no longer includes.`,
      );
    }
  }
  const closing = [];
  if (changes.length > samples.length) {
    closing.push(
      `${changes.length - samples.length} more passage${changes.length - samples.length === 1 ? "" : "s"} also differ in wording and detail.`,
    );
  }
  const text = [tldr, detail.join(" "), closing.join(" ")]
    .filter(Boolean)
    .join("\n\n");
  return {
    identical: false,
    text,
    hunks,
    truncated: false,
  };
}

/**
 * @param {string} text
 * @param {string[]} needles
 * @returns {number}
 */
function countCompareNeedles(text, needles) {
  const haystack = String(text ?? "").toLowerCase();
  return needles.filter((needle) => haystack.includes(needle)).length;
}

/**
 * True when a summary attaches later-only details to the earlier version,
 * or earlier-only details to the later version.
 * @param {string} answer
 * @param {{
 *   leftText?: string,
 *   rightText?: string,
 *   leftLabel?: string,
 *   rightLabel?: string,
 *   earlierSide?: string,
 * }} [sides]
 * @returns {boolean}
 */
export function compareExplainAnswerSwapsVersions(answer, sides = {}) {
  const left = String(sides.leftText ?? "");
  const right = String(sides.rightText ?? "");
  if (!left && !right) return false;
  const unique = uniqueCompareTerms(
    distinctiveCompareTerms(left),
    distinctiveCompareTerms(right),
  );
  const order = compareExplainOrder(sides);
  const earlierNeedles = (
    order.earlierSide === "left" ? unique.leftOnly : unique.rightOnly
  ).map((term) => term.toLowerCase());
  const laterNeedles = (
    order.laterSide === "left" ? unique.leftOnly : unique.rightOnly
  ).map((term) => term.toLowerCase());
  if (!earlierNeedles.length || !laterNeedles.length) return false;

  const text = String(answer ?? "");
  const sentences = text.split(/(?<=[.!?])\s+/);
  const earlierTalk = sentences
    .filter((sentence) =>
      /\b(original|previous|earlier|compared version)\b/i.test(sentence),
    )
    .join(" ");
  const laterTalk = sentences
    .filter((sentence) =>
      /\b(revised|revision|latest|current document|suggested)\b/i.test(
        sentence,
      ),
    )
    .join(" ");
  if (earlierTalk && laterTalk) {
    const earlierHasLater = countCompareNeedles(earlierTalk, laterNeedles);
    const earlierHasEarlier = countCompareNeedles(earlierTalk, earlierNeedles);
    const laterHasEarlier = countCompareNeedles(laterTalk, earlierNeedles);
    const laterHasLater = countCompareNeedles(laterTalk, laterNeedles);
    if (
      earlierHasLater > earlierHasEarlier &&
      laterHasEarlier > laterHasLater
    ) {
      return true;
    }
  }

  const replaced = text.matchAll(
    /\b([A-Za-z][A-Za-z'’-]{3,})\b[^.]{0,40}\breplaced by\b[^.]{0,20}\b([A-Za-z][A-Za-z'’-]{3,})\b/gi,
  );
  for (const match of replaced) {
    const from = match[1].toLowerCase();
    const to = match[2].toLowerCase();
    if (laterNeedles.includes(from) && earlierNeedles.includes(to)) return true;
  }
  return false;
}

/**
 * True when a model answer is a written summary rather than a word-diff list.
 * @param {string} answer
 * @param {{
 *   leftText?: string,
 *   rightText?: string,
 *   leftLabel?: string,
 *   rightLabel?: string,
 *   earlierSide?: string,
 * }} [sides]
 * @returns {boolean}
 */
export function compareExplainAnswerIsGrounded(answer, sides = {}) {
  const text = String(answer ?? "").trim();
  if (text.length < 40) return false;
  if (/^these are the differences between/i.test(text)) return false;
  if ((text.match(/document has "/gi) || []).length >= 3) return false;
  if ((text.match(/^\s*- /gm) || []).length >= 4) return false;
  const sentences = text.split(/[.!?](?:\s|$)/).filter((part) => part.trim());
  if (!/^TLDR:/im.test(text) && sentences.length < 2) return false;
  const left = String(sides.leftText ?? "");
  const right = String(sides.rightText ?? "");
  if (!left && !right) return true;
  if (compareExplainAnswerSwapsVersions(text, sides)) return false;
  const unique = uniqueCompareTerms(
    distinctiveCompareTerms(left),
    distinctiveCompareTerms(right),
  );
  const needles = [...unique.leftOnly, ...unique.rightOnly]
    .slice(0, 8)
    .map((term) => term.toLowerCase());
  if (!needles.length) return true;
  const haystack = text.toLowerCase();
  return needles.some((needle) => haystack.includes(needle));
}

/**
 * Keep a usable model summary, adding a TLDR line when the model omitted one.
 * @param {string} answer
 * @param {string} fallback
 * @returns {string}
 */
export function normalizeCompareExplainAnswer(answer, fallback) {
  const text = String(answer ?? "").trim();
  if (!text) return String(fallback ?? "");
  if (/^TLDR:/im.test(text)) return text;
  const tldr = String(fallback ?? "")
    .split("\n")
    .find((line) => /^TLDR:/i.test(line));
  return tldr ? `${tldr}\n\n${text}` : text;
}

/**
 * @param {{
 *   leftText: string,
 *   rightText: string,
 *   leftLabel?: string,
 *   rightLabel?: string,
 * }} sides
 * @returns {{ identical: boolean, prompt: string, truncated: boolean, explanation: string, hunks: CompareHunk[] }}
 */
export function buildCompareExplainPrompt(sides) {
  const described = describeCompareChanges(sides);
  if (described.identical) {
    return {
      identical: true,
      prompt: "",
      truncated: false,
      explanation: described.text,
      hunks: [],
    };
  }
  const order = compareExplainOrder(sides);
  const brief = buildCompareExplainBrief(sides);
  const historyCompare = order.earlierSide === "right";
  const prompt = [
    "Write a TLDR line, then one or two short paragraphs explaining how the later document differs from the earlier document.",
    historyCompare
      ? `The previous version is the ${order.earlierLabel} on the right pane. It is the earlier text.`
      : `The earlier text is the ${order.earlierLabel} on the left pane.`,
    historyCompare
      ? `The latest version is the ${order.laterLabel} on the left pane. It is the later text.`
      : `The later text is the ${order.laterLabel} on the right pane.`,
    historyCompare
      ? "Explain how the latest current document changes the previous version."
      : `Explain how the ${order.laterLabel} changes the ${order.earlierLabel}.`,
    "Do not swap previous and latest. Do not treat the left pane as the original unless it is labeled as the earlier text.",
    "Attribute every quoted or paraphrased detail to the version that actually contains it.",
    "Focus on meaning, tone, and content. Do not list word-by-word substitutions.",
    "Use only the passages below. Do not invent other differences.",
    brief.truncated
      ? "The passage list below was truncated to fit the on-device model."
      : "",
    brief.text,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    identical: false,
    prompt,
    truncated: brief.truncated,
    explanation: described.text,
    hunks: described.hunks,
  };
}

/**
 * Labels for the two compare panes from the current preview mode.
 * @param {string} [mode]
 * @returns {{ leftLabel: string, rightLabel: string }}
 */
export function compareExplainLabels(mode) {
  if (mode === "proofread") {
    return { leftLabel: "Original", rightLabel: "Suggested corrections" };
  }
  if (mode === "write") {
    return { leftLabel: "Current document", rightLabel: "Generated Markdown" };
  }
  if (mode === "rewrite") {
    return { leftLabel: "Original", rightLabel: "Suggested rewrite" };
  }
  return { leftLabel: "Current document", rightLabel: "Compared version" };
}

/**
 * Pane labels plus which side is the earlier text.
 * History compare keeps the latest document on the left and the previous
 * version on the right. Proofread, write, and rewrite keep the earlier text
 * on the left.
 * @param {string} [mode]
 * @returns {{
 *   leftLabel: string,
 *   rightLabel: string,
 *   earlierSide: "left"|"right",
 * }}
 */
export function compareExplainContext(mode) {
  const labels = compareExplainLabels(mode);
  const earlierOnLeft =
    mode === "proofread" || mode === "write" || mode === "rewrite";
  return {
    ...labels,
    earlierSide: earlierOnLeft ? "left" : "right",
  };
}
