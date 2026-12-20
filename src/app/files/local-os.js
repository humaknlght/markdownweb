import { isAbsoluteOsPath, joinOsPath } from "../../lib/os-path.js";
import { STORAGE_KEYS } from "../constants.js";
import { hooks } from "../hooks.js";
import { copyText } from "../open-export.js";
import { fsEntries, state } from "../state.js";
import { ensureHandlePermission } from "../vendor-deps.js";

/**
 * @param {FileSystemHandle} handle
 * @returns {Promise<boolean>}
 */
async function ensureReadPermission(handle) {
  const permission = await ensureHandlePermission(handle, "read");
  return permission === "granted";
}

/**
 * @returns {Record<string, string>}
 */
function readStoredOsRoots() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.osRootPaths);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    /** @type {Record<string, string>} */
    const roots = {};
    for (const [name, value] of Object.entries(parsed)) {
      if (typeof value === "string" && isAbsoluteOsPath(value))
        roots[name] = value;
    }
    return roots;
  } catch {
    return {};
  }
}

/**
 * @param {string} rootName
 * @param {string} rootPath
 */
function writeStoredOsRoot(rootName, rootPath) {
  if (!rootName || !isAbsoluteOsPath(rootPath)) return;
  try {
    const roots = readStoredOsRoots();
    roots[rootName] = rootPath;
    localStorage.setItem(STORAGE_KEYS.osRootPaths, JSON.stringify(roots));
  } catch {
    /* quota / private mode */
  }
}

/**
 * Forget remembered folder paths. Called when the user opens a folder so a
 * wrong path can be replaced by opening that folder again.
 */
export function clearStoredOsRootPaths() {
  try {
    localStorage.removeItem(STORAGE_KEYS.osRootPaths);
  } catch {
    /* quota / private mode */
  }
}

/**
 * Browsers hide the OS folder path. Ask once, then reuse it on this origin.
 * @returns {string}
 */
function ensureOsRootPath() {
  const rootName = state.rootDirHandle?.name || "";
  if (!rootName) return "";
  const saved = readStoredOsRoots()[rootName] || "";
  if (saved) return saved;
  const entered = window.prompt(
    `Full path of the opened folder “${rootName}”`,
    "",
  );
  if (entered == null) return "";
  const rootPath = entered.trim();
  if (!isAbsoluteOsPath(rootPath)) {
    hooks.showToast("Enter an absolute folder path");
    return "";
  }
  writeStoredOsRoot(rootName, rootPath);
  return rootPath;
}

/**
 * @param {{ id?: string, kind?: string }} target
 * @returns {Promise<void>}
 */
export async function copyLocalEntryPath(target) {
  try {
    if (!target?.id || !state.rootDirHandle) return;
    const entry = fsEntries.get(target.id);
    if (!entry) return;
    if (!(await ensureReadPermission(entry.handle))) {
      hooks.showToast("Permission denied");
      return;
    }
    const root = ensureOsRootPath();
    if (!root) return;
    await copyText(joinOsPath(root, target.id), "Path copied");
  } catch (err) {
    console.error(err);
    hooks.showToast("Could not copy the file path");
  }
}

hooks.copyLocalEntryPath = copyLocalEntryPath;
