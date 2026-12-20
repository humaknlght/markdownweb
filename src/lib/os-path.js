/**
 * Join and validate OS paths that the browser cannot read from a
 * File System Access handle.
 */

/**
 * @param {string} value
 * @returns {boolean}
 */
export function isAbsoluteOsPath(value) {
  const path = String(value || "").trim();
  if (!path) return false;
  if (path.startsWith("/")) return true;
  if (/^[a-zA-Z]:[\\/]/.test(path)) return true;
  if (path.startsWith("\\\\")) return true;
  return false;
}

/**
 * @param {string} rootPath
 * @returns {"/" | "\\"}
 */
export function osPathSeparator(rootPath) {
  const path = String(rootPath || "");
  if (path.includes("\\") && !path.startsWith("/")) return "\\";
  return "/";
}

/**
 * @param {string} rootPath
 * @param {string} [relativePath]
 * @returns {string}
 */
export function joinOsPath(rootPath, relativePath = "") {
  const sep = osPathSeparator(rootPath);
  const root = String(rootPath || "")
    .trim()
    .replace(/[\\/]+$/, "");
  const rel = String(relativePath || "")
    .split(/[\\/]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(sep);
  if (!root) return rel;
  return rel ? `${root}${sep}${rel}` : root;
}
