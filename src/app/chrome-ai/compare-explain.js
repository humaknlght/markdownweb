import {
  buildCompareExplainPrompt,
  compareExplainAnswerIsGrounded,
  compareExplainContext,
  normalizeCompareExplainAnswer,
  PROMPT_EXPLAIN_SYSTEM,
} from "../../lib/compare-explain.js";
import {
  getCompareRightDocument,
  getEditorDocument,
} from "../compare-align.js";
import { isDiffPreviewActive } from "../diff-preview.js";
import { hooks } from "../hooks.js";

const explainBtn = document.getElementById("compare-explain-btn");
const explainDialog = document.getElementById("compare-explain-dialog");
const explainStatus = document.getElementById("compare-explain-status");
const explainBody = document.getElementById("compare-explain-body");
const explainCloseBtn = document.getElementById("compare-explain-close");
const explainStopBtn = document.getElementById("compare-explain-stop");
const explainRunBtn = document.getElementById("compare-explain-run");

/** @type {AbortController|null} */
let explainAbort = null;
/** @type {object|null} */
let explainSession = null;
/** @type {Record<string, any>|null} */
let chromeAiApi = null;
let promptApiReady = false;
let listenersBound = false;

export function isCompareExplainDialogOpen() {
  return Boolean(explainDialog?.open);
}

export function syncCompareExplainUi() {
  const show = promptApiReady && isDiffPreviewActive();
  if (explainBtn) explainBtn.hidden = !show;
  if (!isDiffPreviewActive() && explainDialog?.open) {
    closeCompareExplainDialog();
  }
}

/**
 * @param {NonNullable<typeof chromeAiApi>} api
 */
export function installCompareExplain(api) {
  chromeAiApi = api;
  promptApiReady = Boolean(api?.isPromptApiSupported?.());
  if (!promptApiReady) {
    syncCompareExplainUi();
    return;
  }
  if (!listenersBound) {
    listenersBound = true;
    explainBtn?.addEventListener("click", () => {
      openCompareExplainDialog();
    });
    explainRunBtn?.addEventListener("click", () => {
      void runCompareExplain();
    });
    explainCloseBtn?.addEventListener("click", () => {
      closeCompareExplainDialog();
    });
    explainStopBtn?.addEventListener("click", () => {
      abortCompareExplain();
      setExplainBusy(false);
      setExplainStatus("Stopped.");
    });
    explainDialog?.addEventListener("cancel", () => {
      abortCompareExplain();
    });
    explainDialog?.addEventListener("close", () => {
      abortCompareExplain();
      setExplainBusy(false);
    });
  }
  syncCompareExplainUi();
}

function openCompareExplainDialog() {
  if (!explainDialog || !isDiffPreviewActive()) return;
  if (!explainDialog.open) explainDialog.showModal();
  // Start create() in this click turn so a downloadable model still has a gesture.
  void runCompareExplain();
}

function closeCompareExplainDialog() {
  abortCompareExplain();
  setExplainBusy(false);
  if (explainDialog?.open) explainDialog.close();
}

function abortCompareExplain() {
  try {
    explainAbort?.abort();
  } catch {
    /* ignore */
  }
  explainAbort = null;
  chromeAiApi?.destroyAiSession(explainSession);
  explainSession = null;
}

/**
 * @param {boolean} busy
 */
function setExplainBusy(busy) {
  if (explainStatus) {
    explainStatus.dataset.busy = busy ? "1" : "0";
    const spinner = explainStatus.querySelector(".ai-spinner");
    if (spinner) spinner.hidden = !busy;
  }
  if (explainDialog) {
    explainDialog.setAttribute("aria-busy", busy ? "true" : "false");
  }
  if (explainStopBtn) explainStopBtn.hidden = !busy;
  if (explainRunBtn) explainRunBtn.hidden = busy;
}

/**
 * @param {string} message
 */
function setExplainStatus(message) {
  if (!explainStatus) return;
  const text = explainStatus.querySelector(".ai-status-text");
  if (text) text.textContent = message || "";
  else explainStatus.textContent = message || "";
}

/**
 * @param {string} text
 */
function setExplainBody(text) {
  if (!explainBody) return;
  const value = String(text ?? "");
  explainBody.hidden = !value;
  explainBody.textContent = value;
}

async function runCompareExplain() {
  abortCompareExplain();
  explainAbort = new AbortController();
  const signal = explainAbort.signal;
  setExplainBody("");
  setExplainBusy(true);
  setExplainStatus("Starting…");

  const mode = document.body.dataset.diffPreview || "history";
  const labels = compareExplainContext(mode);
  const sides = {
    leftText: getEditorDocument(),
    rightText: getCompareRightDocument(),
    ...labels,
  };
  const built = buildCompareExplainPrompt(sides);

  if (built.identical) {
    setExplainBusy(false);
    setExplainStatus("");
    setExplainBody(built.explanation);
    return;
  }

  const api = chromeAiApi;
  if (!api) {
    setExplainBusy(false);
    setExplainStatus("");
    setExplainBody(built.explanation);
    return;
  }

  try {
    // Call create() before any other await so Chrome keeps the click gesture
    // when availability is "downloadable" or "downloading".
    const session = await api.createPromptSession(
      {
        ...api.PROMPT_TEXT_OPTIONS,
        initialPrompts: [{ role: "system", content: PROMPT_EXPLAIN_SYSTEM }],
      },
      {
        signal,
        onProgress: (loaded) => {
          setExplainStatus(api.modelDownloadStatus(loaded));
        },
      },
    );
    explainSession = session;
    setExplainStatus("Generating AI difference summary…");
    await api.assertInputFitsQuota(session, built.prompt);
    const result = await api.runPrompt(session, built.prompt, {
      signal,
      onChunk: (text) => {
        if (compareExplainAnswerIsGrounded(text, sides)) {
          setExplainBody(
            normalizeCompareExplainAnswer(text, built.explanation),
          );
        }
      },
    });
    if (compareExplainAnswerIsGrounded(result, sides)) {
      setExplainBody(normalizeCompareExplainAnswer(result, built.explanation));
    } else {
      setExplainBody(built.explanation);
    }
    setExplainStatus("");
  } catch (err) {
    setExplainBody(built.explanation);
    if (err?.name === "AbortError") {
      setExplainStatus("Stopped.");
    } else if (/user gesture/i.test(String(err?.message || ""))) {
      setExplainStatus(
        "Click Explain with AI to download the on-device model.",
      );
    } else {
      setExplainStatus(
        api.formatAiError(err, "Could not write the difference summary."),
      );
    }
  } finally {
    setExplainBusy(false);
    api.destroyAiSession(explainSession);
    explainSession = null;
    explainAbort = null;
  }
}

hooks.syncCompareExplainUi = syncCompareExplainUi;
hooks.installCompareExplain = installCompareExplain;
hooks.isCompareExplainDialogOpen = isCompareExplainDialogOpen;
