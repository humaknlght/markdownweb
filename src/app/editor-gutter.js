import { clearRule, setRootVars, setRule } from "../lib/dynamic-style.js";
import {
  getCompareLeftLineNos,
  getCompareRightLineNos,
  isCompareAlignActive,
} from "./compare-align.js";
import { EDITOR_GUTTER_FULL_MAX } from "./constants.js";
import { hooks } from "./hooks.js";
import {
  aiProofEditor,
  aiProofEditorWrap,
  aiProofGutterInner,
  editor,
  editorGutterInner,
} from "./state.js";

/** @type {CanvasRenderingContext2D | null} */
let measureCtx = null;
let gutterRaf = 0;
let lastEditorKey = "";
let lastProofKey = "";
let lastDigits = 0;
let lastEditorScroll = -1;
let lastProofScroll = -1;
/** @type {"full" | "hidden" | "window"} */
let gutterMode = "full";
/** @type {{ value: string, lines: number } | null} */
let lineCountCache = null;
/** @type {{ el: HTMLElement, lines: number, rowHeight: number } | null} */
let gutterWindow = null;
const WINDOW_OVERSCAN = 5;

function isCompareActive() {
  return (
    document.body.dataset.aiProofPreview === "1" &&
    Boolean(aiProofEditorWrap) &&
    !aiProofEditorWrap.hidden
  );
}

/** @param {string} value */
export function sourceLineCount(value) {
  if (!value) return 1;
  let n = 1;
  for (let i = value.indexOf("\n"); i !== -1; i = value.indexOf("\n", i + 1)) {
    n += 1;
  }
  return n;
}

/** @param {number} lines */
export function gutterDigitCount(lines) {
  return Math.max(2, String(Math.max(1, lines)).length);
}

/**
 * @param {HTMLTextAreaElement} textarea
 * @returns {number}
 */
function contentBoxWidth(textarea) {
  const cs = getComputedStyle(textarea);
  const pad =
    (Number.parseFloat(cs.paddingLeft) || 0) +
    (Number.parseFloat(cs.paddingRight) || 0);
  return Math.max(0, textarea.clientWidth - pad);
}

/**
 * @param {HTMLTextAreaElement} textarea
 * @returns {number}
 */
function monoChWidth(textarea) {
  const cs = getComputedStyle(textarea);
  if (!measureCtx) {
    const canvas = document.createElement("canvas");
    measureCtx = canvas.getContext("2d");
  }
  if (!measureCtx) return 8;
  measureCtx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  return Math.max(1, measureCtx.measureText("0").width);
}

/**
 * @param {HTMLTextAreaElement} textarea
 * @param {HTMLElement} inner
 * @param {string} widthVar
 */
function gutterMetricsKey(textarea, inner, widthVar) {
  const cs = getComputedStyle(textarea);
  return [
    textarea.value,
    textarea.clientWidth,
    cs.paddingLeft,
    cs.paddingRight,
    cs.paddingTop,
    cs.fontFamily,
    cs.fontSize,
    cs.lineHeight,
    cs.tabSize,
    cs.whiteSpace,
    cs.overflowWrap,
    document.documentElement.dataset.lineWrap || "",
    inner.childElementCount,
    widthVar,
    isCompareAlignActive() ? "compare" : "",
  ].join("|");
}

/**
 * @param {HTMLElement} inner
 * @param {string} value
 * @param {Array<number | null> | null} [lineNos]
 */
function fillGutterRows(inner, value, lineNos = null) {
  const lines = value.length ? value.split("\n") : [""];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < lines.length; i++) {
    const row = document.createElement("div");
    row.className = "editor-gutter-row";
    const num = document.createElement("span");
    num.className = "editor-gutter-num";
    const lineNo = lineNos ? lineNos[i] : i + 1;
    num.textContent = lineNo == null ? "" : String(lineNo);
    const src = document.createElement("span");
    src.className = "editor-gutter-src";
    src.textContent = lines[i];
    row.append(num, src);
    frag.appendChild(row);
  }
  inner.replaceChildren(frag);
}

/** @param {string} value */
function cachedLineCount(value) {
  if (lineCountCache?.value !== value) {
    lineCountCache = { value, lines: sourceLineCount(value) };
  }
  return lineCountCache.lines;
}

/** @param {number} length */
function pickGutterMode(length) {
  if (length <= EDITOR_GUTTER_FULL_MAX || isCompareActive()) return "full";
  return document.documentElement.dataset.lineWrap === "off"
    ? "window"
    : "hidden";
}

/** Switch modes and invalidate anything the previous one cached. */
function setGutterMode(mode) {
  if (mode === gutterMode) return;
  gutterMode = mode;
  editorGutterInner.replaceChildren();
  gutterWindow = null;
  lastEditorKey = "";
  lastDigits = 0;
  clearRule(".editor-gutter-window");
  const gutter = editorGutterInner.parentElement;
  if (gutter) gutter.hidden = mode === "hidden";
  if (mode === "hidden") editor.dataset.noGutter = "1";
  else delete editor.dataset.noGutter;
  if (mode === "full") lineCountCache = null;
  else if (aiProofGutterInner && lastProofKey) {
    aiProofGutterInner.replaceChildren();
    lastProofKey = "";
  }
}

/** @param {number} lines */
function prepareGutterWindow(lines) {
  const cs = getComputedStyle(editor);
  let rowHeight = Number.parseFloat(cs.lineHeight) || 21.7;
  const content =
    editor.scrollHeight -
    (Number.parseFloat(cs.paddingTop) || 0) -
    (Number.parseFloat(cs.paddingBottom) || 0);
  // Browsers round each row; scrollHeight gives the pitch the textarea uses.
  const measured = content / lines;
  if (
    editor.scrollHeight > editor.clientHeight &&
    Math.abs(measured - rowHeight) < 1
  ) {
    rowHeight = measured;
  }
  let el = gutterWindow?.el;
  if (!el) {
    el = document.createElement("div");
    el.className = "editor-gutter-row editor-gutter-window";
    editorGutterInner.replaceChildren(el);
  }
  setRule(".editor-gutter-window", { "line-height": `${rowHeight}px` });
  gutterWindow = { el, lines, rowHeight };
}

/** @param {number} top */
function drawGutterWindow(top) {
  if (!gutterWindow) return;
  const { el, lines, rowHeight } = gutterWindow;
  const first = Math.min(
    lines - 1,
    Math.max(0, Math.floor(top / rowHeight) - WINDOW_OVERSCAN),
  );
  const count =
    Math.ceil((editor.clientHeight || 800) / rowHeight) + 2 * WINDOW_OVERSCAN;
  const end = Math.min(lines, first + count);
  const nums = [];
  for (let i = first; i < end; i++) nums.push(i + 1);
  el.textContent = nums.join("\n");
  setRule("#editor-gutter-inner", {
    transform: `translateY(${first * rowHeight - top}px)`,
  });
}

function applyGutterChrome(digits, editorSrcWidth, proofSrcWidth) {
  const ch = editor ? monoChWidth(editor) : 8;
  const width = Math.ceil(digits * ch + 19);
  /** @type {Record<string, string | null>} */
  const vars = {
    "--editor-gutter-digits": String(digits),
    "--editor-gutter-width": `${width}px`,
    "--editor-gutter-src-width": `${Math.max(0, editorSrcWidth)}px`,
  };
  if (proofSrcWidth != null) {
    vars["--ai-proof-gutter-src-width"] = `${Math.max(0, proofSrcWidth)}px`;
  } else {
    vars["--ai-proof-gutter-src-width"] = null;
  }
  setRootVars(vars);
}

export function syncEditorGutterScroll() {
  if (!editor || !editorGutterInner) return;
  const top = editor.scrollTop;
  if (top === lastEditorScroll) return;
  lastEditorScroll = top;
  if (gutterMode === "hidden") return;
  if (gutterMode === "window") {
    drawGutterWindow(top);
    return;
  }
  setRule("#editor-gutter-inner", {
    transform: `translateY(${-top}px)`,
  });
}

export function syncProofGutterScroll() {
  if (!aiProofEditor || !aiProofGutterInner) return;
  const top = aiProofEditor.scrollTop;
  if (top === lastProofScroll) return;
  lastProofScroll = top;
  setRule("#ai-proof-gutter-inner", {
    transform: `translateY(${-top}px)`,
  });
}

export function refreshEditorGutters() {
  if (!editor || !editorGutterInner) return;
  const compare = isCompareActive();
  const value = editor.value;
  const mode = pickGutterMode(value.length);
  setGutterMode(mode);
  if (mode === "hidden") return;
  const editorLines =
    mode === "window" ? cachedLineCount(value) : sourceLineCount(value);
  if (mode === "window") {
    lastDigits = gutterDigitCount(editorLines);
    applyGutterChrome(lastDigits, contentBoxWidth(editor), null);
    prepareGutterWindow(editorLines);
    lastEditorScroll = -1;
    syncEditorGutterScroll();
    return;
  }
  const proofLines =
    compare && aiProofEditor ? sourceLineCount(aiProofEditor.value) : 0;
  const digits = gutterDigitCount(Math.max(editorLines, proofLines, 1));

  // First pass: size the gutter so padding (and wrap) settle before measuring.
  if (digits !== lastDigits) {
    applyGutterChrome(
      digits,
      contentBoxWidth(editor),
      compare && aiProofEditor ? contentBoxWidth(aiProofEditor) : null,
    );
    lastDigits = digits;
    void editor.offsetWidth;
  }

  const editorSrcWidth = contentBoxWidth(editor);
  const proofSrcWidth =
    compare && aiProofEditor ? contentBoxWidth(aiProofEditor) : null;
  applyGutterChrome(digits, editorSrcWidth, proofSrcWidth);

  const editorKey = gutterMetricsKey(
    editor,
    editorGutterInner,
    String(editorSrcWidth),
  );
  if (editorKey !== lastEditorKey) {
    fillGutterRows(
      editorGutterInner,
      editor.value,
      isCompareAlignActive() ? getCompareLeftLineNos() : null,
    );
    lastEditorKey = gutterMetricsKey(
      editor,
      editorGutterInner,
      String(editorSrcWidth),
    );
  }

  if (compare && aiProofEditor && aiProofGutterInner) {
    const proofKey = gutterMetricsKey(
      aiProofEditor,
      aiProofGutterInner,
      String(proofSrcWidth),
    );
    if (proofKey !== lastProofKey) {
      fillGutterRows(
        aiProofGutterInner,
        aiProofEditor.value,
        getCompareRightLineNos(),
      );
      lastProofKey = gutterMetricsKey(
        aiProofEditor,
        aiProofGutterInner,
        String(proofSrcWidth),
      );
    }
  } else if (aiProofGutterInner && lastProofKey) {
    aiProofGutterInner.replaceChildren();
    lastProofKey = "";
  }

  lastEditorScroll = -1;
  lastProofScroll = -1;
  syncEditorGutterScroll();
  if (compare) syncProofGutterScroll();
}

export function scheduleEditorGutters() {
  if (gutterRaf) return;
  gutterRaf = requestAnimationFrame(() => {
    gutterRaf = 0;
    refreshEditorGutters();
  });
}

export function setupEditorGutters() {
  refreshEditorGutters();
  document.fonts?.addEventListener?.("loadingdone", () => {
    lastEditorKey = "";
    lastProofKey = "";
    lastDigits = 0;
    refreshEditorGutters();
  });
}

hooks.refreshEditorGutters = refreshEditorGutters;
hooks.scheduleEditorGutters = scheduleEditorGutters;
hooks.syncEditorGutterScroll = syncEditorGutterScroll;
hooks.syncProofGutterScroll = syncProofGutterScroll;
hooks.setupEditorGutters = setupEditorGutters;
