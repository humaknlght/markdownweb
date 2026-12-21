import { setRule } from "../lib/dynamic-style.js";
import { STORAGE_KEYS } from "./constants.js";
import { hooks } from "./hooks.js";
import {
  aiProofEditor,
  aiProofEditorWrap,
  aiProofHighlight,
  aiProofHighlightCode,
  editor,
  lineWrapBtn,
  panes,
  preview,
  previewPane,
  state,
  syncScrollBtn,
} from "./state.js";

const LINE_MIRROR_SELECTOR = ".line-mirror";
/** Scroll events this soon after preview input count as the user's. */
const PREVIEW_USER_SCROLL_MS = 250;
const PREVIEW_SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);

/** Note user scroll input on the preview; the preview now leads sync. */
export function markPreviewUserScroll() {
  state.previewUserScrollAt = performance.now();
  state.syncScrollLeader = "preview";
  // The user moved on; restoring an older position would fight them.
  state.previewScrollAnchor = null;
}

export function markEditorLeads() {
  state.syncScrollLeader = "editor";
  state.previewScrollAnchor = null;
}

/** @param {KeyboardEvent} e */
export function isPreviewScrollKey(e) {
  return PREVIEW_SCROLL_KEYS.has(e.key);
}

export function previewUserScrolledRecently(now = performance.now()) {
  return (
    state.previewPointerHeld ||
    now - state.previewUserScrollAt < PREVIEW_USER_SCROLL_MS
  );
}

export function scrollRatio(el) {
  const max = el.scrollHeight - el.clientHeight;
  if (max <= 0) return 0;
  return el.scrollTop / max;
}

export function applyScrollRatio(el, ratio) {
  const max = el.scrollHeight - el.clientHeight;
  if (max <= 0) {
    el.scrollTop = 0;
    return;
  }
  el.scrollTop = ratio * max;
}

export function invalidateScrollAnchors() {
  state.scrollAnchors = null;
  state.editorLineTops = null;
}

/** True when `el` participates in preview layout (not slide-hidden or section-folded). */
export function previewNodeIsLaidOut(el) {
  return (
    Boolean(el) && !el.hidden && !el.closest("[hidden], .md-section-folded")
  );
}

export function offsetWithin(el, container) {
  const elRect = el.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  // Preview nodes live in the sandboxed iframe: getBoundingClientRect is
  // relative to the iframe viewport, so translate via the frame element into
  // the parent viewport before mapping into `#preview-pane` scroll space.
  let top = elRect.top;
  const owner = el?.ownerDocument;
  if (owner && owner !== document) {
    const frame = owner.defaultView?.frameElement;
    if (frame) {
      top += frame.getBoundingClientRect().top;
    }
  }
  return top - containerRect.top + container.scrollTop;
}

export function ensureLineMirror() {
  if (state.lineMirror) return state.lineMirror;
  state.lineMirror = document.createElement("div");
  state.lineMirror.className = "line-mirror";
  state.lineMirror.setAttribute("aria-hidden", "true");
  document.body.appendChild(state.lineMirror);
  return state.lineMirror;
}

/** @type {{ value: string, metrics: string, tops: number[] } | null} */
let lineTopsCache = null;

// A web font swap changes glyph widths without changing computed styles.
document.fonts?.addEventListener?.("loadingdone", () => {
  lineTopsCache = null;
});

/** Pixel offset of each source line start inside the editor (handles wrapping). */
export function measureEditorLineTops() {
  const cs = getComputedStyle(editor);
  const value = editor.value;
  // Preview relayouts invalidate scroll anchors many times while a document
  // loads; line tops only move when the editor text or its text box changes.
  const metrics = [
    editor.clientWidth,
    cs.fontFamily,
    cs.fontSize,
    cs.fontWeight,
    cs.fontStyle,
    cs.fontVariant,
    cs.letterSpacing,
    cs.lineHeight,
    cs.textTransform,
    cs.wordSpacing,
    cs.textIndent,
    cs.tabSize,
    cs.whiteSpace,
    cs.overflowWrap,
    cs.wordWrap,
    cs.paddingTop,
    cs.paddingRight,
    cs.paddingBottom,
    cs.paddingLeft,
    cs.borderTopWidth,
    cs.borderRightWidth,
    cs.borderBottomWidth,
    cs.borderLeftWidth,
    cs.boxSizing,
  ].join("|");
  if (
    lineTopsCache &&
    lineTopsCache.value === value &&
    lineTopsCache.metrics === metrics
  ) {
    return lineTopsCache.tops;
  }
  const tops = measureEditorLineTopsUncached(cs, value);
  lineTopsCache = { value, metrics, tops };
  return tops;
}

/**
 * @param {CSSStyleDeclaration} cs
 * @param {string} value
 */
function measureEditorLineTopsUncached(cs, value) {
  const mirror = ensureLineMirror();
  // Match editor metrics so sync-scroll anchors stay aligned when wrapping changes.
  setRule(LINE_MIRROR_SELECTOR, {
    "box-sizing": cs.boxSizing,
    "border-top-width": cs.borderTopWidth,
    "border-right-width": cs.borderRightWidth,
    "border-bottom-width": cs.borderBottomWidth,
    "border-left-width": cs.borderLeftWidth,
    "font-family": cs.fontFamily,
    "font-size": cs.fontSize,
    "font-weight": cs.fontWeight,
    "font-style": cs.fontStyle,
    "font-variant": cs.fontVariant,
    "letter-spacing": cs.letterSpacing,
    "line-height": cs.lineHeight,
    "text-transform": cs.textTransform,
    "word-spacing": cs.wordSpacing,
    "text-indent": cs.textIndent,
    "padding-top": cs.paddingTop,
    "padding-right": cs.paddingRight,
    "padding-bottom": cs.paddingBottom,
    "padding-left": cs.paddingLeft,
    "tab-size": cs.tabSize,
    "white-space": cs.whiteSpace,
    "overflow-wrap": cs.overflowWrap,
    "word-wrap": cs.wordWrap,
    width: `${editor.clientWidth}px`,
  });

  const lines = value.split("\n");
  mirror.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const line of lines) {
    const row = document.createElement("div");
    row.textContent = line || " ";
    frag.appendChild(row);
  }
  mirror.appendChild(frag);
  return Array.from(mirror.children, (row) => row.offsetTop);
}

export function buildScrollAnchors() {
  const lineTops = measureEditorLineTops();
  state.editorLineTops = lineTops;
  const anchors = [{ editor: 0, preview: 0 }];

  for (const el of preview.querySelectorAll("[data-source-line]")) {
    if (!previewNodeIsLaidOut(el)) continue;
    const line = Number(el.getAttribute("data-source-line"));
    if (!Number.isFinite(line) || line < 1 || line > lineTops.length) continue;
    const previewTop = offsetWithin(el, previewPane);
    anchors.push({
      editor: lineTops[line - 1],
      preview: previewTop,
    });

    const endLine = Number(el.getAttribute("data-source-line-end"));
    if (
      Number.isFinite(endLine) &&
      endLine > line &&
      endLine <= lineTops.length
    ) {
      anchors.push({
        editor: lineTops[endLine - 1],
        preview: previewTop + el.offsetHeight,
      });
    }
  }

  // Use max scrollTop (not scrollHeight) so both panes reach their bottoms
  // together — client heights differ, so scrollHeight end-points desync.
  anchors.push({
    editor: Math.max(0, editor.scrollHeight - editor.clientHeight),
    preview: Math.max(0, previewPane.scrollHeight - previewPane.clientHeight),
  });

  anchors.sort((a, b) => a.editor - b.editor || a.preview - b.preview);

  const deduped = [];
  for (const anchor of anchors) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.editor - anchor.editor) < 0.5) continue;
    if (prev && anchor.preview < prev.preview) {
      deduped.push({ editor: anchor.editor, preview: prev.preview });
    } else {
      deduped.push(anchor);
    }
  }
  return deduped;
}

export function getScrollAnchors() {
  if (!state.scrollAnchors) state.scrollAnchors = buildScrollAnchors();
  return state.scrollAnchors;
}

export function interpolateAnchor(position, anchors, fromKey, toKey) {
  if (!anchors.length) return 0;
  if (position <= anchors[0][fromKey]) return anchors[0][toKey];
  const last = anchors[anchors.length - 1];
  if (position >= last[fromKey]) return last[toKey];

  let lo = 0;
  let hi = anchors.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (anchors[mid][fromKey] <= position) lo = mid;
    else hi = mid;
  }

  const a = anchors[lo];
  const b = anchors[hi];
  const span = b[fromKey] - a[fromKey];
  if (span <= 0) return a[toKey];
  return a[toKey] + ((position - a[fromKey]) / span) * (b[toKey] - a[toKey]);
}

export function clampScrollTop(el, top) {
  const max = Math.max(0, el.scrollHeight - el.clientHeight);
  el.scrollTop = Math.min(Math.max(0, top), max);
}

export function beginSyncDriver(driver) {
  state.syncScrollDriver = driver;
  window.clearTimeout(state.syncScrollUnlockTimer);
  state.syncScrollUnlockTimer = window.setTimeout(() => {
    state.syncScrollDriver = null;
  }, 80);
}

export function setSyncScroll(enabled, { persist = true } = {}) {
  state.syncScrollEnabled = Boolean(enabled);
  syncScrollBtn.setAttribute("aria-pressed", String(state.syncScrollEnabled));
  const syncLabel = state.syncScrollEnabled ? "Unsync scroll" : "Sync scroll";
  syncScrollBtn.title = syncLabel;
  syncScrollBtn.setAttribute("aria-label", syncLabel);
  if (persist) {
    try {
      localStorage.setItem(
        STORAGE_KEYS.syncScroll,
        state.syncScrollEnabled ? "1" : "0",
      );
    } catch {
      /* storage may be unavailable */
    }
  }
  if (state.syncScrollEnabled) {
    invalidateScrollAnchors();
    syncPreviewFromEditor();
    hooks.revealPreviewForEditorCaret();
  }
}

export function setLineWrap(enabled, { persist = true } = {}) {
  state.lineWrapEnabled = Boolean(enabled);
  document.documentElement.dataset.lineWrap = state.lineWrapEnabled
    ? "on"
    : "off";
  hooks.syncPreviewFrameChrome?.();
  hooks.schedulePreviewFrameHeight?.();
  if (lineWrapBtn) {
    lineWrapBtn.setAttribute("aria-pressed", String(state.lineWrapEnabled));
    const wrapLabel = state.lineWrapEnabled ? "Unwrap lines" : "Wrap lines";
    lineWrapBtn.title = wrapLabel;
    lineWrapBtn.setAttribute("aria-label", wrapLabel);
  }
  if (persist) {
    try {
      localStorage.setItem(
        STORAGE_KEYS.lineWrap,
        state.lineWrapEnabled ? "1" : "0",
      );
    } catch {
      /* storage may be unavailable */
    }
  }
  invalidateScrollAnchors();
  hooks.syncEditorHighlightScroll({ insets: true });
  hooks.refreshEditorGutters?.();
  if (state.syncScrollEnabled) {
    syncPreviewFromEditor();
    hooks.revealPreviewForEditorCaret();
  }
}

export function isProofreadPreviewActive() {
  return (
    document.body.dataset.aiProofPreview === "1" &&
    Boolean(aiProofEditor) &&
    Boolean(aiProofEditorWrap) &&
    !aiProofEditorWrap.hidden
  );
}

export function syncProofEditorHighlightScroll() {
  if (!aiProofEditor || !aiProofHighlight || !aiProofHighlightCode) return;
  setRule("#ai-proof-highlight code", {
    transform: `translate(${-aiProofEditor.scrollLeft}px, ${-aiProofEditor.scrollTop}px)`,
  });
  hooks.syncProofGutterScroll?.();
}

export function syncPreviewFromEditor() {
  if (!state.syncScrollEnabled || state.syncScrollDriver === "preview") return;
  if (
    panes.classList.contains("editor-collapsed") ||
    panes.classList.contains("preview-collapsed")
  ) {
    return;
  }
  // Proofread replaces the rendered preview with a second editor — ratio-sync
  // that pane so Sync scroll still couples left and right.
  if (isProofreadPreviewActive()) {
    beginSyncDriver("editor");
    applyScrollRatio(aiProofEditor, scrollRatio(editor));
    syncProofEditorHighlightScroll();
    return;
  }
  if (state.currentView === "slides") {
    beginSyncDriver("editor");
    hooks.syncSlidesFromEditor({ preferCaret: false });
    return;
  }
  beginSyncDriver("editor");
  let target;
  if (editor.scrollTop <= 0) {
    // Anchors always start at { editor: 0, preview: 0 } and ratio sync gives 0,
    // so skip measuring every line (common right after a document opens).
    target = 0;
  } else {
    const anchors = getScrollAnchors();
    target =
      anchors.length >= 2
        ? interpolateAnchor(editor.scrollTop, anchors, "editor", "preview")
        : scrollRatio(editor) *
          Math.max(0, previewPane.scrollHeight - previewPane.clientHeight);
  }
  if (typeof hooks.adjustPreviewScrollForVisibleCaret === "function") {
    target = hooks.adjustPreviewScrollForVisibleCaret(target);
  }
  clampScrollTop(previewPane, target);
}

/**
 * @param {{ force?: boolean }} [opts] `force` maps even while Mermaid is
 *   pending (used once its layout has settled).
 */
export function syncEditorFromPreview({ force = false } = {}) {
  if (!state.syncScrollEnabled || state.syncScrollDriver === "editor") return;
  if (
    panes.classList.contains("editor-collapsed") ||
    panes.classList.contains("preview-collapsed")
  ) {
    return;
  }
  // Preview height is mid-flight while Mermaid paints; mapping back into the
  // editor causes the up/down jitter seen when typing at the end of diagram-heavy docs.
  // A large diagram can stay pending for seconds, so user scrolls still map.
  if (
    !force &&
    hooks.mermaidPreviewUnsettled() &&
    !previewUserScrolledRecently()
  ) {
    return;
  }
  if (isProofreadPreviewActive()) {
    beginSyncDriver("preview");
    applyScrollRatio(editor, scrollRatio(aiProofEditor));
    hooks.syncEditorHighlightScroll();
    return;
  }
  // In slides mode the active slide follows the editor caret/viewport. Reverse
  // sync would scroll the editor and then re-resolve the slide from the
  // viewport top — often jumping back to an earlier slide still on screen.
  if (state.currentView === "slides") return;
  beginSyncDriver("preview");
  const anchors = getScrollAnchors();
  if (anchors.length >= 2) {
    clampScrollTop(
      editor,
      interpolateAnchor(previewPane.scrollTop, anchors, "preview", "editor"),
    );
  } else {
    applyScrollRatio(editor, scrollRatio(previewPane));
  }
}

/**
 * When the user leads from the preview, remember the first block at or below
 * the viewport top so a Mermaid swap above it cannot shift what they see.
 */
export function capturePreviewScrollAnchor() {
  if (!state.syncScrollEnabled || state.syncScrollLeader !== "preview") return;
  // Later passes (fluid relayout) run after earlier SVGs shifted the page;
  // keep the position the user actually left.
  if (state.previewScrollAnchor) return;
  const top = previewPane.scrollTop;
  for (const el of preview.querySelectorAll("[data-source-line]")) {
    if (!previewNodeIsLaidOut(el)) continue;
    const elTop = offsetWithin(el, previewPane);
    if (elTop >= top - 1) {
      state.previewScrollAnchor = { el, offset: elTop - top };
      return;
    }
  }
}

/**
 * Put the captured block back at its viewport offset. The anchor is kept until
 * the user scrolls or edits again: SVG sizing and frame height settle over
 * several frames after the swap, and each settle must restore it.
 */
function restorePreviewScrollAnchor() {
  const anchor = state.previewScrollAnchor;
  if (!anchor) return;
  if (!anchor.el.isConnected || !previewNodeIsLaidOut(anchor.el)) {
    state.previewScrollAnchor = null;
    return;
  }
  const contentTop = offsetWithin(anchor.el, previewPane);
  let target = contentTop - anchor.offset;
  // Content above the block can shrink (a Mermaid fence shows raw source while
  // pending and becomes a shorter SVG). Then the block sits above the offset
  // the user had, and the clamp would send the pane to the document top. Pin
  // the block to the top of the viewport instead.
  if (target < 0) target = Math.max(0, contentTop);
  beginSyncDriver("preview");
  clampScrollTop(previewPane, target);
}

/**
 * Re-align panes after preview layout changes (Mermaid SVGs, frame height).
 * Follows whichever pane the user last moved, so a preview the user scrolled
 * while diagrams were pending does not jump back to the editor position.
 */
export function resyncAfterPreviewLayout() {
  invalidateScrollAnchors();
  if (state.syncScrollLeader === "preview") {
    restorePreviewScrollAnchor();
    beginSyncDriver("preview");
    syncEditorFromPreview({ force: true });
    return;
  }
  beginSyncDriver("editor");
  syncPreviewFromEditor();
  hooks.revealPreviewForEditorCaret();
}

/** 1-based source line of the editor caret (or selection start). */

hooks.scrollRatio = scrollRatio;
hooks.applyScrollRatio = applyScrollRatio;
hooks.invalidateScrollAnchors = invalidateScrollAnchors;
hooks.previewNodeIsLaidOut = previewNodeIsLaidOut;
hooks.offsetWithin = offsetWithin;
hooks.ensureLineMirror = ensureLineMirror;
hooks.measureEditorLineTops = measureEditorLineTops;
hooks.buildScrollAnchors = buildScrollAnchors;
hooks.getScrollAnchors = getScrollAnchors;
hooks.interpolateAnchor = interpolateAnchor;
hooks.clampScrollTop = clampScrollTop;
hooks.beginSyncDriver = beginSyncDriver;
hooks.setSyncScroll = setSyncScroll;
hooks.setLineWrap = setLineWrap;
hooks.isProofreadPreviewActive = isProofreadPreviewActive;
hooks.syncProofEditorHighlightScroll = syncProofEditorHighlightScroll;
hooks.syncPreviewFromEditor = syncPreviewFromEditor;
hooks.syncEditorFromPreview = syncEditorFromPreview;
