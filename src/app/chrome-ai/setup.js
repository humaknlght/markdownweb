import {
  aiFeaturesEnabled,
  readAiFeaturesPreference,
  writeAiFeaturesPreference,
} from "../../lib/ai-features.js";
import { STORAGE_KEYS } from "../constants.js";
import { hooks } from "../hooks.js";
import {
  anyWritingAiGlobalPresent,
  loadChromeAiModule,
} from "../lazy-modules.js";
import {
  aiProofreadDialog,
  aiProofreadMenuBtn,
  aiRewriteDialog,
  aiRewriteMenuBtn,
  aiWriteDialog,
  aiWriteMenuBtn,
  editor,
  state,
  writingToolsBtn,
  writingToolsDropdown,
  writingToolsMenu,
} from "../state.js";
import { installAiActions } from "./actions.js";
import {
  installCompareExplain,
  isCompareExplainDialogOpen,
} from "./compare-explain.js";
import { installAiDialogs } from "./dialogs.js";

const aiOptInDialog = document.getElementById("ai-opt-in-dialog");
const enableAiFeaturesBtn = document.getElementById("enable-ai-features-btn");

let chromeAiInstalled = false;
let optInBound = false;
/** @type {(() => boolean) | null} */
let writingDialogsOpen = null;

function isAiOptInDialogOpen() {
  return Boolean(aiOptInDialog?.open);
}

function preference() {
  return readAiFeaturesPreference(localStorage, STORAGE_KEYS.aiFeatures);
}

function persistPreference(enabled) {
  writeAiFeaturesPreference(enabled, localStorage, STORAGE_KEYS.aiFeatures);
}

function syncEnableAiFeaturesBtn() {
  if (!enableAiFeaturesBtn) return;
  const show =
    anyWritingAiGlobalPresent() &&
    preference() === "off" &&
    !state.guideSession;
  enableAiFeaturesBtn.hidden = !show;
}

function showAiOptInDialog() {
  if (!aiOptInDialog || aiOptInDialog.open) return;
  if (state.guideSession) return;
  const openDialog = document.querySelector("dialog[open]");
  if (openDialog) {
    openDialog.addEventListener("close", showAiOptInDialog, { once: true });
    return;
  }
  aiOptInDialog.returnValue = "";
  aiOptInDialog.showModal();
}

function bindAiOptInUi() {
  if (optInBound) return;
  optInBound = true;
  enableAiFeaturesBtn?.addEventListener("click", () => {
    hooks.closeOverflowMenu?.();
    showAiOptInDialog();
  });
  aiOptInDialog?.addEventListener("close", () => {
    const enabled = aiOptInDialog.returnValue === "enable";
    persistPreference(enabled);
    syncEnableAiFeaturesBtn();
    if (enabled) void installChromeAiFeatures();
  });
}

async function installChromeAiFeatures() {
  if (chromeAiInstalled) return;
  if (!anyWritingAiGlobalPresent()) return;
  if (!aiFeaturesEnabled(localStorage, STORAGE_KEYS.aiFeatures)) return;

  const api = await loadChromeAiModule();
  installCompareExplain(api);

  if (!writingToolsDropdown || !writingToolsBtn || !writingToolsMenu) {
    chromeAiInstalled = true;
    writingDialogsOpen = isCompareExplainDialogOpen;
    return;
  }

  const { isAiSupported, isPromptApiSupported } = api;

  writingToolsDropdown.hidden = false;

  const promptOk = isPromptApiSupported();
  if (aiWriteMenuBtn) {
    aiWriteMenuBtn.hidden = !(isAiSupported("Writer") || promptOk);
  }
  if (aiRewriteMenuBtn) {
    aiRewriteMenuBtn.hidden = !(isAiSupported("Rewriter") || promptOk);
  }
  if (aiProofreadMenuBtn) {
    aiProofreadMenuBtn.hidden = !(isAiSupported("Proofreader") || promptOk);
  }

  /** @type {AbortController|null} */
  const s = {
    aiAbort: null,
    /** @type {{ start: number, end: number }|null} */
    pendingRange: null,
    /** @type {{ start: number, end: number }|null} */
    heldEditorRange: null,
    /** @type {string} */
    pendingResult: "",
    /** @type {object|null} */
    activeSession: null,
  };
  installAiDialogs(s, api);
  installAiActions(s, api);

  writingToolsBtn.addEventListener("mousedown", (e) => {
    // Keep editor selection when opening the menu (mousedown would blur otherwise).
    e.preventDefault();
    s.rememberEditorSelection();
  });
  writingToolsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    s.rememberEditorSelection();
    hooks.toggleWritingToolsMenu();
    s.scheduleRestoreHeldEditorSelection();
  });

  writingToolsDropdown?.addEventListener("mousedown", (e) => {
    // Any click inside the Writing tools control should not clear the selection.
    e.preventDefault();
    if (editor.selectionStart !== editor.selectionEnd) {
      s.rememberEditorSelection();
    }
  });

  aiWriteMenuBtn?.addEventListener("click", () => s.openWriteDialog());
  aiRewriteMenuBtn?.addEventListener("click", () => s.openRewriteDialog());
  aiProofreadMenuBtn?.addEventListener("click", () => s.openProofreadDialog());

  document.getElementById("ai-write-cancel")?.addEventListener("click", () => {
    s.closeAiDialog(aiWriteDialog);
  });
  document
    .getElementById("ai-write-stop")
    ?.addEventListener("click", () => s.abortAi());
  document
    .getElementById("ai-write-generate")
    ?.addEventListener("click", () => void s.runWriteAction());
  document.getElementById("ai-write-insert")?.addEventListener("click", () => {
    if (!s.pendingRange) {
      s.pendingRange = {
        start: editor.selectionStart,
        end: editor.selectionEnd,
      };
    }
    s.applyPendingResult(aiWriteDialog);
  });

  document
    .getElementById("ai-rewrite-cancel")
    ?.addEventListener("click", () => {
      s.closeAiDialog(aiRewriteDialog);
    });
  document
    .getElementById("ai-rewrite-stop")
    ?.addEventListener("click", () => s.abortAi());
  document
    .getElementById("ai-rewrite-run")
    ?.addEventListener("click", () => void s.runRewriteAction());
  document.getElementById("ai-rewrite-apply")?.addEventListener("click", () => {
    s.applyPendingResult(aiRewriteDialog);
  });

  document
    .getElementById("ai-proofread-cancel")
    ?.addEventListener("click", () => {
      s.closeAiDialog(aiProofreadDialog);
    });
  document
    .getElementById("ai-proofread-stop")
    ?.addEventListener("click", () => s.abortAi());
  document
    .getElementById("ai-proofread-run")
    ?.addEventListener("click", () => void s.runProofreadAction());
  document
    .getElementById("ai-proofread-apply")
    ?.addEventListener("click", () => {
      s.applyPendingResult(aiProofreadDialog);
    });

  for (const dialog of [aiWriteDialog, aiRewriteDialog, aiProofreadDialog]) {
    dialog?.addEventListener("cancel", () => {
      s.abortAi();
      if (dialog === aiProofreadDialog) s.clearProofreadPreview();
      s.clearHeldEditorSelection();
    });
    dialog?.addEventListener("close", () => {
      s.abortAi();
      if (dialog === aiProofreadDialog) {
        s.clearProofreadPreview();
        s.syncProofDockClearance();
      }
      s.clearHeldEditorSelection();
    });
  }

  // Keep editor selection while using the modeless proofread dock.
  aiProofreadDialog?.addEventListener("mousedown", (e) => {
    e.preventDefault();
    s.scheduleRestoreHeldEditorSelection();
  });

  if (aiProofreadDialog && typeof ResizeObserver === "function") {
    const dockRo = new ResizeObserver(() => s.syncProofDockClearance());
    dockRo.observe(aiProofreadDialog);
  }
  window.addEventListener("resize", () => {
    if (aiProofreadDialog?.open) s.syncProofDockClearance();
  });

  // If anything steals focus, put the selection back while we are holding it.
  editor.addEventListener("blur", () => {
    if (!s.isHoldingEditorSelection() && !aiProofreadDialog?.open) return;
    s.scheduleRestoreHeldEditorSelection();
  });

  // Modeless proofread dock: Escape does not auto-dismiss like showModal().
  aiProofreadDialog?.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    s.closeAiDialog(aiProofreadDialog);
  });

  chromeAiInstalled = true;
  writingDialogsOpen = () =>
    Boolean(s.isAiDialogOpen?.() || isCompareExplainDialogOpen());
}

export async function setupChromeAi() {
  setupChromeAi.isDialogOpen = () =>
    Boolean(isAiOptInDialogOpen() || writingDialogsOpen?.());

  if (!anyWritingAiGlobalPresent()) return;

  bindAiOptInUi();
  syncEnableAiFeaturesBtn();

  const choice = preference();
  if (choice === "on") {
    await installChromeAiFeatures();
    return;
  }
  if (choice === "unset") showAiOptInDialog();
}

setupChromeAi.isDialogOpen = () => false;

hooks.setupChromeAi = setupChromeAi;
