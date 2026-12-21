import { setRootVars, setRule } from "../lib/dynamic-style.js";
import {
  getCompareLeftLineNos,
  getCompareRightLineNos,
  isCompareAlignActive,
} from "./compare-align.js";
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
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) === 10) n += 1;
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
  const editorLines = sourceLineCount(editor.value);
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
