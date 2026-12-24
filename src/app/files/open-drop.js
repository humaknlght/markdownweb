import { hooks } from "../hooks.js";
import { loadMermaidHost } from "../mermaid-load.js";
import { dropOverlay, fileInput, previewFrame, state } from "../state.js";
import {
  isEditableFileName,
  openWithPicker,
  readTextFileMeta,
} from "../vendor-deps.js";

const UNSUPPORTED_OPEN_FILE =
  "Only Markdown, text, HTML, or JSON files are supported";

/**
 * Fallback `<input type="file">` / drop File: allow drawer extensions, plus
 * unnamed text/* and application/json MIME types the OS may report.
 * @param {File} file
 * @returns {boolean}
 */
function isOpenableLocalFile(file) {
  if (!file) return false;
  if (isEditableFileName(file.name || "")) return true;
  const type = String(file.type || "");
  return type.startsWith("text/") || type.startsWith("application/json");
}

export function loadExternalLocalFile({
  text,
  name,
  handle = null,
  lastModified = null,
}) {
  hooks?.stashPreExternalState();
  state.pendingExternalFromUrl = false;
  void loadMermaidHost().then((mermaid) =>
    mermaid.prewarmMermaidSandboxForSource(text),
  );
  hooks?.setEditorValue(text);
  hooks?.bindCurrentFile(handle || null, name || "", "");
  if (handle && lastModified != null)
    hooks?.setCurrentFileRevision("fs", lastModified);
  else if (!handle) hooks?.clearCurrentFileRevision();
  hooks.selectFsPath("");
  // Real on-disk handle: opened content is the clean baseline (stays clean after Accept).
  if (handle) hooks?.markCleanFromEditor();
  else hooks?.updateSaveButton();
  hooks?.setContentExternal(true);
  if (state.currentView !== "edit") hooks?.setView("edit", { syncUrl: false });
  hooks?.showToast(`Loaded ${name}`);
}

/**
 * Fallback open via `<input type="file">` (no writable handle).
 * @param {File} file
 */
export function handleFile(file) {
  if (!file) return;
  if (!isOpenableLocalFile(file)) {
    hooks?.showToast(UNSUPPORTED_OPEN_FILE);
    return;
  }
  if (!hooks?.confirmDiscardIfDirty()) return;
  const reader = new FileReader();
  reader.onload = () => {
    loadExternalLocalFile({
      text: String(reader.result ?? ""),
      name: file.name || "",
      handle: null,
    });
  };
  reader.onerror = () => hooks?.showToast("Could not read file");
  reader.readAsText(file);
}

/**
 * Open via showOpenFilePicker when available; otherwise fall back to the file input.
 * Opens the picker before any discard confirm so a dirty `window.confirm()` cannot
 * consume the transient user activation Chromium requires.
 * @param {{ pickerWindow?: Window }} [options]
 */
export async function openLocalFileChooser(options = {}) {
  const pickerWindow = options.pickerWindow || window;
  const canUsePicker =
    typeof pickerWindow.showOpenFilePicker === "function" ||
    typeof window.showOpenFilePicker === "function";
  if (canUsePicker) {
    try {
      const picked = await openWithPicker(pickerWindow);
      if (!picked) return;
      const name = picked.handle.name || "";
      if (!isEditableFileName(name)) {
        hooks?.showToast(UNSUPPORTED_OPEN_FILE);
        return;
      }
      if (!hooks?.confirmDiscardIfDirty()) return;
      loadExternalLocalFile({
        text: picked.text,
        name,
        handle: picked.handle,
        lastModified: picked.lastModified,
      });
      return;
    } catch (err) {
      if (err?.name === "AbortError") return;
      console.error(err);
      hooks?.showToast("Could not open file");
      return;
    }
  }
  fileInput?.click();
}

/**
 * Open a file launched via the OS / PWA File Handling API (FileSystemFileHandle).
 * @param {FileSystemFileHandle} fileHandle
 */
export async function openLaunchedFile(fileHandle) {
  if (fileHandle?.kind !== "file") return;
  const name = fileHandle.name || "";
  if (!isEditableFileName(name)) {
    hooks?.showToast(UNSUPPORTED_OPEN_FILE);
    return;
  }
  if (!hooks?.confirmDiscardIfDirty()) return;
  try {
    const { text, lastModified } = await readTextFileMeta(fileHandle);
    loadExternalLocalFile({ text, name, handle: fileHandle, lastModified });
  } catch (err) {
    console.error(err);
    hooks?.showToast("Could not open file");
  }
}

/** Register as consumer for OS “Open with” / default-app launches (installed PWA). */
export function setupFileHandling() {
  if (!("launchQueue" in window)) return;
  window.launchQueue.setConsumer((launchParams) => {
    const files = launchParams?.files;
    if (!files?.length) return;
    void openLaunchedFile(/** @type {FileSystemFileHandle} */ (files[0]));
  });
}

export function isFileDrag(e) {
  return Array.from(e.dataTransfer?.types || []).includes("Files");
}

// Shared across parent window + preview iframe: drag events do not cross the
// frame boundary, so both documents must drive the same overlay depth.
let fileDragDepth = 0;
/** @type {WeakSet<EventTarget>} */
const fileDropTargets = new WeakSet();

function resetFileDrag() {
  fileDragDepth = 0;
  if (dropOverlay) dropOverlay.hidden = true;
}

function onFileDragEnter(e) {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  fileDragDepth += 1;
  if (dropOverlay) dropOverlay.hidden = false;
}

function onFileDragOver(e) {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
}

function onFileDragLeave(e) {
  if (!isFileDrag(e)) return;
  fileDragDepth -= 1;
  if (fileDragDepth <= 0) resetFileDrag();
}

function onFileDrop(e) {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  resetFileDrag();
  void handleDrop(e.dataTransfer);
}

/**
 * Attach file-drop listeners to a window or document.
 * Parent listeners never see drags over the sandboxed preview iframe, so the
 * preview document must be bound separately (see preview-frame input bridge).
 * @param {EventTarget | null | undefined} target
 */
export function bindFileDropTarget(target) {
  if (!target || fileDropTargets.has(target)) return;
  fileDropTargets.add(target);
  target.addEventListener("dragenter", onFileDragEnter);
  target.addEventListener("dragover", onFileDragOver);
  target.addEventListener("dragleave", onFileDragLeave);
  target.addEventListener("drop", onFileDrop);
}

export function setupDragAndDrop() {
  bindFileDropTarget(window);
  // Preview frame is created before this runs; bind its document too in case
  // the input bridge ran before these handlers existed.
  bindFileDropTarget(previewFrame?.contentDocument);
}

/**
 * Prefer a FileSystemFileHandle from the drop (write-back capable); else FileReader.
 * @param {DataTransfer | null | undefined} dataTransfer
 */
export async function handleDrop(dataTransfer) {
  if (!dataTransfer) return;
  const items = dataTransfer.items;
  if (items?.length) {
    for (const item of items) {
      if (item.kind !== "file") continue;
      if (typeof item.getAsFileSystemHandle === "function") {
        try {
          const handle = await item.getAsFileSystemHandle();
          if (handle?.kind === "file") {
            await openLaunchedFile(
              /** @type {FileSystemFileHandle} */ (handle),
            );
            return;
          }
        } catch (err) {
          console.error(err);
        }
      }
      break;
    }
  }
  handleFile(dataTransfer.files?.[0]);
}

hooks.loadExternalLocalFile = loadExternalLocalFile;
hooks.handleFile = handleFile;
hooks.openLocalFileChooser = openLocalFileChooser;
hooks.openLaunchedFile = openLaunchedFile;
hooks.setupFileHandling = setupFileHandling;
hooks.isFileDrag = isFileDrag;
hooks.setupDragAndDrop = setupDragAndDrop;
hooks.bindFileDropTarget = bindFileDropTarget;
hooks.handleDrop = handleDrop;
