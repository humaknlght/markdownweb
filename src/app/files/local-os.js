import { hooks } from "../hooks.js";
import { copyText } from "../open-export.js";
import { fsEntries, state } from "../state.js";
import { ensureHandlePermission, listDirectory } from "../vendor-deps.js";

const LOCAL_FS_HEADER = "X-MD-Local-FS";

/**
 * @returns {boolean}
 */
function isLoopbackHost() {
  const host = location.hostname;
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]";
}

/**
 * @param {string} pathname
 * @param {unknown} body
 * @returns {Promise<Response>}
 */
function localFsFetch(pathname, body) {
  return fetch(pathname, {
    method: "POST",
    headers: {
      [LOCAL_FS_HEADER]: "1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

/**
 * @param {ArrayBuffer} buffer
 * @returns {Promise<string>}
 */
async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * @param {FileSystemHandle} handle
 * @returns {Promise<boolean>}
 */
async function ensureReadPermission(handle) {
  const permission = await ensureHandlePermission(handle, "read");
  return permission === "granted";
}

/**
 * @param {{ id?: string, kind?: string }} target
 * @returns {Promise<{
 *   handle: FileSystemHandle,
 *   query: Record<string, unknown>,
 * } | null>}
 */
async function localFsQueryForTarget(target) {
  if (!target?.id || !state.rootDirHandle) return null;
  const entry = fsEntries.get(target.id);
  if (!entry) return null;
  if (!(await ensureReadPermission(entry.handle))) {
    hooks.showToast("Permission denied");
    return null;
  }

  /** @type {Record<string, unknown>} */
  const query = {
    rootName: state.rootDirHandle.name,
    relativePath: target.id,
    kind: entry.kind,
    name: entry.handle.name,
  };

  if (entry.kind === "file") {
    const file = await /** @type {FileSystemFileHandle} */ (
      entry.handle
    ).getFile();
    query.size = file.size;
    query.lastModified = file.lastModified;
    query.sha256 = await sha256Hex(await file.arrayBuffer());
  } else {
    const children = await listDirectory(
      /** @type {FileSystemDirectoryHandle} */ (entry.handle),
    );
    query.childNames = children.map((child) => child.name);
  }
  return { handle: entry.handle, query };
}

/**
 * @param {FileSystemHandle} handle
 * @returns {Promise<boolean>}
 */
async function tryShowInDirectory(handle) {
  const reveal = /** @type {{ showInDirectory?: () => Promise<void> }} */ (
    handle
  ).showInDirectory;
  if (typeof reveal !== "function") return false;
  await reveal.call(handle);
  return true;
}

/**
 * @param {unknown} payload
 * @returns {string}
 */
function errorMessage(payload) {
  if (payload && typeof payload === "object" && "error" in payload) {
    const message = /** @type {{ error?: unknown }} */ (payload).error;
    if (typeof message === "string" && message) return message;
  }
  return "";
}

/**
 * @param {{ id?: string, kind?: string }} target
 * @returns {Promise<void>}
 */
export async function revealLocalEntryInOs(target) {
  try {
    const entry = target?.id ? fsEntries.get(target.id) : null;
    if (entry) {
      try {
        // Call before other awaits so a future showInDirectory API still has
        // the click's transient user activation.
        if (await tryShowInDirectory(entry.handle)) return;
      } catch {
        /* fall through to the local helper */
      }
    }
    const resolved = await localFsQueryForTarget(target);
    if (!resolved) return;
    if (!isLoopbackHost()) {
      hooks.showToast("Cannot show this item in the OS file system");
      return;
    }
    const res = await localFsFetch("/__local-fs/reveal", resolved.query);
    if (res.ok) return;
    const payload = await res.json().catch(() => null);
    hooks.showToast(
      errorMessage(payload) || "Could not show this item in the file system",
    );
  } catch (err) {
    console.error(err);
    hooks.showToast("Could not show this item in the file system");
  }
}

/**
 * @param {{ id?: string, kind?: string }} target
 * @returns {Promise<void>}
 */
export async function copyLocalEntryPath(target) {
  try {
    const resolved = await localFsQueryForTarget(target);
    if (!resolved) return;
    if (!isLoopbackHost()) {
      hooks.showToast("Cannot read the OS path for this item");
      return;
    }
    const res = await localFsFetch("/__local-fs/resolve", resolved.query);
    const payload = await res.json().catch(() => null);
    const absPath =
      payload && typeof payload === "object" && "path" in payload
        ? String(/** @type {{ path?: unknown }} */ (payload).path || "")
        : "";
    if (!res.ok || !absPath) {
      hooks.showToast(
        errorMessage(payload) || "Could not read the OS path for this item",
      );
      return;
    }
    await copyText(absPath, "Path copied");
  } catch (err) {
    console.error(err);
    hooks.showToast("Could not copy the file path");
  }
}

hooks.revealLocalEntryInOs = revealLocalEntryInOs;
hooks.copyLocalEntryPath = copyLocalEntryPath;
