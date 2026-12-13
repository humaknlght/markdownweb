import { readFileSync } from "node:fs";
import path from "node:path";

/** `@import "./file.css";` or `@import "./file.css" (max-width: 800px);` */
const IMPORT_RE = /^@import\s+(?:url\(\s*)?(["'])([^"']+)\1\s*\)?\s*(.*?);$/;

/**
 * @param {string} line
 * @returns {{ href: string, media: string } | { blank: true } | null}
 */
function parseCssLine(line) {
  const t = line.trim();
  if (!t) return { blank: true };
  const m = t.match(IMPORT_RE);
  if (!m) return null;
  return { href: m[2], media: m[3].trim() };
}

/**
 * Absolute paths of an entry stylesheet and every local `@import`, in order.
 * @param {string} entryPath
 * @returns {string[]}
 */
export function collectCssGraphSync(entryPath, seen = new Set()) {
  const resolved = path.resolve(entryPath);
  if (seen.has(resolved)) {
    throw new Error(`Circular CSS import: ${resolved}`);
  }
  seen.add(resolved);
  const dir = path.dirname(resolved);
  const out = [resolved];
  for (const line of readFileSync(resolved, "utf8").split(/\r?\n/)) {
    const parsed = parseCssLine(line);
    if (!parsed || parsed.blank) continue;
    out.push(...collectCssGraphSync(path.join(dir, parsed.href), seen));
  }
  return out;
}

/**
 * Inline local `@import` rules so production can minify one stylesheet.
 * Consecutive imports that share a media query become a single `@media` block
 * so the built file does not grow from duplicated conditions.
 * @param {string} filePath
 * @returns {string}
 */
export function flattenCssFileSync(filePath, seen = new Set()) {
  const resolved = path.resolve(filePath);
  if (seen.has(resolved)) {
    throw new Error(`Circular CSS import: ${resolved}`);
  }
  seen.add(resolved);
  const dir = path.dirname(resolved);
  const lines = readFileSync(resolved, "utf8").split(/\r?\n/);
  const chunks = [];
  /** @type {{ href: string, media: string }[]} */
  let importRun = [];

  const flushImports = () => {
    if (!importRun.length) return;
    let i = 0;
    while (i < importRun.length) {
      const media = importRun[i].media;
      let j = i + 1;
      while (j < importRun.length && importRun[j].media === media) j += 1;
      const bodies = importRun
        .slice(i, j)
        .map((item) => flattenCssFileSync(path.join(dir, item.href), seen));
      if (media) {
        chunks.push(`@media ${media} {\n${bodies.join("\n")}\n}`);
      } else {
        chunks.push(bodies.join("\n"));
      }
      i = j;
    }
    importRun = [];
  };

  for (const line of lines) {
    const parsed = parseCssLine(line);
    if (parsed?.href) {
      importRun.push(parsed);
      continue;
    }
    if (parsed?.blank && importRun.length) continue;
    flushImports();
    chunks.push(line);
  }
  flushImports();
  return chunks.join("\n").replace(/\n+$/, "\n");
}
