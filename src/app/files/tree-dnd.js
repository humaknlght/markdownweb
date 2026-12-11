import { hooks } from "../hooks.js";
import { filesDrawerTitle, filesTree, state } from "../state.js";
import { isFsPathWithin } from "../vendor-deps.js";

/** Custom MIME so OS file drops still open via the page-level drop overlay. */
export const FILES_TREE_DND_MIME = "application/x-md-files-entry";

/** @type {{ id: string, kind: "file"|"directory" } | null} */
let activeDrag = null;
/** @type {Element | null} */
let dropTargetItem = null;

function titleRow() {
  return filesDrawerTitle?.closest(".files-drawer-title-row") || null;
}

function clearDropTarget() {
  dropTargetItem?.classList.remove("is-drop-target");
  dropTargetItem = null;
  filesTree?.classList.remove("is-drop-target-root");
  titleRow()?.classList.remove("is-drop-target-root");
}

/**
 * @param {Element | null} item
 * @param {{ root?: boolean }} [opts]
 */
function setDropTarget(item, { root = false } = {}) {
  if (root) {
    const title = titleRow();
    if (
      (filesTree?.classList.contains("is-drop-target-root") ||
        title?.classList.contains("is-drop-target-root")) &&
      !dropTargetItem
    ) {
      return;
    }
    clearDropTarget();
    filesTree?.classList.add("is-drop-target-root");
    title?.classList.add("is-drop-target-root");
    return;
  }
  if (dropTargetItem === item) return;
  clearDropTarget();
  if (!item) return;
  dropTargetItem = item;
  item.classList.add("is-drop-target");
}

function parseDragPayload(dataTransfer) {
  if (activeDrag) return activeDrag;
  const raw = dataTransfer?.getData(FILES_TREE_DND_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.id) return null;
    return {
      id: String(parsed.id),
      kind: parsed.kind === "directory" ? "directory" : "file",
    };
  } catch {
    return null;
  }
}

function isInternalFilesDrag(dataTransfer) {
  if (activeDrag) return true;
  return Array.from(dataTransfer?.types || []).includes(FILES_TREE_DND_MIME);
}

/**
 * @param {string} destId
 * @param {{ id: string, kind: "file"|"directory" }} source
 * @returns {boolean}
 */
function canDropOnDest(destId, source) {
  if (hooks.isDriveFilesSource()) {
    return Boolean(destId) && destId !== source.id;
  }
  if (source.kind === "directory" && isFsPathWithin(destId, source.id)) {
    return false;
  }
  return true;
}

/**
 * Local top-level drop: drawer title, tree chrome, or a root-level file row.
 * @param {EventTarget | null} target
 */
function isLocalRootDropTarget(target) {
  if (hooks.isCloudFilesSource()) return false;
  if (!(target instanceof Element)) return false;
  if (target.closest?.(".files-drawer-title-row")) return true;
  if (target === filesTree) return true;
  const row = target.closest?.(".files-tree-row");
  if (!row || !filesTree?.contains(row)) return false;
  if (row.getAttribute("data-kind") !== "file") return false;
  // Root-level file: its item sits directly under #files-tree.
  return row.closest(".files-tree-item")?.parentElement === filesTree;
}

/**
 * Map a drag event target to the folder row that should receive the drop.
 * Expanded folder bodies and nested files count as that folder's drop zone.
 * @param {EventTarget | null} target
 * @returns {HTMLElement | null} directory `.files-tree-row`, or null
 */
function directoryRowFromEventTarget(target) {
  if (!(target instanceof Element) || !filesTree?.contains(target)) return null;

  const row = target.closest(".files-tree-row");
  if (row && filesTree.contains(row)) {
    if (row.getAttribute("data-drive-action") === "up") return null;
    if (row.getAttribute("data-kind") === "directory") return row;
    // Nested file → its parent folder (or null at root of the tree list).
    const fileItem = row.closest(".files-tree-item");
    const parentGroup = fileItem?.parentElement;
    if (parentGroup?.getAttribute("role") === "group") {
      const parentItem = parentGroup.parentElement;
      return parentItem?.querySelector(":scope > .files-tree-row") || null;
    }
    return null;
  }

  const group = target.closest('[role="group"]');
  if (group && filesTree.contains(group)) {
    const folderItem = group.parentElement;
    if (folderItem?.classList.contains("files-tree-item")) {
      return folderItem.querySelector(":scope > .files-tree-row");
    }
  }

  return null;
}

function onTreeDragStart(e) {
  const row = e.target.closest?.(".files-tree-row");
  if (!row || !filesTree?.contains(row) || !row.draggable) return;
  if (row.getAttribute("data-drive-action") === "up") {
    e.preventDefault();
    return;
  }
  if (hooks.isGistFilesSource()) {
    e.preventDefault();
    return;
  }
  if (hooks.isDriveFilesSource()) {
    if (!state.driveConnected) {
      e.preventDefault();
      return;
    }
  } else if (!state.rootDirHandle || state.awaitingFsPermission) {
    e.preventDefault();
    return;
  }

  const id = hooks.filesEntryIdFromRow(row);
  if (!id) {
    e.preventDefault();
    return;
  }
  const kind = /** @type {"file"|"directory"} */ (
    row.getAttribute("data-kind") || "file"
  );
  activeDrag = { id, kind };
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData(FILES_TREE_DND_MIME, JSON.stringify(activeDrag));
  // Some browsers require a text/plain fallback for the drag to start.
  e.dataTransfer.setData("text/plain", id);
  row.classList.add("is-dragging");
  hooks.closeFilesContextMenu();
}

/**
 * @param {DragEvent} e
 * @returns {boolean} whether this event was handled as a valid drop target
 */
function handleDragOver(e) {
  if (!isInternalFilesDrag(e.dataTransfer)) return false;
  const source = parseDragPayload(e.dataTransfer);
  if (!source) return false;

  const dirRow = directoryRowFromEventTarget(e.target);
  if (dirRow) {
    const destId = hooks.filesEntryIdFromRow(dirRow);
    if (!canDropOnDest(destId, source)) {
      clearDropTarget();
      return false;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropTarget(dirRow.closest(".files-tree-item"));
    return true;
  }

  if (isLocalRootDropTarget(e.target) && canDropOnDest("", source)) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropTarget(null, { root: true });
    return true;
  }

  clearDropTarget();
  return false;
}

function onTreeDragOver(e) {
  handleDragOver(e);
}

function onTitleDragOver(e) {
  handleDragOver(e);
}

function onTreeDragLeave(e) {
  if (!isInternalFilesDrag(e.dataTransfer)) return;
  const related = e.relatedTarget;
  if (
    related instanceof Node &&
    (filesTree?.contains(related) || titleRow()?.contains(related))
  ) {
    return;
  }
  clearDropTarget();
}

/**
 * @param {DragEvent} e
 */
function handleDrop(e) {
  if (!isInternalFilesDrag(e.dataTransfer)) return;
  const source = parseDragPayload(e.dataTransfer);
  const dirRow = directoryRowFromEventTarget(e.target);
  const toRoot = !dirRow && isLocalRootDropTarget(e.target);
  clearDropTarget();
  if (!source) return;

  if (dirRow) {
    const destId = hooks.filesEntryIdFromRow(dirRow);
    if (!canDropOnDest(destId, source)) return;
    e.preventDefault();
    e.stopPropagation();
    void hooks.moveTreeEntry(source.id, destId);
    return;
  }

  if (toRoot && canDropOnDest("", source)) {
    e.preventDefault();
    e.stopPropagation();
    void hooks.moveTreeEntry(source.id, "");
  }
}

function onTreeDrop(e) {
  handleDrop(e);
}

function onTitleDrop(e) {
  handleDrop(e);
}

function onTreeDragEnd(e) {
  const row = e.target.closest?.(".files-tree-row");
  row?.classList.remove("is-dragging");
  activeDrag = null;
  clearDropTarget();
}

export function setupFilesTreeDragAndDrop() {
  if (!filesTree) return;
  filesTree.addEventListener("dragstart", onTreeDragStart);
  filesTree.addEventListener("dragover", onTreeDragOver);
  filesTree.addEventListener("dragleave", onTreeDragLeave);
  filesTree.addEventListener("drop", onTreeDrop);
  filesTree.addEventListener("dragend", onTreeDragEnd);

  const title = titleRow();
  if (title) {
    title.addEventListener("dragover", onTitleDragOver);
    title.addEventListener("dragleave", onTreeDragLeave);
    title.addEventListener("drop", onTitleDrop);
  }
}

hooks.setupFilesTreeDragAndDrop = setupFilesTreeDragAndDrop;
