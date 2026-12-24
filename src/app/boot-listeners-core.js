import { NARROW_MQ } from "./constants.js";
import { loadFilesHost } from "./files-load.js";
import { hooks } from "./hooks.js";
import { loadMermaidHost } from "./mermaid-load.js";
import {
  aiProofEditor,
  collapseEditorBtn,
  collapsePreviewBtn,
  editor,
  editorHighlight,
  editViewBtn,
  exportBtn,
  exportMenu,
  externalModal,
  fileInput,
  filesOpenFileBtn,
  helpBtn,
  lineWrapBtn,
  mermaidLookSelect,
  presentExitBtn,
  presentNextBtn,
  presentPrevBtn,
  presentViewBtn,
  previewPane,
  printBtn,
  shareBtn,
  state,
  syncScrollBtn,
  themeSelect,
  toolbarMenu,
  viewModeMainBtn,
  viewModeMenu,
  viewModeMenuBtn,
  widthSelect,
} from "./state.js";
import {
  isPreviewScrollKey,
  markEditorLeads,
  markPreviewUserScroll,
} from "./sync-scroll.js";

export function setupBootCoreListeners() {
  // Non-critical UI — after first paint (next frame), so speak/history work ASAP.
  requestAnimationFrame(() => {
    hooks.setupSpeech();
    hooks.setupDiffPreview();
    void hooks.setupChromeAi();
    hooks.renderHistoryMenu();
  });
  editor.addEventListener("input", hooks.onEditorInput);
  // Some automation paths set .value without a reliable `input` event.
  editor.addEventListener("change", hooks.onEditorInput);
  editor.addEventListener("beforeinput", hooks.onEditorBeforeInput);
  editor.addEventListener("paste", hooks.onEditorPaste);
  editor.addEventListener("copy", hooks.onEditorCopyOrCut);
  editor.addEventListener("cut", hooks.onEditorCopyOrCut);

  themeSelect.addEventListener("change", () => {
    hooks.setTheme(themeSelect.value, { persist: hooks.isAuthoringView() });
    // Mermaid colors follow --mermaid-* CSS variables, so no re-render is needed.
    if (!hooks.isAuthoringView()) {
      hooks.syncHashForView(state.currentView);
    }
  });

  hooks.setupZenBrandUnlock();

  widthSelect.addEventListener("change", () => {
    hooks.setPreviewWidth(widthSelect.value, { persist: true });
    // Narrow: dismiss after pick so the preview is visible. Desktop: keep open for multi-tweaks.
    if (
      window.matchMedia(NARROW_MQ).matches &&
      toolbarMenu.classList.contains("is-open")
    ) {
      hooks.closeOverflowMenu();
    }
  });

  mermaidLookSelect?.addEventListener("change", () => {
    hooks.setMermaidLook(mermaidLookSelect.value, { persist: true });
    if (
      window.matchMedia(NARROW_MQ).matches &&
      toolbarMenu.classList.contains("is-open")
    ) {
      hooks.closeOverflowMenu();
    }
  });

  filesOpenFileBtn?.addEventListener("click", () => {
    hooks.openUnifiedOpenDialog();
  });
  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    void loadFilesHost().then((files) => files.handleFile(file));
    fileInput.value = "";
  });

  shareBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void hooks.copyShareUrl();
  });

  exportBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    hooks.toggleExportMenu();
  });
  exportMenu?.addEventListener("click", (e) => {
    const item = e.target.closest("[data-export]");
    if (!item) return;
    void hooks.exportDocument(item.getAttribute("data-export"));
  });

  editViewBtn?.addEventListener("click", () => hooks.setView("edit"));
  viewModeMainBtn?.addEventListener("click", hooks.onViewModeMainClick);
  viewModeMenuBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    hooks.closeHistory();
    hooks.closeVoiceMenu();
    hooks.closeShareMenu();
    hooks.closeExportMenu();
    hooks.closeWritingToolsMenu();
    hooks.closeHeadingMenu();
    hooks.closeImageMenu();
    hooks.closeFormatMoreMenu();
    hooks.toggleViewModeMenu();
  });
  viewModeMenu?.addEventListener("click", hooks.onViewModeMenuClick);
  presentViewBtn?.addEventListener("click", hooks.enterPresentMode);
  printBtn?.addEventListener("click", () => {
    void hooks.printPreviewDocument();
  });
  helpBtn?.addEventListener("click", (e) => {
    // Keep modified / middle clicks as real navigation (new tab).
    if (
      e.defaultPrevented ||
      e.button !== 0 ||
      e.metaKey ||
      e.ctrlKey ||
      e.shiftKey ||
      e.altKey
    ) {
      return;
    }
    e.preventDefault();
    hooks.closeOverflowMenu();
    void hooks.loadHelpGuide();
  });
  window.addEventListener("beforeprint", hooks.syncPrintPageOrientation);
  window.addEventListener("afterprint", hooks.clearPrintPageOrientation);
  presentPrevBtn?.addEventListener("click", hooks.presentPrev);
  presentNextBtn?.addEventListener("click", hooks.presentNext);
  presentExitBtn?.addEventListener("click", hooks.exitPresentMode);
  document.addEventListener(
    "pointermove",
    hooks.onPresentChromePointerActivity,
    { passive: true },
  );
  previewPane.addEventListener("pointerdown", hooks.onPresentSwipePointerDown, {
    passive: true,
  });
  previewPane.addEventListener("pointerup", hooks.onPresentSwipePointerUp, {
    passive: true,
  });
  previewPane.addEventListener(
    "pointercancel",
    hooks.onPresentSwipePointerCancel,
    { passive: true },
  );
  document.addEventListener(
    "fullscreenchange",
    hooks.onPresentFullscreenChange,
  );
  document.addEventListener(
    "webkitfullscreenchange",
    hooks.onPresentFullscreenChange,
  );
  // Escape must not dismiss — only Accept / Reject (method=dialog) close the modal.
  externalModal?.addEventListener("cancel", (e) => e.preventDefault());
  externalModal?.addEventListener("close", () => {
    if (externalModal.returnValue === "accept") hooks.acceptExternalContent();
    else if (externalModal.returnValue === "reject")
      hooks.rejectExternalContent();
  });

  collapseEditorBtn.addEventListener("click", hooks.toggleEditorCollapse);
  collapsePreviewBtn.addEventListener("click", hooks.togglePreviewCollapse);
  syncScrollBtn.addEventListener("click", hooks.toggleSyncScroll);
  lineWrapBtn?.addEventListener("click", hooks.toggleLineWrap);
  editor.addEventListener(
    "scroll",
    () => {
      // Highlight layer must track both axes; vertical sync-scroll must not.
      hooks.syncEditorHighlightScroll();
      hooks.syncEditorGutterScroll?.();
      const top = editor.scrollTop;
      // Holding ←/→ on a long wrap-off line only changes scrollLeft. Rebuilding
      // preview anchors (measureEditorLineTops) on every repeat stalls the caret.
      if (top === state.lastEditorScrollTop) return;
      state.lastEditorScrollTop = top;
      // Ignore echo scrolls from preview-driven sync so outline stays on the preview section.
      if (state.syncScrollDriver !== "preview") {
        state.outlineScrollSource = "editor";
        markEditorLeads();
      }
      hooks.syncPreviewFromEditor();
      hooks.scheduleOutlineHighlight();
    },
    { passive: true },
  );
  // overflow:hidden still lets scrollIntoView move scrollTop; pin it so Find cannot
  // desync the highlight layer from the textarea (which owns scrolling).
  editorHighlight.addEventListener(
    "scroll",
    () => {
      if (editorHighlight.scrollTop) editorHighlight.scrollTop = 0;
      if (editorHighlight.scrollLeft) editorHighlight.scrollLeft = 0;
    },
    { passive: true },
  );
  previewPane.addEventListener(
    "scroll",
    () => {
      // Ignore echo scrolls from editor-driven sync (e.g. click-to-reveal) so the
      // outline keeps following the editor caret/section the user just entered.
      if (state.syncScrollDriver !== "editor")
        state.outlineScrollSource = "preview";
      hooks.syncEditorFromPreview();
      hooks.scheduleOutlineHighlight();
    },
    { passive: true },
  );
  // Scroll events alone cannot tell user scrolls from layout clamps (Mermaid
  // height changes), so record the input that precedes a user scroll.
  previewPane.addEventListener("wheel", markPreviewUserScroll, {
    passive: true,
  });
  previewPane.addEventListener("touchstart", markPreviewUserScroll, {
    passive: true,
  });
  previewPane.addEventListener(
    "pointerdown",
    () => {
      markPreviewUserScroll();
      state.previewPointerHeld = true;
    },
    { passive: true },
  );
  for (const type of ["pointerup", "pointercancel"]) {
    window.addEventListener(
      type,
      () => {
        state.previewPointerHeld = false;
      },
      { passive: true },
    );
  }
  previewPane.addEventListener("keydown", (e) => {
    if (isPreviewScrollKey(e)) markPreviewUserScroll();
  });
  editor.addEventListener("input", markEditorLeads);
  editor.addEventListener("click", () => {
    state.outlineScrollSource = "editor";
    markEditorLeads();
    hooks.scheduleRevealPreviewForCaret();
  });
  editor.addEventListener("keyup", (e) => {
    if (
      e.key === "ArrowUp" ||
      e.key === "ArrowDown" ||
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "Home" ||
      e.key === "End" ||
      e.key === "PageUp" ||
      e.key === "PageDown" ||
      e.key === "Enter"
    ) {
      state.outlineScrollSource = "editor";
      markEditorLeads();
      hooks.scheduleRevealPreviewForCaret();
    }
  });
  editor.addEventListener("select", () => {
    state.outlineScrollSource = "editor";
    // Browser Find scrolls the textarea to the match; that scroll is not always
    // accompanied by a "scroll" event, so re-align the highlight layer here.
    // Transform only — a layout read on this path stalls the caret (see
    // syncEditorHighlightScroll).
    hooks.syncEditorHighlightScroll();
    hooks.syncEditorGutterScroll?.();
    const pos = editor.selectionStart;
    const prev = state.lastSelectPos;
    state.lastSelectPos = pos;
    // Holding ←/→ fires `select` per character. Same-line moves must not
    // schedule outline or preview work; that keeps the caret from painting.
    if (prev >= 0 && !hooks.selectionDeltaCrossesLine(prev, pos)) return;
    hooks.scheduleRevealPreviewForCaret();
  });
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => {
      hooks.syncEditorHighlightScroll({ insets: true });
      // Proof overlay width is JS-locked to the textarea content box. Resize
      // must restyle it in the same turn or compare wrap drifts by the gutter.
      if (hooks.isDiffPreviewActive?.()) {
        hooks.syncDiffPreviewHighlightMetrics?.();
      }
      hooks.refreshEditorGutters?.();
      hooks.invalidateScrollAnchors();
      void loadMermaidHost().then((mermaid) => mermaid.scheduleMermaidScale());
      if (state.syncScrollEnabled) {
        hooks.syncPreviewFromEditor();
        hooks.scheduleRevealPreviewForCaret();
      }
    });
    ro.observe(editor);
    ro.observe(previewPane);
    if (aiProofEditor) ro.observe(aiProofEditor);
  }
  window.addEventListener("resize", () => {
    void loadMermaidHost().then((mermaid) => mermaid.scheduleMermaidScale());
    hooks.schedulePreviewFrameHeight?.();
  });
}

hooks.setupBootCoreListeners = setupBootCoreListeners;
