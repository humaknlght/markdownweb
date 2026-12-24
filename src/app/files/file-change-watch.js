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
/** Shared tag so the OS replaces rather than stacks file-change alerts. */
const FILE_CHANGED_NOTIFICATION_TAG = "md-open-file-changed";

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
/** True after the OS notification for this stale document has been offered. */
let osNotificationOffered = false;
/** @type {Notification | null} */
let activePageNotification = null;
let fileChangeNotificationPermissionPrompted = false;

export function noteOwnFileWrite() {
  suppressUntil = Date.now() + OWN_WRITE_SUPPRESS_MS;
  hideFileChangedToast();
  dismissedForRevision = null;
  offeredForRevision = null;
  resetFileChangedOsNotification();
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
  void closeFileChangedOsNotification();
}

function notificationIconUrl() {
  const link = document.querySelector('link[rel="icon"]');
  if (link instanceof HTMLLinkElement && link.href) return link.href;
  return undefined;
}

async function closeFileChangedOsNotification() {
  try {
    activePageNotification?.close();
  } catch {
    /* ignore */
  }
  activePageNotification = null;
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    const notes =
      (await reg?.getNotifications?.({
        tag: FILE_CHANGED_NOTIFICATION_TAG,
      })) || [];
    for (const note of notes) note.close();
  } catch {
    /* ignore */
  }
}

function resetFileChangedOsNotification() {
  osNotificationOffered = false;
  void closeFileChangedOsNotification();
}

/**
 * Ask once, from a user gesture, so a later background edit can raise an OS popup.
 */
async function ensureFileChangeNotificationPermission() {
  if (!state.currentFileHandle) return;
  if (!("Notification" in window)) return;
  if (Notification.permission !== "default") return;
  if (fileChangeNotificationPermissionPrompted) return;
  fileChangeNotificationPermissionPrompted = true;
  try {
    hooks?.showToast?.(
      "Allow notifications for alerts when this file changes outside the app",
    );
    await Notification.requestPermission();
  } catch {
    /* ignore */
  }
}

function onNotificationPermissionGesture() {
  if (!state.currentFileHandle) return;
  void ensureFileChangeNotificationPermission();
}

async function showFileChangedOsNotification() {
  if (isAppInFocus()) {
    osNotificationOffered = false;
    return;
  }
  const name = state.currentFileName || "File";
  const title = "File changed on disk";
  /** @type {NotificationOptions} */
  const options = {
    body: `${name} was updated outside Markdown Editor. Refresh the open document to load the new content.`,
    tag: FILE_CHANGED_NOTIFICATION_TAG,
    renotify: false,
  };
  const icon = notificationIconUrl();
  if (icon) options.icon = icon;

  try {
    const notification = new Notification(title, options);
    activePageNotification = notification;
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        /* ignore */
      }
      notification.close();
    };
    return;
  } catch {
    /* Notification() throws on some mobile browsers. */
  }

  try {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    if (reg?.showNotification) {
      await reg.showNotification(title, {
        ...options,
        data: { type: "file-changed" },
      });
    }
  } catch {
    /* ignore */
  }
}

/** True when the user is looking at this editor window. */
function isAppInFocus() {
  if (document.visibilityState !== "visible") return false;
  if (typeof document.hasFocus === "function" && !document.hasFocus()) {
    return false;
  }
  return true;
}

function offerFileChangedOsNotification() {
  if (osNotificationOffered) return;
  // In-app toast covers the focused case; OS popups are for a background window.
  if (isAppInFocus()) return;
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted") return;
  osNotificationOffered = true;
  void showFileChangedOsNotification();
}

/**
 * Compare the open local file’s lastModified to the revision we last loaded/saved.
 * @returns {Promise<boolean>} true when an external change was offered
 */
export async function checkOpenFileChanged() {
  const handle = state.currentFileHandle;
  if (!handle) {
    hideFileChangedToast();
    resetFileChangedOsNotification();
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
    offerFileChangedOsNotification();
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
  // Keep polling while hidden so a background edit can raise an OS notification.
  pollTimer = setInterval(() => {
    void checkOpenFileChanged();
  }, POLL_INTERVAL_MS);
}

function onForegroundCheck() {
  if (document.visibilityState !== "visible") return;
  void checkOpenFileChanged();
}

function onBackgroundCheck() {
  void checkOpenFileChanged();
}

function onVisibilityChange() {
  if (document.visibilityState === "visible") onForegroundCheck();
  else onBackgroundCheck();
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
    resetFileChangedOsNotification();
    return;
  }

  if (watchedHandle !== handle) {
    watchedHandle = handle;
    dismissedForRevision = null;
    offeredForRevision = null;
    hideFileChangedToast();
    resetFileChangedOsNotification();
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
  const previous = hooks?.getMarkdownSource?.() ?? "";
  const name = state.currentFileName || "File";
  hideFileChangedToast();
  const reloaded = await hooks.reloadCurrentDocument();
  if (!reloaded) return;
  hooks?.showDiffPreviewPane?.(previous, hooks?.getMarkdownSource?.() ?? "", {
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

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("focus", onForegroundCheck);
  window.addEventListener("blur", onBackgroundCheck);
  window.addEventListener("pageshow", onForegroundCheck);
  document.addEventListener("pointerdown", onNotificationPermissionGesture);
  document.addEventListener("keydown", onNotificationPermissionGesture);

  void syncFileChangeWatch();
}

hooks.noteOwnFileWrite = noteOwnFileWrite;
hooks.hideFileChangedToast = hideFileChangedToast;
hooks.dismissFileChangedToast = dismissFileChangedToast;
hooks.checkOpenFileChanged = checkOpenFileChanged;
hooks.syncFileChangeWatch = syncFileChangeWatch;
hooks.setupFileChangeWatch = setupFileChangeWatch;
