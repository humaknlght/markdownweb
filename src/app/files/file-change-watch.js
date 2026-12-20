import { hooks } from "../hooks.js";
import {
  fileChangedDismissBtn,
  fileChangedReloadBtn,
  fileChangedReloadDiffBtn,
  fileChangedToast,
  fileChangedToastCopy,
  state,
} from "../state.js";
import { revisionStampChanged } from "../vendor-deps.js";

/** How long to ignore disk events after our own Save / Reload. */
const OWN_WRITE_SUPPRESS_MS = 2_000;
/** Poll cadence when FileSystemObserver is missing or as a safety net. */
const POLL_INTERVAL_MS = 2_000;

/** @type {number} */
let suppressUntil = 0;
/** @type {string | null} */
let dismissedForRevision = null;
/** @type {string | null} */
let offeredForRevision = null;
/** @type {FileSystemFileHandle | null} */
let watchedHandle = null;
/** @type {{ disconnect: () => void } | null} */
let activeObserver = null;
/** @type {ReturnType<typeof setInterval> | 0} */
let pollTimer = 0;
let listenersBound = false;

export function noteOwnFileWrite() {
  suppressUntil = Date.now() + OWN_WRITE_SUPPRESS_MS;
  hideFileChangedToast();
  dismissedForRevision = null;
  offeredForRevision = null;
}

export function hideFileChangedToast() {
  if (fileChangedToast) fileChangedToast.hidden = true;
}

/**
 * @param {string} remoteRevision
 */
function showFileChangedToast(remoteRevision) {
  if (!fileChangedToast) return;
  if (offeredForRevision === remoteRevision && !fileChangedToast.hidden) return;
  offeredForRevision = remoteRevision;
  const name = state.currentFileName || "File";
  if (fileChangedToastCopy) {
    fileChangedToastCopy.textContent = `${name} changed on disk`;
  }
  fileChangedToast.hidden = false;
}

export function dismissFileChangedToast() {
  if (offeredForRevision) dismissedForRevision = offeredForRevision;
  hideFileChangedToast();
}

/**
 * Compare the open local file’s lastModified to the revision we last loaded/saved.
 * @returns {Promise<boolean>} true when an external change was offered
 */
export async function checkOpenFileChanged() {
  const handle = state.currentFileHandle;
  if (!handle) {
    hideFileChangedToast();
    return false;
  }
  if (Date.now() < suppressUntil) return false;
  if (state.currentFileRevision?.source !== "fs") return false;

  try {
    const file = await handle.getFile();
    const remote = String(file.lastModified || "");
    if (!revisionStampChanged(state.currentFileRevision.value, remote)) {
      if (offeredForRevision && offeredForRevision !== remote) {
        hideFileChangedToast();
        offeredForRevision = null;
      }
      return false;
    }
    if (dismissedForRevision === remote) return false;
    showFileChangedToast(remote);
    return true;
  } catch {
    return false;
  }
}

function stopObserver() {
  try {
    activeObserver?.disconnect();
  } catch {
    /* ignore */
  }
  activeObserver = null;
}

function stopPoll() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = 0;
  }
}

/**
 * @param {FileSystemFileHandle} handle
 */
async function startObserver(handle) {
  // Chrome 133+ desktop; other engines fall back to polling.
  const Observer =
    /** @type {typeof window & { FileSystemObserver?: new (cb: Function) => { observe: (h: FileSystemHandle) => Promise<void>, disconnect: () => void } }} */ (
      window
    ).FileSystemObserver;
  if (typeof Observer !== "function") return false;
  stopObserver();
  try {
    const observer = new Observer((records) => {
      for (const record of records || []) {
        const type = record?.type;
        if (
          type === "modified" ||
          type === "appeared" ||
          type === "unknown" ||
          type === "moved"
        ) {
          void checkOpenFileChanged();
        }
        if (type === "errored") {
          stopObserver();
        }
      }
    });
    await observer.observe(handle);
    activeObserver = observer;
    return true;
  } catch {
    stopObserver();
    return false;
  }
}

function startPoll() {
  if (pollTimer) return;
  pollTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    void checkOpenFileChanged();
  }, POLL_INTERVAL_MS);
}

function onForegroundCheck() {
  if (document.visibilityState !== "visible") return;
  void checkOpenFileChanged();
}

/** Start or stop watching based on the bound local file handle. */
export async function syncFileChangeWatch() {
  const handle = state.currentFileHandle;
  if (!handle) {
    watchedHandle = null;
    stopObserver();
    stopPoll();
    hideFileChangedToast();
    dismissedForRevision = null;
    offeredForRevision = null;
    return;
  }

  if (watchedHandle !== handle) {
    watchedHandle = handle;
    dismissedForRevision = null;
    offeredForRevision = null;
    hideFileChangedToast();
    stopObserver();
    await startObserver(handle);
  }

  // Always poll as a safety net (observer can miss events; Firefox has none).
  startPoll();
}

/**
 * Reload the open local file, then compare the pre-reload editor text with
 * the updated disk content in the history-style diff pane.
 */
async function reloadOpenFileAndDiff() {
  const previous = hooks.getMarkdownSource?.() ?? "";
  const name = state.currentFileName || "File";
  hideFileChangedToast();
  const reloaded = await hooks.reloadCurrentDocument();
  if (!reloaded) return;
  hooks.showDiffPreviewPane?.(previous, hooks.getMarkdownSource?.() ?? "", {
    ariaLabel: `Disk comparison: ${name}`,
    mode: "history",
    title: name,
    subtitle: "Previous content",
  });
}

export function setupFileChangeWatch() {
  if (listenersBound) return;
  listenersBound = true;

  fileChangedReloadBtn?.addEventListener("click", () => {
    void (async () => {
      hideFileChangedToast();
      await hooks.reloadCurrentDocument();
    })();
  });
  fileChangedReloadDiffBtn?.addEventListener("click", () => {
    void reloadOpenFileAndDiff();
  });
  fileChangedDismissBtn?.addEventListener("click", () => {
    dismissFileChangedToast();
  });

  document.addEventListener("visibilitychange", onForegroundCheck);
  window.addEventListener("focus", onForegroundCheck);
  window.addEventListener("pageshow", onForegroundCheck);

  void syncFileChangeWatch();
}

hooks.noteOwnFileWrite = noteOwnFileWrite;
hooks.hideFileChangedToast = hideFileChangedToast;
hooks.dismissFileChangedToast = dismissFileChangedToast;
hooks.checkOpenFileChanged = checkOpenFileChanged;
hooks.syncFileChangeWatch = syncFileChangeWatch;
hooks.setupFileChangeWatch = setupFileChangeWatch;
