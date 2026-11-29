/**
 * Same-origin url-fetch-helper protocol + URL validation (shared by helper + app).
 */

export const URL_FETCH_MSG_TYPE = "md-editor:url-fetch";
export const URL_FETCH_MSG_VERSION = 1;
export const URL_FETCH_HELPER_PATH = "./url-fetch-helper/";

/** Soft cap for remote Markdown bodies (~1 MiB of UTF-8). */
export const URL_FETCH_MAX_BYTES = 1 * 1024 * 1024;

/** Fetch timeout inside the helper. */
export const URL_FETCH_TIMEOUT_MS = 30_000;

/**
 * @typedef {{
 *   type: typeof URL_FETCH_MSG_TYPE,
 *   v: number,
 *   action: string,
 *   req?: string,
 *   url?: string,
 *   authorization?: string,
 *   content?: string,
 *   name?: string,
 *   error?: string,
 *   code?: string,
 * }} UrlFetchMessage
 */

/**
 * @param {unknown} data
 * @returns {data is UrlFetchMessage}
 */
export function isUrlFetchMessage(data) {
  if (!data || typeof data !== "object") return false;
  const msg = /** @type {Record<string, unknown>} */ (data);
  return (
    msg.type === URL_FETCH_MSG_TYPE &&
    msg.v === URL_FETCH_MSG_VERSION &&
    typeof msg.action === "string"
  );
}

/**
 * @param {Partial<UrlFetchMessage> & { action: string }} fields
 * @returns {UrlFetchMessage}
 */
export function makeUrlFetchMessage(fields) {
  return {
    type: URL_FETCH_MSG_TYPE,
    v: URL_FETCH_MSG_VERSION,
    ...fields,
  };
}

/**
 * Unwrap IPv4-mapped IPv6 (`::ffff:127.0.0.1` / `::ffff:7f00:1`) to dotted IPv4.
 * @param {string} host Lowercased hostname without brackets.
 * @returns {string | null}
 */
export function unwrapIpv4MappedHost(host) {
  let rest = null;
  if (host.startsWith("::ffff:")) rest = host.slice("::ffff:".length);
  else if (host.startsWith("0:0:0:0:0:ffff:"))
    rest = host.slice("0:0:0:0:0:ffff:".length);
  else return null;

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(rest)) return rest;

  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest);
  if (!hex) return null;
  const hi = Number.parseInt(hex[1], 16);
  const lo = Number.parseInt(hex[2], 16);
  if (!Number.isFinite(hi) || !Number.isFinite(lo)) return null;
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

/**
 * @param {string} host Dotted IPv4.
 * @returns {boolean}
 */
function isBlockedIpv4(host) {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const octets = v4.slice(1).map((n) => Number(n));
  if (octets.some((n) => n > 255)) return true;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

/**
 * Reject localhost, *.local, link-local, and private IP literals (browser-side
 * SSRF hygiene for Open URL / url-fetch-helper — not a full SSRF fix).
 *
 * Hostname-only: the browser resolves DNS after this check. A public name that
 * later rebinds to loopback/LAN still reaches that address over HTTPS; JS cannot
 * do post-DNS IP checks without a trusted proxy.
 * @param {string} hostname
 * @returns {boolean}
 */
export function isBlockedFetchHost(hostname) {
  const host = String(hostname || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "local" || host.endsWith(".local")) return true;
  if (host === "::1" || host === "0.0.0.0") return true;

  const mapped = unwrapIpv4MappedHost(host);
  if (mapped) return isBlockedIpv4(mapped);

  // IPv4 (including dotted decimals only).
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return isBlockedIpv4(host);

  // IPv6 link-local (fe80::/10), unique-local (fc00::/7), loopback variants.
  if (host.includes(":")) {
    if (host === "0:0:0:0:0:0:0:1" || host === "0:0:0:0:0:0:0:0") return true;
    const head = host.split(":", 1)[0] || "";
    if (/^fe[89ab]/i.test(head)) return true;
    if (/^f[cd]/i.test(head)) return true;
    return false;
  }

  return false;
}

/**
 * Absolute https URLs only (no credentials in the URL userinfo).
 * Blocks localhost / private / link-local / IPv4-mapped hostnames (see
 * {@link isBlockedFetchHost}; DNS rebinding remains a residual browser risk).
 * @param {string} value
 * @returns {URL | null}
 */
export function parseHttpsUrl(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return null;
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (isBlockedFetchHost(url.hostname)) return null;
  return url;
}

/**
 * File name hint from a URL path (last segment), or untitled.md.
 * @param {string | URL} value
 * @returns {string}
 */
export function fileNameFromUrl(value) {
  try {
    const url = value instanceof URL ? value : new URL(String(value));
    const parts = url.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] || "";
    if (last && !last.includes("\\")) {
      try {
        return decodeURIComponent(last);
      } catch {
        return last;
      }
    }
  } catch {
    /* ignore */
  }
  return "untitled.md";
}

/**
 * Soft content-type allow for Markdown / text / opaque octet-stream.
 * @param {string | null | undefined} contentType
 * @returns {boolean}
 */
export function isAllowedFetchContentType(contentType) {
  if (!contentType) return true;
  const base = contentType.split(";")[0].trim().toLowerCase();
  if (!base) return true;
  if (base.startsWith("text/")) return true;
  if (base === "application/octet-stream") return true;
  if (base === "application/json") return true;
  if (base.includes("markdown")) return true;
  return false;
}

/**
 * Hosts that should never be fetched anonymously (auth / CORS dead ends).
 * @param {string} hostname
 * @returns {boolean}
 */
export function isAuthGatedHost(hostname) {
  const host = String(hostname || "")
    .trim()
    .toLowerCase();
  if (!host) return false;
  return (
    host === "slack.com" ||
    host.endsWith(".slack.com") ||
    host === "slack-files.com" ||
    host.endsWith(".slack-files.com") ||
    host === "slack-edge.com" ||
    host.endsWith(".slack-edge.com")
  );
}
