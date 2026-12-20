/**
 * Local-only helpers for mapping a File System Access entry to an OS path
 * and revealing it in Finder / Explorer / the desktop file manager.
 *
 * The browser never receives the absolute path; this module runs only on the
 * loopback Node server (`scripts/serve.mjs`).
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const MAX_BODY_BYTES = 16_384;
const MAX_WALK_ENTRIES = 80_000;
const MAX_WALK_DEPTH = 12;
const MAX_HASH_BYTES = 20 * 1024 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/;
const LOCAL_FS_HEADER = "x-md-local-fs";

const SKIP_DIR_NAMES = new Set([
  ".git",
  ".hg",
  ".svn",
  ".Trash",
  ".npm",
  ".cache",
  "node_modules",
  "Library",
  "AppData",
  "Application Data",
]);

/**
 * @param {string} name
 * @returns {boolean}
 */
export function isSafeFsName(name) {
  if (!name || name === "." || name === "..") return false;
  if (name.includes("/") || name.includes("\\") || name.includes("\0"))
    return false;
  return true;
}

/**
 * @param {unknown} raw
 * @returns {{
 *   rootName: string,
 *   relativePath: string,
 *   kind: "file"|"directory",
 *   name: string,
 *   size: number | null,
 *   lastModified: number | null,
 *   sha256: string | null,
 *   childNames: string[],
 * } | null}
 */
export function parseLocalFsQuery(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rootName = String(
    /** @type {{ rootName?: unknown }} */ (raw).rootName || "",
  );
  const relativePath = String(
    /** @type {{ relativePath?: unknown }} */ (raw).relativePath || "",
  );
  const kindRaw = /** @type {{ kind?: unknown }} */ (raw).kind;
  const kind =
    kindRaw === "directory" ? "directory" : kindRaw === "file" ? "file" : null;
  if (!kind || !isSafeFsName(rootName)) return null;

  const parts = relativePath.split("/").filter(Boolean);
  if (!parts.every(isSafeFsName)) return null;
  if (kind === "file" && parts.length === 0) return null;

  const name =
    String(/** @type {{ name?: unknown }} */ (raw).name || "") ||
    parts[parts.length - 1] ||
    rootName;
  if (!isSafeFsName(name)) return null;

  const sizeRaw = /** @type {{ size?: unknown }} */ (raw).size;
  const size =
    typeof sizeRaw === "number" && Number.isFinite(sizeRaw) && sizeRaw >= 0
      ? sizeRaw
      : null;
  const mtimeRaw = /** @type {{ lastModified?: unknown }} */ (raw).lastModified;
  const lastModified =
    typeof mtimeRaw === "number" && Number.isFinite(mtimeRaw) ? mtimeRaw : null;
  const shaRaw = String(/** @type {{ sha256?: unknown }} */ (raw).sha256 || "");
  const sha256 = SHA256_RE.test(shaRaw) ? shaRaw : null;

  /** @type {string[]} */
  const childNames = [];
  const children = /** @type {{ childNames?: unknown }} */ (raw).childNames;
  if (Array.isArray(children)) {
    for (const child of children.slice(0, 80)) {
      const childName = String(child || "");
      if (isSafeFsName(childName)) childNames.push(childName);
    }
  }

  return {
    rootName,
    relativePath: parts.join("/"),
    kind,
    name,
    size,
    lastModified,
    sha256,
    childNames,
  };
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function namesEqual(a, b) {
  if (process.platform === "linux") return a === b;
  return a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
}

/**
 * @param {string} absPath
 * @param {string[]} suffixParts
 * @returns {boolean}
 */
export function pathHasSuffix(absPath, suffixParts) {
  const parts = path.resolve(absPath).split(path.sep).filter(Boolean);
  if (parts.length < suffixParts.length) return false;
  const tail = parts.slice(-suffixParts.length);
  return tail.every((part, i) => namesEqual(part, suffixParts[i]));
}

/**
 * @param {string} filePath
 * @returns {Promise<string>}
 */
async function sha256File(filePath) {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * @returns {string[]}
 */
export function defaultSearchRoots() {
  /** @type {string[]} */
  const roots = [REPO_ROOT, process.cwd(), os.homedir()];
  if (process.platform === "darwin") roots.push("/Users", "/Volumes");
  else if (process.platform === "linux") roots.push("/home", "/mnt", "/media");
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

/**
 * @param {string} fileName
 * @returns {Promise<string[]>}
 */
async function spotlightCandidates(fileName) {
  if (process.platform !== "darwin") return [];
  const escaped = fileName.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  try {
    const { stdout } = await execFileAsync(
      "mdfind",
      [`kMDItemFSName == "${escaped}"c`],
      { timeout: 4000, maxBuffer: 2_000_000 },
    );
    return stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 250);
  } catch {
    return [];
  }
}

/**
 * @param {string} dir
 * @param {string} targetName
 * @param {"file"|"directory"} kind
 * @param {number} depth
 * @param {{ left: number, hits: string[] }} budget
 * @returns {Promise<void>}
 */
async function walkForName(dir, targetName, kind, depth, budget) {
  if (budget.left <= 0 || depth > MAX_WALK_DEPTH) return;
  budget.left -= 1;
  /** @type {import("node:fs").Dirent[]} */
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (namesEqual(entry.name, targetName)) {
      if (kind === "directory" && entry.isDirectory()) budget.hits.push(abs);
      if (kind === "file" && entry.isFile()) budget.hits.push(abs);
    }
    if (
      entry.isDirectory() &&
      !SKIP_DIR_NAMES.has(entry.name) &&
      budget.left > 0
    ) {
      await walkForName(abs, targetName, kind, depth + 1, budget);
    }
  }
}

/**
 * @param {{
 *   rootName: string,
 *   relativePath: string,
 *   kind: "file"|"directory",
 *   name: string,
 * }} query
 * @param {string[]} searchRoots
 * @returns {Promise<string[]>}
 */
async function collectCandidates(query, searchRoots) {
  /** @type {Set<string>} */
  const hits = new Set(await spotlightCandidates(query.name));
  const budget = { left: MAX_WALK_ENTRIES, hits: /** @type {string[]} */ ([]) };
  for (const root of searchRoots) {
    await walkForName(root, query.name, query.kind, 0, budget);
    if (budget.left <= 0) break;
  }
  for (const hit of budget.hits) hits.add(hit);
  const suffix = [
    query.rootName,
    ...query.relativePath.split("/").filter(Boolean),
  ];
  return [...hits].filter((hit) => pathHasSuffix(hit, suffix));
}

/**
 * @param {string} absPath
 * @param {ReturnType<typeof parseLocalFsQuery>} query
 * @returns {Promise<boolean>}
 */
async function candidateMatches(absPath, query) {
  if (!query) return false;
  let st;
  try {
    st = await fs.stat(absPath);
  } catch {
    return false;
  }
  if (query.kind === "directory") {
    if (!st.isDirectory()) return false;
    if (!query.childNames.length) return true;
    /** @type {string[]} */
    let children;
    try {
      children = await fs.readdir(absPath);
    } catch {
      return false;
    }
    return query.childNames.every((name) =>
      children.some((child) => namesEqual(child, name)),
    );
  }
  if (!st.isFile()) return false;
  if (query.size != null && st.size !== query.size) return false;
  if (query.sha256 && st.size <= MAX_HASH_BYTES) {
    try {
      return (await sha256File(absPath)) === query.sha256;
    } catch {
      return false;
    }
  }
  if (query.lastModified != null) {
    return Math.abs(st.mtimeMs - query.lastModified) < 2000;
  }
  return true;
}

/**
 * @param {unknown} rawQuery
 * @param {{ searchRoots?: string[] }} [opts]
 * @returns {Promise<{ path: string } | { error: string, status: number }>}
 */
export async function resolveLocalFsPath(rawQuery, opts = {}) {
  const query = parseLocalFsQuery(rawQuery);
  if (!query) return { error: "Invalid file lookup", status: 400 };
  const searchRoots = opts.searchRoots || defaultSearchRoots();
  const candidates = await collectCandidates(query, searchRoots);
  /** @type {string[]} */
  const matches = [];
  for (const candidate of candidates) {
    if (await candidateMatches(candidate, query))
      matches.push(path.resolve(candidate));
  }
  const unique = [...new Set(matches)];
  if (unique.length === 1) return { path: unique[0] };
  if (unique.length === 0)
    return { error: "Could not find this item on disk", status: 404 };
  return { error: "Found more than one matching path", status: 409 };
}

/**
 * @param {string} absPath
 * @param {{ execFileAsync?: typeof execFileAsync }} [opts]
 * @returns {Promise<void>}
 */
export async function revealInOsFileManager(absPath, opts = {}) {
  const run = opts.execFileAsync || execFileAsync;
  const resolved = path.resolve(absPath);
  if (process.platform === "darwin") {
    await run("open", ["-R", resolved]);
    return;
  }
  if (process.platform === "win32") {
    try {
      await run("explorer.exe", [`/select,${resolved}`]);
    } catch (err) {
      if (/** @type {{ code?: number }} */ (err).code !== 1) throw err;
    }
    return;
  }
  const uri = `file://${resolved
    .split(path.sep)
    .map((part) => encodeURIComponent(part))
    .join("/")}`;
  try {
    await run("dbus-send", [
      "--session",
      "--dest=org.freedesktop.FileManager1",
      "--type=method_call",
      "/org/freedesktop/FileManager1",
      "org.freedesktop.FileManager1.ShowItems",
      `array:string:${uri}`,
      "string:",
    ]);
  } catch {
    await run("xdg-open", [path.dirname(resolved)]);
  }
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
function hasLocalFsHeader(req) {
  const value = req.headers[LOCAL_FS_HEADER];
  return value === "1" || (Array.isArray(value) && value.includes("1"));
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
function requestHost(req) {
  const host = req.headers.host;
  if (typeof host === "string" && host) return host;
  const authority = req.headers[":authority"];
  if (typeof authority === "string" && authority) return authority;
  return "";
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @returns {boolean}
 */
function isSameOriginRequest(req) {
  const origin = req.headers.origin;
  const host = requestHost(req);
  if (!host) return false;
  if (!origin) return req.method === "GET" || req.method === "HEAD";
  try {
    return new URL(String(origin)).host === host;
  } catch {
    return false;
  }
}

/**
 * @param {import("node:http").IncomingMessage} req
 * @param {number} limit
 * @returns {Promise<Buffer>}
 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        reject(Object.assign(new Error("Body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/**
 * @param {import("node:http").ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Length": String(data.length),
  });
  res.end(data);
}

/**
 * Handle `/__local-fs` routes. Returns true when the request was consumed.
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 * @returns {Promise<boolean>}
 */
export async function handleLocalFsRequest(req, res) {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (
    url.pathname !== "/__local-fs" &&
    !url.pathname.startsWith("/__local-fs/")
  )
    return false;

  if (!hasLocalFsHeader(req) || !isSameOriginRequest(req)) {
    sendJson(res, 403, { error: "Forbidden" });
    return true;
  }

  if (
    url.pathname === "/__local-fs" &&
    (req.method === "GET" || req.method === "HEAD")
  ) {
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return true;
  }

  if (!req.headers.origin) {
    sendJson(res, 403, { error: "Forbidden" });
    return true;
  }

  /** @type {unknown} */
  let payload;
  try {
    const body = await readBody(req, MAX_BODY_BYTES);
    payload = JSON.parse(body.toString("utf8") || "null");
  } catch (err) {
    const status = /** @type {{ status?: number }} */ (err).status || 400;
    sendJson(res, status, { error: "Invalid request" });
    return true;
  }

  if (url.pathname === "/__local-fs/resolve") {
    const result = await resolveLocalFsPath(payload);
    if ("error" in result)
      sendJson(res, result.status, { error: result.error });
    else sendJson(res, 200, { path: result.path });
    return true;
  }

  if (url.pathname === "/__local-fs/reveal") {
    const result = await resolveLocalFsPath(payload);
    if ("error" in result) {
      sendJson(res, result.status, { error: result.error });
      return true;
    }
    try {
      await revealInOsFileManager(result.path);
      sendJson(res, 200, { ok: true, path: result.path });
    } catch {
      sendJson(res, 500, {
        error: "Could not show this item in the file system",
      });
    }
    return true;
  }

  sendJson(res, 404, { error: "Not found" });
  return true;
}
