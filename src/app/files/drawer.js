import { clearRule, setRootVars, setRule } from "../../lib/dynamic-style.js";
import { DRAWER_CLOSE_SWIPE_MIN_DX, STORAGE_KEYS } from "../constants.js";
import { hooks } from "../hooks.js";
import {
  filesBackdrop,
  filesContextMenu,
  filesDrawer,
  filesToggleBtn,
  fsAccessSupported,
  fsPermissionToast,
  panes,
  state,
} from "../state.js";

const FILES_DRAWER_WIDTH_SELECTOR = "#files-drawer";

export function filesDrawerToggleNoun() {
  return fsAccessSupported || state.driveConfigured || state.gistConfigured
    ? "Files"
    : "Outline";
}

export function syncFilesToggleLabel() {
  if (!filesToggleBtn) return;
  const label = `${state.filesDrawerOpen ? "Hide" : "Show"} ${filesDrawerToggleNoun()}`;
  filesToggleBtn.title = label;
  filesToggleBtn.setAttribute("aria-label", label);
}

function readFsPermissionToastDismissed() {
  try {
    return (
      localStorage.getItem(STORAGE_KEYS.fsPermissionToastDismissed) === "1"
    );
  } catch {
    return false;
  }
}

function writeFsPermissionToastDismissed(dismissed) {
  try {
    if (dismissed) {
      localStorage.setItem(STORAGE_KEYS.fsPermissionToastDismissed, "1");
    } else {
      localStorage.removeItem(STORAGE_KEYS.fsPermissionToastDismissed);
    }
  } catch {
    /* quota / private mode */
  }
}

/** Non-blocking prompt when a saved folder needs File System Access re-grant. */
export function syncFsPermissionToast() {
  if (!fsPermissionToast) return;
  if (!state.awaitingFsPermission) {
    // Clear so a future permission loss can prompt again.
    state.fsPermissionToastDismissed = false;
    writeFsPermissionToastDismissed(false);
    fsPermissionToast.hidden = true;
    return;
  }
  state.fsPermissionToastDismissed =
    state.fsPermissionToastDismissed || readFsPermissionToastDismissed();
  // Drawer already has the full regrant UI — only prompt when it is closed.
  fsPermissionToast.hidden =
    state.fsPermissionToastDismissed || state.filesDrawerOpen;
}

export function dismissFsPermissionToast() {
  state.fsPermissionToastDismissed = true;
  writeFsPermissionToastDismissed(true);
  if (fsPermissionToast) fsPermissionToast.hidden = true;
}

export function setFilesDrawerOpen(
  open,
  { persist = true, preserveDragWidth = false } = {},
) {
  state.filesDrawerOpen = Boolean(open);
  document.body.classList.toggle("files-drawer-open", state.filesDrawerOpen);
  if (filesDrawer) {
    filesDrawer.setAttribute(
      "aria-hidden",
      state.filesDrawerOpen ? "false" : "true",
    );
    if (state.filesDrawerOpen) filesDrawer.removeAttribute("inert");
    else filesDrawer.setAttribute("inert", "");
  }
  if (filesBackdrop) {
    filesBackdrop.setAttribute(
      "aria-hidden",
      state.filesDrawerOpen ? "false" : "true",
    );
  }
  filesToggleBtn?.setAttribute(
    "aria-pressed",
    state.filesDrawerOpen ? "true" : "false",
  );
  syncFilesToggleLabel();
  if (!state.filesDrawerOpen) {
    state.drawerCloseDrag = null;
    document.body.classList.remove("files-drawer-dragging");
    if (!preserveDragWidth) clearRule(FILES_DRAWER_WIDTH_SELECTOR);
  }
  // Preview iframe cannot see parent `.panes *` touch-action; mirror classes.
  hooks.syncPreviewFrameDrawerGesture?.();
  if (persist) {
    try {
      localStorage.setItem(
        STORAGE_KEYS.filesDrawer,
        state.filesDrawerOpen ? "1" : "0",
      );
    } catch {
      /* quota / private mode */
    }
  }
  syncFsPermissionToast();
}

export function toggleFilesDrawer() {
  setFilesDrawerOpen(!state.filesDrawerOpen);
}

export function onDrawerCloseDragPointerDown(e) {
  if (!state.filesDrawerOpen || !filesDrawer) return;
  // Mouse included so narrow desktop / DevTools can exercise the same gesture.
  if (e.pointerType === "pen") return;
  if (!hooks.isStackedLayout()) return;
  // Don't steal the splitter resize gesture.
  if (e.target.closest?.("#splitter")) return;
  state.drawerCloseDrag = {
    id: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    width: filesDrawer.getBoundingClientRect().width,
    active: false,
  };
}

export function onDrawerCloseDragPointerMove(e) {
  if (
    !state.drawerCloseDrag ||
    e.pointerId !== state.drawerCloseDrag.id ||
    !filesDrawer
  )
    return;
  const dx = e.clientX - state.drawerCloseDrag.startX;
  const dy = e.clientY - state.drawerCloseDrag.startY;

  if (!state.drawerCloseDrag.active) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    // Commit only to a clear leftward drag so vertical scrolling still works.
    if (dx >= 0 || Math.abs(dx) <= Math.abs(dy)) {
      state.drawerCloseDrag = null;
      return;
    }
    state.drawerCloseDrag.active = true;
    document.body.classList.add("files-drawer-dragging");
    hooks.syncPreviewFrameDrawerGesture?.();
    try {
      panes.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  if (state.drawerCloseDrag.active) e.preventDefault();

  // Shrink the drawer so the panes slide left over it with the finger.
  const next = Math.max(
    0,
    Math.min(state.drawerCloseDrag.width, state.drawerCloseDrag.width + dx),
  );
  setRule(FILES_DRAWER_WIDTH_SELECTOR, { width: `${next}px` });
}

export function finishDrawerCloseDrag(e, { cancelled = false } = {}) {
  if (!state.drawerCloseDrag || e.pointerId !== state.drawerCloseDrag.id)
    return;
  const { active, width: startWidth, startX } = state.drawerCloseDrag;
  const dx = e.clientX - startX;
  const currentWidth = filesDrawer?.getBoundingClientRect().width ?? startWidth;
  state.drawerCloseDrag = null;

  if (!filesDrawer || !active || cancelled) {
    document.body.classList.remove("files-drawer-dragging");
    hooks.syncPreviewFrameDrawerGesture?.();
    clearRule(FILES_DRAWER_WIDTH_SELECTOR);
    return;
  }

  const shouldClose =
    currentWidth < startWidth * 0.5 || dx <= -DRAWER_CLOSE_SWIPE_MIN_DX;

  // Re-enable transitions while still at the dragged width, then settle.
  setRule(FILES_DRAWER_WIDTH_SELECTOR, { width: `${currentWidth}px` });
  document.body.classList.remove("files-drawer-dragging");
  hooks.syncPreviewFrameDrawerGesture?.();
  void filesDrawer.offsetWidth;

  if (shouldClose) {
    setFilesDrawerOpen(false, { preserveDragWidth: true });
    clearRule(FILES_DRAWER_WIDTH_SELECTOR);
  } else {
    // Snap the drawer back open under the panes.
    clearRule(FILES_DRAWER_WIDTH_SELECTOR);
  }
}

export function onDrawerCloseDragPointerUp(e) {
  finishDrawerCloseDrag(e);
}

export function onDrawerCloseDragPointerCancel(e) {
  // If the browser cancelled after we already claimed the gesture, still finish
  // from the last dragged width instead of snapping open and ignoring the drag.
  finishDrawerCloseDrag(e, { cancelled: !state.drawerCloseDrag?.active });
}

export function closeFilesContextMenu() {
  if (!filesContextMenu) return;
  filesContextMenu.hidden = true;
  state.contextTarget = null;
}

/**
 * @param {number} x
 * @param {number} y
 * @param {{ id?: string, kind: "file"|"directory" }} target
 */
export function openFilesContextMenu(x, y, target) {
  if (!filesContextMenu) return;
  const id = target.id || "";
  state.contextTarget = { id, kind: target.kind };
  const newFileItem = filesContextMenu.querySelector(
    '[data-fs-action="new-file"]',
  );
  const newFolderItem = filesContextMenu.querySelector(
    '[data-fs-action="new-folder"]',
  );
  const renameItem = filesContextMenu.querySelector(
    '[data-fs-action="rename"]',
  );
  const deleteItem = filesContextMenu.querySelector(
    '[data-fs-action="delete"]',
  );
  const revealItem = filesContextMenu.querySelector(
    '[data-fs-action="reveal-os"]',
  );
  const copyPathItem = filesContextMenu.querySelector(
    '[data-fs-action="copy-path"]',
  );
  const gistMode = hooks.isGistFilesSource();
  // Gists are flat: empty-area creates a new private gist; no folders/rename.
  const showCreate = gistMode ? !id : target.kind === "directory";
  const showNewFolder = showCreate && !gistMode;
  const canMutate = Boolean(id);
  const canRename = canMutate && !gistMode;
  const canOsPath = canMutate && !hooks.isCloudFilesSource();
  if (newFileItem?.parentElement)
    newFileItem.parentElement.hidden = !showCreate;
  if (newFolderItem?.parentElement)
    newFolderItem.parentElement.hidden = !showNewFolder;
  if (renameItem?.parentElement) renameItem.parentElement.hidden = !canRename;
  if (deleteItem?.parentElement) deleteItem.parentElement.hidden = !canMutate;
  if (revealItem?.parentElement) revealItem.parentElement.hidden = !canOsPath;
  if (copyPathItem?.parentElement)
    copyPathItem.parentElement.hidden = !canOsPath;

  filesContextMenu.hidden = false;
  const rect = filesContextMenu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  setRootVars({
    "--files-menu-left": `${Math.max(8, left)}px`,
    "--files-menu-top": `${Math.max(8, top)}px`,
  });
}

hooks.filesDrawerToggleNoun = filesDrawerToggleNoun;
hooks.syncFilesToggleLabel = syncFilesToggleLabel;
hooks.syncFsPermissionToast = syncFsPermissionToast;
hooks.dismissFsPermissionToast = dismissFsPermissionToast;
hooks.setFilesDrawerOpen = setFilesDrawerOpen;
hooks.toggleFilesDrawer = toggleFilesDrawer;
hooks.onDrawerCloseDragPointerDown = onDrawerCloseDragPointerDown;
hooks.onDrawerCloseDragPointerMove = onDrawerCloseDragPointerMove;
hooks.finishDrawerCloseDrag = finishDrawerCloseDrag;
hooks.onDrawerCloseDragPointerUp = onDrawerCloseDragPointerUp;
hooks.onDrawerCloseDragPointerCancel = onDrawerCloseDragPointerCancel;
hooks.closeFilesContextMenu = closeFilesContextMenu;
hooks.openFilesContextMenu = openFilesContextMenu;
