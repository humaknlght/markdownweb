import { hooks } from "./hooks.js";
import { preview, previewPane, state } from "./state.js";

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

hooks.previewNodeIsLaidOut = previewNodeIsLaidOut;
hooks.offsetWithin = offsetWithin;
