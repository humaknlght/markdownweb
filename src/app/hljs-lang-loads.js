/**
 * Highlight.js grammar load bookkeeping. Kept free of imports so unit tests can
 * exercise it without the CDN module imports in `hljs-setup.js`.
 */

/**
 * Grammars most documents use. Fetched once after boot so they highlight
 * offline later. Every id must have an SRI entry in `cdn-integrity.json`.
 */
export const HLJS_WARMUP_LANGS = [
  "javascript",
  "typescript",
  "python",
  "bash",
  "json",
  "yaml",
  "sql",
  "css",
  "java",
  "go",
  "rust",
  "cpp",
];

/**
 * Memoize a retryable async load by key. A successful result (or a pending
 * load) is reused. A failed load is dropped from `cache`, so the next call
 * starts again. A grammar that failed while offline must load once the network
 * returns, not stay unavailable until reload.
 * @param {Map<string, Promise<boolean>>} cache
 * @param {string} key
 * @param {() => Promise<boolean>} start
 * @returns {Promise<boolean>}
 */
export function loadOnce(cache, key, start) {
  const existing = cache.get(key);
  if (existing) return existing;
  const pending = start().then(
    (ok) => {
      if (!ok) cache.delete(key);
      return ok;
    },
    () => {
      cache.delete(key);
      return false;
    },
  );
  cache.set(key, pending);
  return pending;
}
