import {
  alignCompareLines,
  equalizeCompareRowHeights,
  paddedOffsetToReal,
  paddedSideFromRows,
  padHighlightHtml,
  realOffsetToPadded,
  unpadCompareText,
} from "../lib/compare-align.js";
import { hooks } from "./hooks.js";
import {
  aiProofEditor,
  aiProofEditorWrap,
  aiProofGutterInner,
  editor,
  editorGutterInner,
  state,
} from "./state.js";

let applyingAlign = false;
/** @type {import("../lib/compare-align.js").ComparePaddedSide | null} */
let leftPadded = null;
/** @type {import("../lib/compare-align.js").ComparePaddedSide | null} */
let rightPadded = null;
let rightRealText = "";

export function isCompareAlignActive() {
  return (
    document.body.dataset.aiProofPreview === "1" &&
    Boolean(aiProofEditorWrap) &&
    !aiProofEditorWrap.hidden
  );
}

export function getEditorDocument() {
  const value = String(editor?.value ?? "");
  return isCompareAlignActive() ? unpadCompareText(value) : value;
}

export function getCompareRightDocument() {
  if (!isCompareAlignActive()) return String(aiProofEditor?.value ?? "");
  return rightRealText;
}

export function getCompareLeftLineNos() {
  return leftPadded?.lineNos ?? null;
}

export function getCompareRightLineNos() {
  return rightPadded?.lineNos ?? null;
}

/**
 * @param {string} html
 * @param {"left"|"right"} side
 */
export function padCompareHighlightHtml(html, side) {
  if (!isCompareAlignActive()) return html;
  const padded = side === "left" ? leftPadded : rightPadded;
  if (!padded) return html;
  return padHighlightHtml(html, padded);
}

function measureGutterHeights(inner) {
  if (!inner) return [];
  return [...inner.children].map((row) => row.getBoundingClientRect().height);
}

function lineHeightPx(textarea) {
  const raw = Number.parseFloat(getComputedStyle(textarea).lineHeight);
  return Number.isFinite(raw) && raw > 0 ? raw : 21.7;
}

/**
 * @param {string} realRight
 */
export function setCompareRightDocument(realRight) {
  rightRealText = String(realRight ?? "");
}

export function clearCompareAlignment() {
  leftPadded = null;
  rightPadded = null;
  rightRealText = "";
  if (!editor) return;
  const real = unpadCompareText(editor.value);
  if (real !== editor.value) {
    const start = paddedOffsetToReal(editor.value, editor.selectionStart);
    const end = paddedOffsetToReal(editor.value, editor.selectionEnd);
    state.suppressEditorInput = true;
    editor.value = real;
    editor.setSelectionRange(start, end);
    state.suppressEditorInput = false;
  }
}

function writePaddedEditor(padded, realStart, realEnd) {
  if (!editor) return;
  const nextStart = realOffsetToPadded(padded, realStart);
  const nextEnd = realOffsetToPadded(padded, realEnd);
  if (editor.value !== padded) {
    state.suppressEditorInput = true;
    editor.value = padded;
    state.suppressEditorInput = false;
  }
  editor.setSelectionRange(nextStart, nextEnd);
}

/**
 * Align the live editor and the compare pane so matching lines share a row.
 * @param {{ remeasure?: boolean }} [opts]
 */
export function syncCompareAlignment({ remeasure = true } = {}) {
  if (!isCompareAlignActive() || !editor || !aiProofEditor || applyingAlign) {
    return;
  }
  applyingAlign = true;
  try {
    const realLeft = unpadCompareText(editor.value);
    const realRight = rightRealText;
    const rows = alignCompareLines(realLeft, realRight);
    leftPadded = paddedSideFromRows(rows, "left");
    rightPadded = paddedSideFromRows(rows, "right");

    const realStart = paddedOffsetToReal(
      editor.value,
      editor.selectionStart ?? 0,
    );
    const realEnd = paddedOffsetToReal(editor.value, editor.selectionEnd ?? 0);
    writePaddedEditor(leftPadded.text, realStart, realEnd);
    if (aiProofEditor.value !== rightPadded.text) {
      aiProofEditor.value = rightPadded.text;
    }

    if (remeasure) {
      hooks.refreshEditorGutters?.();
      const leftHeights = measureGutterHeights(editorGutterInner);
      const rightHeights = measureGutterHeights(aiProofGutterInner);
      if (
        leftHeights.length === leftPadded.lineNos.length &&
        rightHeights.length === rightPadded.lineNos.length
      ) {
        const equalized = equalizeCompareRowHeights(
          leftPadded,
          rightPadded,
          leftHeights,
          rightHeights,
          lineHeightPx(editor),
        );
        leftPadded = equalized.left;
        rightPadded = equalized.right;
        writePaddedEditor(leftPadded.text, realStart, realEnd);
        if (aiProofEditor.value !== rightPadded.text) {
          aiProofEditor.value = rightPadded.text;
        }
        hooks.refreshEditorGutters?.();
      }
    }
  } finally {
    applyingAlign = false;
  }
}

hooks.syncCompareAlignment = syncCompareAlignment;
hooks.getEditorDocument = getEditorDocument;
