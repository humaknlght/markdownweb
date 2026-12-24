import { hooks } from "../hooks.js";
import {
  driveCurrentFolderId,
  driveEntries,
  expandedPaths,
  fsEntries,
  gistEntries,
  state,
} from "../state.js";
import {
  createDriveFileWithToken,
  createDriveFolderWithToken,
  createFile,
  createFolder,
  createPrivateGist,
  deleteGist,
  ensureGistAccessToken,
  isFsPathWithin,
  joinFsPath,
  moveDraft,
  moveDriveItemWithToken,
  moveEntry,
  parentPathOf,
  readTextFileMeta,
  removeEntry,
  renameDriveItemWithToken,
  renameEntry,
  trashDriveItemWithToken,
} from "../vendor-deps.js";

export async function createUntitledDocument() {
  if (!hooks?.confirmDiscardIfDirty()) return;
  await hooks?.persistDraft(hooks?.getMarkdownSource());
  hooks?.setEditorValue("");
  hooks?.clearCurrentFileBinding();
  await hooks?.persistDraft("");
  hooks?.renderMarkdown("");
  hooks?.markDirtyBaseline();
  hooks?.setContentExternal(false);
  hooks?.showToast("New untitled document");
}

/**
 * @param {{ id?: string, kind?: string } | string | null} [target]
 * @returns {{ id: string, kind: "file"|"directory" } | null}
 */
export function normalizeFilesTarget(target = null) {
  if (target == null) {
    if (hooks.isCloudFilesSource()) return { id: "", kind: "directory" };
    return { id: state.selectedPath || "", kind: "directory" };
  }
  if (typeof target === "string") return { id: target, kind: "directory" };
  return {
    id: target.id || "",
    kind: target.kind === "file" ? "file" : "directory",
  };
}

/**
 * After creating an empty document, bind it and clear the editor.
 * @param {() => void} bind
 */
export async function openCreatedEmptyDocument(bind) {
  await hooks?.persistDraft(hooks?.getMarkdownSource());
  hooks?.setEditorValue("");
  bind();
  await hooks?.persistDraft("");
  hooks?.renderMarkdown("");
  hooks?.markCleanFromEditor();
  hooks?.setContentExternal(false);
}

/**
 * @param {{ id?: string, kind?: string } | string | null} [target]
 */
export async function promptCreateFile(target = null) {
  const dest = normalizeFilesTarget(target);
  const raw = window.prompt("New file name", "untitled.md");
  if (raw == null) return;
  const name = hooks.normalizeEntryName(raw, "file");
  if (!name) {
    hooks?.showToast("Use a .md, .txt, .html, or .json name");
    return;
  }

  try {
    if (hooks.isGistFilesSource()) {
      if (!state.gistConnected) return;
      if (!hooks?.confirmDiscardIfDirty()) return;
      const token = await ensureGistAccessToken();
      const created = await createPrivateGist(token, {
        filename: name,
        content: "",
      });
      await openCreatedEmptyDocument(() =>
        hooks?.bindCurrentGistFile({
          gistId: created.id,
          filename: created.filename,
          updatedAt: created.updatedAt,
        }),
      );
      await hooks.refreshActiveFilesTree();
      hooks?.showToast(`Created ${name}`);
      return;
    }
    if (hooks.isDriveFilesSource()) {
      if (!state.driveConnected) return;
      if (!hooks?.confirmDiscardIfDirty()) return;
      const parentId = await hooks.resolveDriveCreateParentId(dest);
      const file = await createDriveFileWithToken({
        name,
        content: "",
        parentId,
      });
      await openCreatedEmptyDocument(() => hooks?.bindCurrentDriveFile(file));
      await hooks.refreshActiveFilesTree();
      hooks?.showToast(`Created ${name}`);
      return;
    }

    const dir = hooks.getTargetDirForCreate(dest?.id ?? state.selectedPath);
    if (!dir) {
      hooks?.showToast("Open a folder first");
      return;
    }
    hooks.noteOwnFileWrite?.();
    const handle = await createFile(dir, name, "");
    const createdMeta = await readTextFileMeta(handle);
    const basePath =
      dir === state.rootDirHandle
        ? ""
        : ([...fsEntries.entries()].find(([, e]) => e.handle === dir)?.[0] ??
          "");
    if (basePath) expandedPaths.add(basePath);
    await hooks.refreshActiveFilesTree();
    const createdPath = joinFsPath(basePath, name);
    await openCreatedEmptyDocument(() => {
      hooks?.bindCurrentFile(handle, name, createdPath);
      hooks?.setCurrentFileRevision("fs", createdMeta.lastModified);
    });
    hooks.selectFsPath(createdPath);
    hooks?.showToast(`Created ${name}`);
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error(err);
    hooks?.showToast(err?.message || "Could not create file");
  }
}

/**
 * @param {{ id?: string, kind?: string } | string | null} [target]
 */
export async function promptCreateFolder(target = null) {
  if (hooks.isGistFilesSource()) {
    hooks?.showToast("Gists do not support folders");
    return;
  }
  const dest = normalizeFilesTarget(target);
  const raw = window.prompt(
    "New folder name",
    hooks.isDriveFilesSource() ? "untitled" : "",
  );
  if (raw == null) return;
  const name = hooks.normalizeEntryName(raw, "directory");
  if (!name) {
    hooks?.showToast("Folder name required");
    return;
  }

  try {
    if (hooks.isDriveFilesSource()) {
      if (!state.driveConnected) return;
      const parentId = await hooks.resolveDriveCreateParentId(dest);
      await createDriveFolderWithToken(name, parentId);
      await hooks.refreshActiveFilesTree();
      hooks?.showToast(`Created folder ${name}`);
      return;
    }

    const dir = hooks.getTargetDirForCreate(dest?.id ?? state.selectedPath);
    if (!dir) {
      hooks?.showToast("Open a folder first");
      return;
    }
    await createFolder(dir, name);
    const basePath =
      dir === state.rootDirHandle
        ? ""
        : ([...fsEntries.entries()].find(([, e]) => e.handle === dir)?.[0] ??
          "");
    if (basePath) expandedPaths.add(basePath);
    await hooks.refreshActiveFilesTree();
    hooks?.showToast(`Created folder ${name}`);
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error(err);
    hooks?.showToast(err?.message || "Could not create folder");
  }
}

/** @param {string} id */
export async function promptRenameEntry(id) {
  const entry = hooks.getActiveTreeEntry(id);
  if (!entry) return;
  const next = window.prompt("Rename to", entry.name);
  if (next == null) return;
  const finalName = hooks.normalizeEntryName(next, entry.kind);
  if (!finalName) {
    if (entry.kind === "file")
      hooks?.showToast("Use a .md, .txt, .html, or .json name");
    return;
  }
  if (finalName === entry.name) return;

  try {
    if (hooks.isDriveFilesSource()) {
      const renamed = await renameDriveItemWithToken(id, finalName);
      if (state.currentDriveFile?.id === id) {
        const fromKey = hooks?.currentDocKey();
        hooks?.bindCurrentDriveFile({
          id: renamed.id,
          name: renamed.name || finalName,
          mimeType: renamed.mimeType,
        });
        const toKey = hooks?.currentDocKey();
        if (fromKey !== toKey) {
          void moveDraft(fromKey, toKey);
          hooks?.moveSavedSnapshot(fromKey, toKey);
        }
      }
      await hooks.refreshActiveFilesTree();
      hooks?.showToast(`Renamed to ${finalName}`);
      return;
    }

    const fsEntry = fsEntries.get(id);
    if (!fsEntry?.parent) return;
    const wasCurrent = state.currentFileHandle === fsEntry.handle;
    const renamed = await renameEntry(
      fsEntry.parent,
      fsEntry.handle,
      finalName,
    );
    if (id && expandedPaths.has(id)) {
      expandedPaths.delete(id);
      expandedPaths.add(joinFsPath(parentPathOf(id), finalName));
    }
    await hooks.refreshActiveFilesTree();
    if (wasCurrent) {
      const renamedPath = joinFsPath(parentPathOf(id), finalName);
      const fromKey = hooks?.currentDocKey();
      hooks?.bindCurrentFile(
        /** @type {FileSystemFileHandle} */ (renamed),
        finalName,
        renamedPath,
      );
      try {
        const meta = await readTextFileMeta(
          /** @type {FileSystemFileHandle} */ (renamed),
        );
        hooks?.setCurrentFileRevision("fs", meta.lastModified);
      } catch {
        /* keep prior stamp if re-read fails */
      }
      const toKey = hooks?.currentDocKey();
      if (fromKey !== toKey) {
        void moveDraft(fromKey, toKey);
        hooks?.moveSavedSnapshot(fromKey, toKey);
      }
    }
    hooks?.showToast(`Renamed to ${finalName}`);
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error(err);
    hooks?.showToast(err?.message || "Could not rename");
  }
}

/**
 * Remap expanded folder keys after a local move.
 * @param {string} fromPath
 * @param {string} toPath
 */
function remapExpandedPathsAfterMove(fromPath, toPath) {
  const next = [];
  for (const p of [...expandedPaths]) {
    if (p === fromPath || p.startsWith(`${fromPath}/`)) {
      expandedPaths.delete(p);
      next.push(`${toPath}${p.slice(fromPath.length)}`);
    }
  }
  for (const p of next) expandedPaths.add(p);
}

/**
 * Keep the open document binding in sync when its path (or ancestor) moves.
 * @param {string} fromPath
 * @param {string} toPath
 * @param {FileSystemHandle} [movedHandle]
 */
function rebindCurrentFileAfterFsMove(fromPath, toPath, movedHandle) {
  const currentPath =
    state.currentFilePath ||
    [...fsEntries.entries()].find(
      ([, e]) => e.handle === state.currentFileHandle,
    )?.[0];
  if (!currentPath || !isFsPathWithin(currentPath, fromPath)) return;

  const nextPath = `${toPath}${currentPath.slice(fromPath.length)}`;
  const fromKey = hooks?.currentDocKey();
  const nextHandle =
    currentPath === fromPath && movedHandle?.kind === "file"
      ? /** @type {FileSystemFileHandle} */ (movedHandle)
      : state.currentFileHandle;
  hooks?.bindCurrentFile(
    nextHandle,
    nextHandle?.name || state.currentFileName,
    nextPath,
  );
  const toKey = hooks?.currentDocKey();
  if (fromKey !== toKey) {
    void moveDraft(fromKey, toKey);
    hooks?.moveSavedSnapshot(fromKey, toKey);
  }
}

/**
 * Move a tree entry into a destination folder (local FS or Drive).
 * @param {string} sourceId
 * @param {string} destFolderId
 */
export async function moveTreeEntry(sourceId, destFolderId) {
  if (hooks.isGistFilesSource()) {
    hooks?.showToast("Gists do not support folders");
    return;
  }
  if (!sourceId) return;

  try {
    if (hooks.isDriveFilesSource()) {
      if (!state.driveConnected) return;
      if (sourceId === destFolderId) {
        hooks?.showToast("Cannot move a folder into itself");
        return;
      }
      const dest = destFolderId ? driveEntries.get(destFolderId) : null;
      if (!destFolderId || dest?.kind !== "directory") {
        hooks?.showToast("Drop onto a folder");
        return;
      }
      const fromParentId = driveCurrentFolderId();
      if (!fromParentId || fromParentId === destFolderId) return;
      await moveDriveItemWithToken(sourceId, fromParentId, destFolderId);
      await hooks.refreshActiveFilesTree();
      hooks?.showToast("Moved");
      return;
    }

    const source = fsEntries.get(sourceId);
    if (!source?.parent) return;
    const destPath = destFolderId || "";
    if (destPath === sourceId || isFsPathWithin(destPath, sourceId)) {
      hooks?.showToast("Cannot move a folder into itself");
      return;
    }
    if (parentPathOf(sourceId) === destPath) return;

    const destEntry = fsEntries.get(destPath);
    if (destEntry?.kind !== "directory") {
      hooks?.showToast("Drop onto a folder");
      return;
    }
    const toParent = /** @type {FileSystemDirectoryHandle} */ (
      destEntry.handle
    );
    const name = source.handle.name;
    const moved = await moveEntry(source.handle, source.parent, toParent, name);
    const toPath = joinFsPath(destPath, name);

    if (source.kind === "directory") {
      remapExpandedPathsAfterMove(sourceId, toPath);
    }
    if (destPath) expandedPaths.add(destPath);

    rebindCurrentFileAfterFsMove(sourceId, toPath, moved);

    if (
      state.selectedPath === sourceId ||
      state.selectedPath.startsWith(`${sourceId}/`)
    ) {
      const nextSelected =
        state.selectedPath === sourceId
          ? toPath
          : `${toPath}${state.selectedPath.slice(sourceId.length)}`;
      hooks.selectFsPath(nextSelected);
    }

    await hooks.refreshActiveFilesTree();
    hooks?.showToast(`Moved ${name}`);
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error(err);
    hooks?.showToast(err?.message || "Could not move");
  }
}

/** @param {string} id */
export async function promptDeleteEntry(id) {
  const entry = hooks.getActiveTreeEntry(id);
  if (!entry) return;
  const label =
    entry.kind === "directory" ? `folder "${entry.name}"` : `"${entry.name}"`;
  const detail = hooks.isGistFilesSource()
    ? "The entire gist will be deleted on GitHub."
    : hooks.isDriveFilesSource()
      ? "It will move to Google Drive trash."
      : "This cannot be undone.";
  if (!window.confirm(`Delete ${label}? ${detail}`)) return;

  try {
    if (hooks.isGistFilesSource()) {
      const entry = gistEntries.get(id);
      if (!entry) return;
      const token = await ensureGistAccessToken();
      await deleteGist(token, entry.gistId);
      if (state.currentGistFile?.gistId === entry.gistId)
        hooks?.clearCurrentFileBinding();
      await hooks.refreshActiveFilesTree();
      hooks?.showToast("Deleted");
      return;
    }
    if (hooks.isDriveFilesSource()) {
      await trashDriveItemWithToken(id);
      if (state.currentDriveFile?.id === id) hooks?.clearCurrentFileBinding();
      await hooks.refreshActiveFilesTree();
      hooks?.showToast("Deleted");
      return;
    }

    const fsEntry = fsEntries.get(id);
    if (!fsEntry?.parent) return;
    const currentPath =
      state.currentFilePath ||
      [...fsEntries.entries()].find(
        ([, e]) => e.handle === state.currentFileHandle,
      )?.[0];
    const affectsCurrent =
      Boolean(currentPath) &&
      (currentPath === id || currentPath.startsWith(`${id}/`));
    await removeEntry(fsEntry.parent, fsEntry.handle.name, true);
    expandedPaths.delete(id);
    for (const p of [...expandedPaths]) {
      if (p.startsWith(`${id}/`)) expandedPaths.delete(p);
    }
    await hooks.refreshActiveFilesTree();
    if (affectsCurrent) hooks?.clearCurrentFileBinding();
    if (state.selectedPath === id || state.selectedPath.startsWith(`${id}/`))
      hooks.selectFsPath("");
    hooks?.showToast("Deleted");
  } catch (err) {
    if (err?.name === "AbortError") return;
    console.error(err);
    hooks?.showToast(err?.message || "Could not delete");
  }
}

hooks.createUntitledDocument = createUntitledDocument;
hooks.normalizeFilesTarget = normalizeFilesTarget;
hooks.openCreatedEmptyDocument = openCreatedEmptyDocument;
hooks.promptCreateFile = promptCreateFile;
hooks.promptCreateFolder = promptCreateFolder;
hooks.promptRenameEntry = promptRenameEntry;
hooks.moveTreeEntry = moveTreeEntry;
hooks.promptDeleteEntry = promptDeleteEntry;
