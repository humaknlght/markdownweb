import { setRootVars } from "../lib/dynamic-style.js";
import {
  FLAT_POSTURE_MQ,
  FOLD_BOOK_MQ,
  FOLD_LAPTOP_MQ,
  FOLD_POSTURE_MQ,
  NARROW_MQ,
  STORAGE_KEYS,
} from "./constants.js";
import {
  foldSeamSplitPercent,
  foldSplitAxis,
  readViewportSegments,
} from "./fold-layout.js";
import { hooks } from "./hooks.js";
import {
  collapseEditorBtn,
  collapsePreviewBtn,
  panes,
  splitter,
  state,
} from "./state.js";
import { clampSplit, SPLIT_MAX, SPLIT_MIN } from "./vendor-deps.js";

export function applyCollapseState() {
  const editorCollapsed =
    localStorage.getItem(STORAGE_KEYS.editorCollapsed) === "1";
  // Collapse is an authoring-layout preference. Reader / present hide the expand
  // control and must always show the preview.
  const previewCollapsedPref =
    localStorage.getItem(STORAGE_KEYS.previewCollapsed) === "1";
  const previewCollapsed = previewCollapsedPref && hooks.isAuthoringView();

  panes.classList.toggle("editor-collapsed", editorCollapsed);
  panes.classList.toggle("preview-collapsed", previewCollapsed);
  document.documentElement.removeAttribute("data-boot-editor-collapsed");
  document.documentElement.removeAttribute("data-boot-preview-collapsed");

  collapseEditorBtn.setAttribute("aria-pressed", String(editorCollapsed));
  collapsePreviewBtn.setAttribute("aria-pressed", String(previewCollapsed));
  collapseEditorBtn.title = editorCollapsed
    ? "Expand editor"
    : "Collapse editor";
  collapsePreviewBtn.title = previewCollapsed
    ? "Expand preview"
    : "Collapse preview";
  collapseEditorBtn.setAttribute("aria-label", collapseEditorBtn.title);
  collapsePreviewBtn.setAttribute("aria-label", collapsePreviewBtn.title);
  splitter.setAttribute(
    "aria-hidden",
    String(editorCollapsed || previewCollapsed),
  );
  splitter.tabIndex = editorCollapsed || previewCollapsed ? -1 : 0;
  hooks.invalidateScrollAnchors();
}

export function isStackedLayout() {
  const axis = foldSplitAxis();
  if (axis === "book") return false;
  if (axis === "laptop") return true;
  return window.matchMedia(NARROW_MQ).matches;
}

/** True while the splitter is pinned to a fold seam. */
let foldSplitActive = false;

export function applySplit(percent, { persist = true } = {}) {
  state.splitPercent = clampSplit(Number(percent) || 50);
  setRootVars({ "--split": `${state.splitPercent}%` });
  splitter.setAttribute(
    "aria-valuenow",
    String(Math.round(state.splitPercent)),
  );
  hooks.invalidateScrollAnchors();
  hooks.syncCompareWrapWidth?.();
  if (persist && !foldSplitActive) {
    try {
      localStorage.setItem(STORAGE_KEYS.split, String(state.splitPercent));
    } catch {
      /* storage may be unavailable */
    }
  }
}

/** Pin the splitter to the fold seam, or restore the saved split when flat. */
export function syncFoldSplit() {
  const axis = foldSplitAxis();
  if (!axis) {
    if (foldSplitActive) {
      foldSplitActive = false;
      loadSplit();
    }
    syncSplitterOrientation();
    return;
  }
  const segments = readViewportSegments();
  const rect = panes.getBoundingClientRect();
  const percent = foldSeamSplitPercent(axis, rect, segments) ?? 50;
  foldSplitActive = true;
  applySplit(percent, { persist: false });
  syncSplitterOrientation();
}

function syncSplitterOrientation() {
  splitter.setAttribute(
    "aria-orientation",
    isStackedLayout() ? "horizontal" : "vertical",
  );
}

export function loadSplit() {
  const raw = localStorage.getItem(STORAGE_KEYS.split);
  const value = raw == null ? 50 : Number(raw);
  applySplit(Number.isFinite(value) ? value : 50, { persist: false });
}

export function setupSplitter() {
  splitter.setAttribute("aria-valuemin", String(SPLIT_MIN));
  splitter.setAttribute("aria-valuemax", String(SPLIT_MAX));
  loadSplit();

  let dragging = false;
  let activePointerId = null;

  const updateFromPointer = (clientX, clientY) => {
    const rect = panes.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const ratio = isStackedLayout()
      ? ((clientY - rect.top) / rect.height) * 100
      : ((clientX - rect.left) / rect.width) * 100;
    applySplit(ratio);
  };

  const stopDragging = () => {
    if (!dragging) return;
    dragging = false;
    activePointerId = null;
    panes.classList.remove("is-resizing");
    window.removeEventListener("pointermove", onWindowPointerMove);
    window.removeEventListener("pointerup", onWindowPointerUp);
    window.removeEventListener("pointercancel", onWindowPointerUp);
  };

  const onWindowPointerMove = (e) => {
    if (!dragging || e.pointerId !== activePointerId) return;
    updateFromPointer(e.clientX, e.clientY);
  };

  const onWindowPointerUp = (e) => {
    if (e.pointerId !== activePointerId) return;
    stopDragging();
  };

  splitter.addEventListener("pointerdown", (e) => {
    if (
      panes.classList.contains("editor-collapsed") ||
      panes.classList.contains("preview-collapsed")
    ) {
      return;
    }
    dragging = true;
    activePointerId = e.pointerId;
    panes.classList.add("is-resizing");
    try {
      splitter.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    window.addEventListener("pointermove", onWindowPointerMove);
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerUp);
    updateFromPointer(e.clientX, e.clientY);
    e.preventDefault();
  });

  splitter.addEventListener("keydown", (e) => {
    if (
      panes.classList.contains("editor-collapsed") ||
      panes.classList.contains("preview-collapsed")
    ) {
      return;
    }
    const step = e.shiftKey ? 5 : 2;
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      applySplit(state.splitPercent - step);
      e.preventDefault();
    } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      applySplit(state.splitPercent + step);
      e.preventDefault();
    } else if (e.key === "Home") {
      applySplit(SPLIT_MIN);
      e.preventDefault();
    } else if (e.key === "End") {
      applySplit(SPLIT_MAX);
      e.preventDefault();
    }
  });

  const syncOrientation = () => {
    syncFoldSplit();
  };
  syncOrientation();
  window.matchMedia(NARROW_MQ).addEventListener("change", syncOrientation);
  for (const query of [
    FOLD_BOOK_MQ,
    FOLD_LAPTOP_MQ,
    FOLD_POSTURE_MQ,
    FLAT_POSTURE_MQ,
  ]) {
    try {
      window.matchMedia(query).addEventListener("change", syncOrientation);
    } catch {
      /* media feature may be unsupported */
    }
  }
  window.addEventListener("resize", syncOrientation);
  navigator.devicePosture?.addEventListener?.("change", syncOrientation);
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(syncOrientation).observe(panes);
  }
}

export function toggleEditorCollapse() {
  const next = !panes.classList.contains("editor-collapsed");
  localStorage.setItem(STORAGE_KEYS.editorCollapsed, next ? "1" : "0");
  applyCollapseState();
}

export function togglePreviewCollapse() {
  // Reader / present always show the preview; edit and slides can collapse it.
  if (!hooks.isAuthoringView()) return;
  const next = localStorage.getItem(STORAGE_KEYS.previewCollapsed) !== "1";
  localStorage.setItem(STORAGE_KEYS.previewCollapsed, next ? "1" : "0");
  applyCollapseState();
}

hooks.applyCollapseState = applyCollapseState;
hooks.isStackedLayout = isStackedLayout;
hooks.applySplit = applySplit;
hooks.loadSplit = loadSplit;
hooks.setupSplitter = setupSplitter;
hooks.toggleEditorCollapse = toggleEditorCollapse;
hooks.togglePreviewCollapse = togglePreviewCollapse;
