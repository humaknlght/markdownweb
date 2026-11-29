/**
 * Persist hosts the user has confirmed for public Open URL fetches.
 */

import { normalizeHost } from "./github-url.js";

export const APPROVED_FETCH_HOSTS_KEY = "md-editor:approved-fetch-hosts";

/**
 * @returns {string[]}
 */
export function readApprovedFetchHosts() {
  try {
    const raw = localStorage.getItem(APPROVED_FETCH_HOSTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed.map((h) => normalizeHost(String(h || ""))).filter(Boolean),
      ),
    ];
  } catch {
    return [];
  }
}

/**
 * @param {string[]} hosts
 */
export function writeApprovedFetchHosts(hosts) {
  const cleaned = [
    ...new Set(
      (hosts || []).map((h) => normalizeHost(String(h || ""))).filter(Boolean),
    ),
  ];
  localStorage.setItem(APPROVED_FETCH_HOSTS_KEY, JSON.stringify(cleaned));
}

/**
 * @param {string} host
 * @returns {boolean}
 */
export function isApprovedFetchHost(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  return readApprovedFetchHosts().includes(normalized);
}

/**
 * @param {string} host
 * @returns {boolean}
 */
export function addApprovedFetchHost(host) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  const list = readApprovedFetchHosts();
  if (list.includes(normalized)) return true;
  list.push(normalized);
  writeApprovedFetchHosts(list);
  return true;
}

/**
 * Prompt once per host before a public https Open URL fetch.
 * @param {string} host
 * @param {{ confirm?: (message?: string) => boolean }} [deps]
 * @returns {boolean} true if the fetch may proceed
 */
export function ensureFetchHostApproved(host, deps = {}) {
  const normalized = normalizeHost(host);
  if (!normalized) return false;
  if (isApprovedFetchHost(normalized)) return true;
  const confirmFn =
    typeof deps.confirm === "function"
      ? deps.confirm
      : typeof globalThis.confirm === "function"
        ? globalThis.confirm.bind(globalThis)
        : () => false;
  const ok = confirmFn(
    `Fetch Markdown from “${normalized}”? You will not be asked again for this host.`,
  );
  if (!ok) return false;
  addApprovedFetchHost(normalized);
  return true;
}
