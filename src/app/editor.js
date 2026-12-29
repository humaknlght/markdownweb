import { unpadCompareText } from "../lib/compare-align.js";
import { clearRule, setRule } from "../lib/dynamic-style.js";
import { applyDiffMarksToHighlightHtml } from "../lib/text-diff.js";
import { trustedSanitizedHtml } from "../lib/trusted-html.js";
import {
  getEditorDocument,
  isCompareAlignActive,
  padCompareHighlightHtml,
} from "./compare-align.js";
import { EDITOR_HIGHLIGHT_MAX } from "./constants.js";
import {
  refreshEditorGutters,
  syncEditorGutterScroll,
} from "./editor-gutter.js";
import { hooks } from "./hooks.js";
import {
  collapsedSections,
  editor,
  editorHighlightCode,
  state,
} from "./state.js";
import {
  collapseDataUris,
  collapseDataUrisPreservingSelection,
  collapsedEmbedUriTouched,
  DOMPurify,
  escapeHtml,
  expandEmbeds,
  findCollapsedEmbeds,
  highlightEditorMarkdown,
  hljs,
  rehighlightEditorMarkdownFences,
} from "./vendor-deps.js";

/** Inputs of the last highlight pass, so unchanged re-renders can skip it. */
let highlightedValue = null;
let highlightedExternal = false;
let highlightedLangCount = -1;
/** @type {string | null} */
let highlightedHistoryBaseline = null;

export function updateEditorHighlight() {
  const value = getEditorDocument();
  highlightedValue = editor.value;
  highlightedExternal = state.contentIsExternal;
  highlightedLangCount = hljs.listLanguages().length;
  highlightedHistoryBaseline = state.historyCompareBaseline;
  const historyCompare =
    document.body.dataset.diffPreview === "history" &&
    state.historyCompareBaseline != null;
  // Plain text needs no second copy in the DOM; the textarea draws it itself.
  if (
    value.length > EDITOR_HIGHLIGHT_MAX &&
    !historyCompare &&
    !isCompareAlignActive()
  ) {
    editor.dataset.plainText = "1";
    editorHighlightCode.replaceChildren();
    refreshEditorGutters();
    return;
  }
  delete editor.dataset.plainText;
  let html = "";
  if (value) {
    // Untrusted external content: plain escaped text only — no highlighter.
    if (state.contentIsExternal || value.length > EDITOR_HIGHLIGHT_MAX) {
      html = escapeHtml(value);
    } else {
      try {
        html = highlightEditorMarkdown(value, hljs);
      } catch {
        html = escapeHtml(value);
      }
    }
  }
  // History compare treats the live editor as the "after" text, so insert
  // marks belong on this overlay. Apply after embed decoration so offsets
  // match the visible source.
  let decorated = decorateEmbedTokens(html);
  if (historyCompare) {
    decorated = applyDiffMarksToHighlightHtml(
      decorated,
      state.historyCompareBaseline,
      value,
    );
  }
  if (isCompareAlignActive()) {
    decorated = padCompareHighlightHtml(decorated, "left");
  }
  editorHighlightCode.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedSanitizedHtml(
      DOMPurify.sanitize(`${decorated}\n`, {
        ALLOWED_TAGS: historyCompare ? ["span", "mark"] : ["span"],
        ALLOWED_ATTR: ["class"],
      }),
    )
  );
  if (historyCompare) hooks.refreshHistoryComparePreview?.();
  syncEditorHighlightScroll({ insets: true });
  refreshEditorGutters();
}

/**
 * Re-highlight only fenced blocks whose grammar just loaded.
 * Falls back to a full overlay pass when compare/history modes need it.
 * @param {string[]} langs Canonical highlight.js language ids.
 */
export function rehighlightEditorFences(langs) {
  const value = getEditorDocument();
  const historyCompare =
    document.body.dataset.diffPreview === "history" &&
    state.historyCompareBaseline != null;
  if (
    !value ||
    !langs?.length ||
    state.contentIsExternal ||
    value.length > EDITOR_HIGHLIGHT_MAX ||
    historyCompare ||
    isCompareAlignActive()
  ) {
    updateEditorHighlight();
    return;
  }
  highlightedValue = editor.value;
  highlightedExternal = state.contentIsExternal;
  highlightedLangCount = hljs.listLanguages().length;
  highlightedHistoryBaseline = state.historyCompareBaseline;
  let html = "";
  try {
    html = rehighlightEditorMarkdownFences(value, hljs, langs);
  } catch {
    html = escapeHtml(value);
  }
  const decorated = decorateEmbedTokens(html);
  editorHighlightCode.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedSanitizedHtml(
      DOMPurify.sanitize(`${decorated}\n`, {
        ALLOWED_TAGS: ["span"],
        ALLOWED_ATTR: ["class"],
      }),
    )
  );
  syncEditorHighlightScroll({ insets: true });
  refreshEditorGutters();
}

/** Re-highlight only when the text, trust mode, loaded grammars, or history baseline changed. */
export function refreshEditorHighlight() {
  if (
    editor.value === highlightedValue &&
    state.contentIsExternal === highlightedExternal &&
    hljs.listLanguages().length === highlightedLangCount &&
    state.historyCompareBaseline === highlightedHistoryBaseline
  ) {
    return;
  }
  updateEditorHighlight();
}

/** Mark collapsed data-URI tokens so they read as a single truncated chip. */
export function decorateEmbedTokens(html) {
  return html.replace(
    /(data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/]*…#\d+)/g,
    '<span class="md-data-uri">$1</span>',
  );
}

export function scheduleEditorHighlight() {
  if (state.editorHighlightRaf) return;
  state.editorHighlightRaf = requestAnimationFrame(() => {
    state.editorHighlightRaf = 0;
    // Compare padding can change without any input tracked by the cache.
    if (
      isCompareAlignActive() ||
      document.body.dataset.diffPreview === "history"
    ) {
      updateEditorHighlight();
    } else {
      refreshEditorHighlight();
    }
  });
}

/**
 * Keep the highlight layer aligned with the textarea.
 * `insets` measures the scrollbar gutter (forced layout). Scroll and caret
 * moves must leave it false — that read, after a transform write, flushes the
 * whole highlight layer and the caret skips characters while ←/→ repeats.
 * @param {{ insets?: boolean }} [opts]
 */
export function syncEditorHighlightScroll({ insets = false } = {}) {
  if (insets) {
    // Match the textarea content box so wrapping stays aligned when a scrollbar
    // occupies space (non-overlay scrollbars on Windows/Linux).
    const dx = editor.offsetWidth - editor.clientWidth;
    const dy = editor.offsetHeight - editor.clientHeight;
    const compareWrap = document.body.dataset.compareWrap === "1";
    if (
      compareWrap ||
      dx !== state.highlightInsetX ||
      dy !== state.highlightInsetY
    ) {
      state.highlightInsetX = dx;
      state.highlightInsetY = dy;
      // In compare mode use a fully-qualified selector that matches the
      // specificity of the static CSS compare-wrap rules
      // (body[attr1][attr2] #id = 1,2,1) so the JS-computed clientWidth wins
      // over the stylesheet's `width: min(100%, var(--compare-wrap-width))`.
      // Without this, the textarea's scrollbar-gutter shrinks its content area
      // but the highlight stays wider, causing text to wrap at different widths
      // and selection rectangles to appear above the visible glyphs.
      const compareHighlightSel =
        "body[data-ai-proof-preview='1'][data-compare-wrap='1'] #editor-highlight";
      if (compareWrap) {
        setRule(compareHighlightSel, {
          width: `${editor.clientWidth}px`,
          left: "0",
          right: "auto",
          top: "0",
          bottom: `${dy}px`,
        });
        clearRule("#editor-highlight");
      } else {
        clearRule(compareHighlightSel);
        setRule("#editor-highlight", {
          inset: `0 ${dx}px ${dy}px 0`,
        });
      }
    }
  }
  const left = editor.scrollLeft;
  const top = editor.scrollTop;
  if (left === state.highlightSyncLeft && top === state.highlightSyncTop) {
    syncEditorGutterScroll();
    return;
  }
  state.highlightSyncLeft = left;
  state.highlightSyncTop = top;
  // Translate the highlight content instead of scrolling the layer — keeps
  // browser Find from moving a second scrollport out of sync with #editor.
  setRule("#editor-highlight code", {
    transform: `translate(${-left}px, ${-top}px)`,
  });
  syncEditorGutterScroll();
}

export function setEditorValue(text) {
  // A wholesale replace (open, new, restore) leaves the history snapshot stale.
  // Callers render the new text themselves, after any trust-mode change.
  if (hooks.isHistoryDiffPreviewActive?.()) {
    hooks.clearDiffPreviewPane({ restoreMarkdown: false });
  }
  editor.value = collapseDataUris(text ?? "");
  collapsedSections.clear();
  hooks.invalidateCaretLineCache?.();
  scheduleEditorHighlight();
  refreshEditorGutters();
}

/** Full Markdown with data-URI images expanded (for preview, draft, share, copy). */
export function getMarkdownSource() {
  return expandEmbeds(getEditorDocument());
}

export function syncCollapsedDataUris() {
  const before = editor.value;
  const { text, caretStart, caretEnd } = collapseDataUrisPreservingSelection(
    before,
    editor.selectionStart,
    editor.selectionEnd,
  );
  if (text === before) return;

  // Prefer execCommand so collapsing a pasted data URI stays on the Undo stack.
  if (!replaceEditorRange(0, before.length, text, { notify: false })) {
    editor.value = text;
  }
  editor.setSelectionRange(caretStart, caretEnd);
}

export function onEditorCopyOrCut(e) {
  let start = editor.selectionStart;
  let end = editor.selectionEnd;
  if (start === end) return;

  // Partial selection through a truncated data URI takes the whole image token.
  for (const emb of findCollapsedEmbeds(editor.value)) {
    if (start < emb.uriEnd && end > emb.uriStart) {
      start = Math.min(start, emb.fullStart);
      end = Math.max(end, emb.fullEnd);
    }
  }

  const selected = editor.value.slice(start, end);
  const expanded = expandEmbeds(
    isCompareAlignActive() ? unpadCompareText(selected) : selected,
  );
  const rangeChanged =
    start !== editor.selectionStart || end !== editor.selectionEnd;
  if (expanded === selected && !rangeChanged) return;

  e.clipboardData.setData("text/plain", expanded);
  e.preventDefault();

  if (e.type === "cut") {
    replaceEditorRange(start, end, "");
  }
}

/**
 * Replace a textarea range via execCommand when possible so Ctrl+Z / Undo works.
 * Falls back to setRangeText (not undoable) when execCommand is unavailable.
 */

export function replaceEditorRange(start, end, text, { notify = true } = {}) {
  editor.focus();
  const from = Math.max(0, Math.min(start, end));
  const to = Math.max(start, end);
  const before = editor.value;
  editor.setSelectionRange(from, to);

  state.suppressEditorInput = true;
  let ok = false;
  try {
    if (text === "") {
      ok = from < to ? document.execCommand("delete") : true;
    } else {
      ok = document.execCommand("insertText", false, text);
    }
  } catch {
    ok = false;
  } finally {
    // Always clear — a stuck suppress flag drops later input (incl. e2e fills).
    state.suppressEditorInput = false;
  }
  // Some browsers report success even when nothing changed (or the reverse).
  if (from < to || text !== "") {
    ok = editor.value !== before;
  }

  if (!ok) {
    if (typeof editor.setRangeText === "function") {
      editor.setRangeText(text, from, to, "end");
    } else {
      editor.value =
        editor.value.slice(0, from) + text + editor.value.slice(to);
      editor.selectionStart = editor.selectionEnd = from + text.length;
    }
  }

  if (notify) hooks.onEditorInput();
  return ok;
}

/** Editing a truncated data URI removes the whole `![…](data:…)` token. */
export function onEditorBeforeInput(e) {
  const inputType = e.inputType || "";
  if (inputType === "historyUndo" || inputType === "historyRedo") return;
  if (state.suppressEditorInput) return;

  const embeds = findCollapsedEmbeds(editor.value);
  if (!embeds.length) return;

  const selStart = editor.selectionStart;
  const selEnd = editor.selectionEnd;
  const touched = embeds.filter((emb) =>
    collapsedEmbedUriTouched(emb, selStart, selEnd, inputType),
  );
  if (!touched.length) return;

  e.preventDefault();

  const delStart = Math.min(selStart, ...touched.map((emb) => emb.fullStart));
  const delEnd = Math.max(selEnd, ...touched.map((emb) => emb.fullEnd));

  let insert = "";
  if (
    inputType.startsWith("insert") ||
    inputType === "insertText" ||
    inputType === "insertFromPaste" ||
    inputType === "insertFromDrop" ||
    inputType === "insertCompositionText" ||
    inputType === "insertReplacementText"
  ) {
    insert = e.data ?? "";
  }

  replaceEditorRange(delStart, delEnd, insert);
}

hooks.updateEditorHighlight = updateEditorHighlight;
hooks.rehighlightEditorFences = rehighlightEditorFences;
hooks.refreshEditorHighlight = refreshEditorHighlight;
hooks.decorateEmbedTokens = decorateEmbedTokens;
hooks.scheduleEditorHighlight = scheduleEditorHighlight;
hooks.syncEditorHighlightScroll = syncEditorHighlightScroll;
hooks.setEditorValue = setEditorValue;
hooks.getMarkdownSource = getMarkdownSource;
hooks.syncCollapsedDataUris = syncCollapsedDataUris;
hooks.onEditorCopyOrCut = onEditorCopyOrCut;
hooks.replaceEditorRange = replaceEditorRange;
hooks.onEditorBeforeInput = onEditorBeforeInput;
