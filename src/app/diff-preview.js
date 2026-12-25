import { clearRule, setRootVars, setRule } from "../lib/dynamic-style.js";
import {
  applyBeforeDiffMarksToHighlightHtml,
  applyDiffMarksToHighlightHtml,
} from "../lib/text-diff.js";
import {
  trustedSanitizedHtml,
  trustedStaticHtml,
} from "../lib/trusted-html.js";
import {
  clearCompareAlignment,
  getEditorDocument,
  padCompareHighlightHtml,
  setCompareRightDocument,
  syncCompareAlignment,
} from "./compare-align.js";
import { EDITOR_HIGHLIGHT_MAX } from "./constants.js";
import {
  refreshEditorGutters,
  syncProofGutterScroll,
} from "./editor-gutter.js";
import { hooks } from "./hooks.js";
import {
  aiProofEditor,
  aiProofEditorWrap,
  aiProofHighlight,
  aiProofHighlightCode,
  editor,
  formatBar,
  previewFrame,
  previewPane,
  state,
} from "./state.js";
import {
  collapseDataUris,
  DOMPurify,
  escapeHtml,
  highlightEditorMarkdown,
  hljs,
} from "./vendor-deps.js";

export const aiDiffPreviewCloseBtn = document.getElementById(
  "ai-diff-preview-close",
);
export const aiDiffPreviewTitlebar = document.getElementById(
  "ai-diff-preview-titlebar",
);
export const aiDiffPreviewTitle = document.getElementById(
  "ai-diff-preview-title",
);
export const aiDiffPreviewSubtitle = document.getElementById(
  "ai-diff-preview-subtitle",
);

/** Cached syntax highlight for the history snapshot on the right pane. */
let historyCompareRightHtml = "";
let historyCompareRightText = "";

/**
 * AI modes show `corrected` on the right and mark inserts against `original`.
 * History mode shows the older snapshot (`original`) on the right with delete
 * marks, and marks inserts on the live editor (`corrected`).
 * @param {string} original
 * @param {string} corrected
 * @param {{
 *   ariaLabel?: string,
 *   mode?: "proofread"|"history"|"write"|"rewrite",
 *   title?: string,
 *   subtitle?: string,
 * }} [opts]
 */
export function showDiffPreviewPane(original, corrected, opts = {}) {
  if (!aiProofEditorWrap || !aiProofEditor || !aiProofHighlightCode) return;
  const mode =
    opts.mode === "history" ||
    opts.mode === "write" ||
    opts.mode === "rewrite" ||
    opts.mode === "proofread"
      ? opts.mode
      : "proofread";
  // Diff replaces the rendered preview; leave slides/present first.
  if (hooks.isSlideNavView?.()) hooks.setView("edit");
  document.body.dataset.aiProofPreview = "1";
  document.body.dataset.diffPreview = mode;
  if (previewFrame) previewFrame.hidden = true;
  aiProofEditorWrap.hidden = false;
  updateDiffPreviewTitlebar(mode, opts);
  hooks.syncViewModeDiffAvailability?.();
  if (previewPane) {
    previewPane.setAttribute(
      "aria-label",
      opts.ariaLabel ||
        (mode === "history" ? "History comparison" : "Proofread result"),
    );
  }
  // AI compare: left editor is the original, right pane is the suggestion.
  // History compare: right pane is the older snapshot, left editor is current.
  const historyCompare = mode === "history";
  // Snapshots store expanded data-URI images; the editor holds collapsed
  // `…#id` tokens. Collapse the snapshot so both sides diff the same form.
  const text = historyCompare
    ? collapseDataUris(original ?? "")
    : String(corrected ?? "");
  const current = historyCompare
    ? getEditorDocument() || String(corrected ?? "")
    : String(corrected ?? "");
  aiProofEditor.value = text;
  setCompareRightDocument(text);
  historyCompareRightHtml = "";
  historyCompareRightText = "";
  let highlighted = "";
  if (text) {
    if (text.length > EDITOR_HIGHLIGHT_MAX) {
      highlighted = escapeHtml(text);
    } else {
      try {
        highlighted = highlightEditorMarkdown(text, hljs);
      } catch {
        highlighted = escapeHtml(text);
      }
    }
    if (historyCompare) {
      historyCompareRightHtml = highlighted;
      historyCompareRightText = text;
      highlighted = applyBeforeDiffMarksToHighlightHtml(
        highlighted,
        text,
        current,
      );
    } else {
      highlighted = applyDiffMarksToHighlightHtml(
        highlighted,
        original ?? "",
        text,
      );
    }
  }
  state.historyCompareBaseline = historyCompare ? text : null;
  syncCompareWrapWidth();
  syncCompareAlignment();
  hooks.updateEditorHighlight?.();
  setDiffPreviewHighlightHtml(padCompareHighlightHtml(highlighted, "right"));
  refreshEditorGutters();
  if (state.syncScrollEnabled) {
    hooks.syncPreviewFromEditor();
  } else {
    aiProofEditor.scrollTop = 0;
    hooks.syncProofEditorHighlightScroll();
  }
  hooks.syncCompareExplainUi?.();
}

/**
 * @param {{ restoreMarkdown?: boolean }} [opts]
 */
export function clearDiffPreviewPane({ restoreMarkdown = true } = {}) {
  const active =
    document.body.dataset.aiProofPreview === "1" ||
    document.body.dataset.diffPreview != null ||
    (aiProofEditorWrap && !aiProofEditorWrap.hidden);
  if (!active) {
    // Recover a blank right pane if Apply left the preview frame hidden.
    if (previewFrame?.hidden) previewFrame.hidden = false;
    return;
  }
  delete document.body.dataset.aiProofPreview;
  delete document.body.dataset.diffPreview;
  state.historyCompareBaseline = null;
  historyCompareRightHtml = "";
  historyCompareRightText = "";
  clearCompareAlignment();
  hooks.updateEditorHighlight?.();
  clearCompareWrapWidth();
  if (aiProofEditorWrap) aiProofEditorWrap.hidden = true;
  hideDiffPreviewTitlebar();
  if (aiProofEditor) aiProofEditor.value = "";
  if (aiProofHighlightCode) {
    aiProofHighlightCode.innerHTML = /** @type {string & TrustedHTML} */ (
      trustedStaticHtml("")
    );
  }
  if (previewFrame) previewFrame.hidden = false;
  if (previewPane) {
    previewPane.setAttribute("aria-label", "Rendered preview");
  }
  hooks.syncViewModeDiffAvailability?.();
  if (restoreMarkdown) hooks.renderMarkdown(hooks.getMarkdownSource());
  refreshEditorGutters();
  hooks.syncCompareExplainUi?.();
}

export function isDiffPreviewActive() {
  return (
    document.body.dataset.aiProofPreview === "1" ||
    (aiProofEditorWrap != null && !aiProofEditorWrap.hidden)
  );
}

export function isHistoryDiffPreviewActive() {
  return document.body.dataset.diffPreview === "history";
}

/**
 * @param {string} highlighted
 */
function setDiffPreviewHighlightHtml(highlighted) {
  if (!aiProofHighlightCode) return;
  aiProofHighlightCode.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedSanitizedHtml(
      DOMPurify.sanitize(`${highlighted}\n`, {
        ALLOWED_TAGS: ["span", "mark"],
        ALLOWED_ATTR: ["class"],
      }),
    )
  );
}

/**
 * Recompute history delete marks against the live editor text.
 * The snapshot body stays put; only the red ranges follow left-side edits.
 */
export function refreshHistoryComparePreview() {
  if (!isHistoryDiffPreviewActive() || state.historyCompareBaseline == null) {
    return;
  }
  const current = getEditorDocument();
  syncCompareAlignment();
  const highlighted = historyCompareRightHtml
    ? applyBeforeDiffMarksToHighlightHtml(
        historyCompareRightHtml,
        historyCompareRightText,
        current,
      )
    : "";
  setDiffPreviewHighlightHtml(padCompareHighlightHtml(highlighted, "right"));
  hooks.syncDiffPreviewHighlightMetrics?.();
  refreshEditorGutters();
}

/**
 * @param {"proofread"|"history"|string} mode
 * @param {{ title?: string, subtitle?: string, ariaLabel?: string }} opts
 */
function updateDiffPreviewTitlebar(mode, opts) {
  if (!aiDiffPreviewTitlebar) return;
  const defaults =
    mode === "history"
      ? { title: "History comparison", subtitle: "" }
      : mode === "proofread"
        ? { title: "Proofread", subtitle: "Suggested corrections" }
        : mode === "rewrite"
          ? { title: "Rewrite", subtitle: "Suggested rewrite" }
          : mode === "write"
            ? { title: "Write", subtitle: "Generated Markdown" }
            : { title: "Comparison", subtitle: "" };
  const title =
    String(opts.title || "").trim() ||
    String(opts.ariaLabel || "").trim() ||
    defaults.title;
  const subtitle =
    opts.subtitle != null ? String(opts.subtitle).trim() : defaults.subtitle;
  if (aiDiffPreviewTitle) aiDiffPreviewTitle.textContent = title;
  if (aiDiffPreviewSubtitle) {
    aiDiffPreviewSubtitle.textContent = subtitle;
    aiDiffPreviewSubtitle.hidden = !subtitle;
  }
  aiDiffPreviewTitlebar.hidden = false;
  document.body.dataset.diffTitlebar = "1";
  syncDiffPreviewTitlebarHeight();
}

function hideDiffPreviewTitlebar() {
  if (aiDiffPreviewTitlebar) aiDiffPreviewTitlebar.hidden = true;
  if (aiDiffPreviewTitle) aiDiffPreviewTitle.textContent = "";
  if (aiDiffPreviewSubtitle) {
    aiDiffPreviewSubtitle.textContent = "";
    aiDiffPreviewSubtitle.hidden = true;
  }
  delete document.body.dataset.diffTitlebar;
  setRootVars({ "--ai-diff-titlebar-height": null });
}

function syncDiffPreviewTitlebarHeight() {
  if (!aiDiffPreviewTitlebar || aiDiffPreviewTitlebar.hidden) {
    setRootVars({ "--ai-diff-titlebar-height": null });
    return;
  }
  // Mirror the live format-bar so both panes' text starts on the same row.
  const formatVisible =
    formatBar && !formatBar.hidden && formatBar.getClientRects().length > 0;
  const formatH = formatVisible
    ? Math.round(formatBar.getBoundingClientRect().height)
    : 0;
  const height = formatH > 0 ? formatH : 40;
  setRootVars({
    "--ai-diff-titlebar-height": `${height}px`,
  });
}

/**
 * Keep left/right text columns the same width so wraps line up while comparing.
 */
export function syncCompareWrapWidth() {
  if (!isDiffPreviewActive() || !aiProofEditorWrap || !editor) {
    clearCompareWrapWidth();
    return;
  }
  const leftWrap = editor.parentElement;
  if (!leftWrap) {
    clearCompareWrapWidth();
    return;
  }
  // Theme chrome (e.g. Salesforce preview padding) can change bar/pane metrics.
  syncDiffPreviewTitlebarHeight();
  // Floor so both columns share an identical integer width (avoids 1px theme
  // rounding drift between panes).
  const width = Math.floor(
    Math.min(leftWrap.clientWidth, aiProofEditorWrap.clientWidth),
  );
  if (!(width > 0)) {
    clearCompareWrapWidth();
    return;
  }
  document.body.dataset.compareWrap = "1";
  setRootVars({ "--compare-wrap-width": `${width}px` });
  // Flush the wrap width so clientWidth includes the reserved scrollbar gutter,
  // then size both highlight layers to the textareas in this turn. The left
  // overlay already resizes from the editor ResizeObserver; waiting a frame
  // for the right overlay leaves it stale while wrap/theme layout is still
  // moving (Linux classic scrollbars make that a ~15px gutter miss).
  void editor.offsetWidth;
  if (aiProofEditor) void aiProofEditor.offsetWidth;
  syncCompareHighlightMetrics();
  refreshEditorGutters();
  // Gutters and theme chrome can still settle on the next frame.
  requestAnimationFrame(() => {
    if (!isDiffPreviewActive()) return;
    syncCompareHighlightMetrics();
    refreshEditorGutters();
  });
}

/** Size both compare highlight layers to the current textarea content boxes. */
function syncCompareHighlightMetrics() {
  syncDiffPreviewHighlightMetrics();
  hooks.syncEditorHighlightScroll?.({ insets: true });
}

export function clearCompareWrapWidth() {
  const wasCompareWrap = document.body.dataset.compareWrap === "1";
  delete document.body.dataset.compareWrap;
  setRootVars({ "--compare-wrap-width": null });
  if (!wasCompareWrap) return;
  // Drop width-locked highlight rules so the next insets pass can restore
  // full-bleed `inset` gutters (both the plain and compare-specific selectors).
  clearRule("#editor-highlight");
  clearRule("#ai-proof-highlight");
  clearRule(
    "body[data-ai-proof-preview='1'][data-compare-wrap='1'] #editor-highlight",
  );
  clearRule(
    "body[data-ai-proof-preview='1'][data-compare-wrap='1'] #ai-proof-highlight",
  );
  state.highlightInsetX = -1;
  state.highlightInsetY = -1;
  hooks.syncEditorHighlightScroll?.({ insets: true });
  if (isDiffPreviewActive()) syncDiffPreviewHighlightMetrics();
  refreshEditorGutters();
}

export function syncDiffPreviewHighlightMetrics() {
  if (!aiProofEditor || !aiProofHighlight) return;
  const dx = aiProofEditor.offsetWidth - aiProofEditor.clientWidth;
  const dy = aiProofEditor.offsetHeight - aiProofEditor.clientHeight;
  const titleTop =
    document.body.dataset.diffTitlebar === "1"
      ? getComputedStyle(document.documentElement)
          .getPropertyValue("--ai-diff-titlebar-height")
          .trim() || "2.75rem"
      : "0";
  // In compare mode use a fully-qualified selector to match the specificity of
  // the static CSS compare-wrap rule (body[attr1][attr2] #id = 1,2,1) so the
  // JS-computed clientWidth beats `width: min(100%, var(--compare-wrap-width))`.
  const compareProofHighlightSel =
    "body[data-ai-proof-preview='1'][data-compare-wrap='1'] #ai-proof-highlight";
  if (document.body.dataset.compareWrap === "1") {
    // Width is owned by --compare-wrap-width; size to the textarea content box.
    setRule(compareProofHighlightSel, {
      width: `${aiProofEditor.clientWidth}px`,
      left: "0",
      right: "auto",
      top: titleTop,
      bottom: `${dy}px`,
    });
    clearRule("#ai-proof-highlight");
  } else if (document.body.dataset.diffTitlebar === "1") {
    clearRule(compareProofHighlightSel);
    setRule("#ai-proof-highlight", {
      inset: `${titleTop} ${dx}px ${dy}px 0`,
    });
  } else {
    clearRule(compareProofHighlightSel);
    setRule("#ai-proof-highlight", {
      inset: `0 ${dx}px ${dy}px 0`,
    });
  }
  hooks.syncProofEditorHighlightScroll();
  syncProofGutterScroll();
}

export function onDiffPreviewScroll() {
  hooks.syncProofEditorHighlightScroll();
  syncProofGutterScroll();
  // Right-pane scroll drives the left editor when Sync scroll is on.
  if (state.syncScrollDriver !== "editor")
    state.outlineScrollSource = "preview";
  hooks.syncEditorFromPreview();
}

let listenersBound = false;

export function setupDiffPreview() {
  if (listenersBound) return;
  listenersBound = true;
  aiProofEditor?.addEventListener("scroll", onDiffPreviewScroll);
  aiProofHighlight?.addEventListener(
    "scroll",
    () => {
      if (aiProofHighlight.scrollTop) aiProofHighlight.scrollTop = 0;
      if (aiProofHighlight.scrollLeft) aiProofHighlight.scrollLeft = 0;
    },
    { passive: true },
  );
  aiDiffPreviewCloseBtn?.addEventListener("click", () => {
    // Proofread owns dismiss via its dock; closing the dialog clears the pane.
    const dock = document.getElementById("ai-proofread-dialog");
    if (dock && "open" in dock && dock.open) {
      dock.close();
      return;
    }
    clearDiffPreviewPane();
  });
  const onResize = () => {
    if (!isDiffPreviewActive()) return;
    syncDiffPreviewTitlebarHeight();
    syncCompareWrapWidth();
  };
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(onResize);
    if (aiProofEditor) ro.observe(aiProofEditor);
    if (aiProofEditorWrap) ro.observe(aiProofEditorWrap);
    const leftWrap = editor?.parentElement;
    if (leftWrap) ro.observe(leftWrap);
    if (formatBar) ro.observe(formatBar);
  }
  window.addEventListener("resize", onResize);
}

hooks.showDiffPreviewPane = showDiffPreviewPane;
hooks.clearDiffPreviewPane = clearDiffPreviewPane;
hooks.isDiffPreviewActive = isDiffPreviewActive;
hooks.isHistoryDiffPreviewActive = isHistoryDiffPreviewActive;
hooks.refreshHistoryComparePreview = refreshHistoryComparePreview;
hooks.syncCompareWrapWidth = syncCompareWrapWidth;
hooks.clearCompareWrapWidth = clearCompareWrapWidth;
hooks.syncDiffPreviewHighlightMetrics = syncDiffPreviewHighlightMetrics;
hooks.onDiffPreviewScroll = onDiffPreviewScroll;
hooks.setupDiffPreview = setupDiffPreview;
