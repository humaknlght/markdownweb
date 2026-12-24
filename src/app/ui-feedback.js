import { trustedStaticHtml } from "../lib/trusted-html.js";
import { RENDER_LOADING_DELAY_MS } from "./constants.js";
import { hooks } from "./hooks.js";
import { bindPhononHost } from "./speech/phonon-host.js";
import {
  preview,
  previewLoadingCursor,
  previewPane,
  renderLoading,
  state,
  toastEl,
} from "./state.js";

/**
 * Show or hide the full-page busy-cursor layer.
 * It must follow the spinner immediately. Holding it until the window `load`
 * event makes Chrome paint the busy cursor after loading finishes and then
 * keep that cursor.
 * @param {boolean} on
 */
function applyPreviewLoadingCursor(on) {
  if (!(previewLoadingCursor instanceof HTMLElement)) return;
  previewLoadingCursor.hidden = !on;
}

function showPreviewLoadingCursor() {
  applyPreviewLoadingCursor(true);
}

function hidePreviewLoadingCursor() {
  applyPreviewLoadingCursor(false);
}

export function showToast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 1800);
}

/** Mark content as external (share/upload/OS launch) so reader/present show a trust modal. */
export function setContentExternal(external) {
  state.contentIsExternal = Boolean(external);
  document.body.dataset.external = state.contentIsExternal ? "1" : "0";
  if (state.contentIsExternal) {
    state.pendingExternalContent = hooks.getMarkdownSource();
    // Do not parse or syntax-highlight untrusted Markdown until Accept.
    clearUntrustedPreview();
    hooks.scheduleEditorHighlight();
  } else {
    state.pendingExternalContent = null;
  }
  hooks.syncExternalModal();
}

/**
 * Stash draft + file binding before overwriting with untrusted content.
 * @param {string} [contentOverride] Prefer stored draft at hooks.init(editor may still be empty).
 */
export function stashPreExternalState(contentOverride) {
  if (state.preExternalSnapshot) return;
  state.preExternalSnapshot = {
    content:
      contentOverride != null
        ? String(contentOverride)
        : hooks.getMarkdownSource(),
    fileHandle: state.currentFileHandle,
    driveFile: state.currentDriveFile,
    gistFile: state.currentGistFile,
    fileName: state.currentFileName,
    filePath: state.currentFilePath,
    contentSource: state.contentSource,
    savedSnapshot: state.savedSnapshot,
    fileRevision: state.currentFileRevision,
  };
}

/** Clear preview without running marked / DOMPurify / Mermaid on untrusted source. */
export function clearUntrustedPreview() {
  if (state.speechActive) hooks.stopSpeaking();
  window.clearTimeout(state.renderTimer);
  state.paintGen += 1;
  endRenderLoading();
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
  state.mermaidGen += 1;
  preview.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedStaticHtml(
      '<p class="external-preview-placeholder">Preview is paused until you accept this content.</p>',
      preview.ownerDocument,
    )
  );
  hooks.schedulePreviewFrameHeight?.();
  hooks.invalidateScrollAnchors();
  hooks.updateDocOutline();
}

/** Yield until after the next paint so a loading spinner can appear on screen. */
export function yieldToPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        // Macrotask after the frame so the browser can commit the paint.
        setTimeout(resolve, 0);
      });
    });
  });
}

/** Drop the current preview DOM so a prior document is not shown under the spinner. */
export function clearPreviewContent() {
  if (state.rafId) {
    cancelAnimationFrame(state.rafId);
    state.rafId = 0;
  }
  state.mermaidGen += 1;
  preview.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedStaticHtml("", preview.ownerDocument)
  );
  if (previewPane) previewPane.scrollTop = 0;
  hooks.schedulePreviewFrameHeight?.();
  hooks.invalidateScrollAnchors();
  hooks.updateDocOutline();
}

/**
 * Mount the loading overlay and arm the 700ms reveal timer.
 * @param {{ eager?: boolean }} [opts] eager: show immediately (large docs)
 */
export function beginRenderLoading(opts = {}) {
  if (!(renderLoading instanceof HTMLElement)) return;
  window.clearTimeout(state.renderLoadingTimer);
  const alreadyVisible = isRenderLoadingVisible();
  renderLoading.hidden = false;
  previewPane?.setAttribute("aria-busy", "true");
  if (opts.eager || alreadyVisible) {
    revealRenderLoading();
    return;
  }
  renderLoading.classList.remove("is-visible");
  renderLoading.setAttribute("aria-hidden", "true");
  hidePreviewLoadingCursor();
  state.renderLoadingTimer = window.setTimeout(() => {
    state.renderLoadingTimer = 0;
    revealRenderLoading();
  }, RENDER_LOADING_DELAY_MS);
}

/** True when the loading overlay is shown (not just armed for the delay). */
export function isRenderLoadingVisible() {
  return (
    renderLoading instanceof HTMLElement &&
    !renderLoading.hidden &&
    renderLoading.classList.contains("is-visible")
  );
}

/** Make the armed loading overlay visible (idempotent). */
export function revealRenderLoading() {
  if (!(renderLoading instanceof HTMLElement) || renderLoading.hidden) return;
  renderLoading.classList.add("is-visible");
  renderLoading.setAttribute("aria-hidden", "false");
  showPreviewLoadingCursor();
}

export function endRenderLoading() {
  window.clearTimeout(state.renderLoadingTimer);
  state.renderLoadingTimer = 0;
  if (!(renderLoading instanceof HTMLElement)) return;
  renderLoading.classList.remove("is-visible");
  renderLoading.hidden = true;
  renderLoading.setAttribute("aria-hidden", "true");
  previewPane?.removeAttribute("aria-busy");
  hidePreviewLoadingCursor();
}

hooks.showToast = showToast;
bindPhononHost({ showToast });
hooks.setContentExternal = setContentExternal;
hooks.stashPreExternalState = stashPreExternalState;
hooks.clearUntrustedPreview = clearUntrustedPreview;
hooks.yieldToPaint = yieldToPaint;
hooks.clearPreviewContent = clearPreviewContent;
hooks.beginRenderLoading = beginRenderLoading;
hooks.revealRenderLoading = revealRenderLoading;
hooks.endRenderLoading = endRenderLoading;
