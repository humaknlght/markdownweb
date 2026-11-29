/**
 * Trusted Types policy for HTML sinks (preview morph, export, chrome icons).
 * When Trusted Types is unavailable, returns the string unchanged (Firefox/Safari).
 */

export const TRUSTED_HTML_POLICY_NAME = "md-editor";

/** @type {{ createHTML: (s: string) => unknown } | null | undefined} */
let policy;

/**
 * @returns {{ createHTML: (s: string) => unknown } | null}
 */
function getPolicy() {
  if (policy !== undefined) return policy;
  const tt = globalThis.trustedTypes;
  if (!tt || typeof tt.createPolicy !== "function") {
    policy = null;
    return null;
  }
  try {
    policy = tt.createPolicy(TRUSTED_HTML_POLICY_NAME, {
      createHTML: (s) => String(s ?? ""),
    });
  } catch {
    // Duplicate name (HMR) — fall back to passthrough; Chromium may still enforce.
    policy = null;
  }
  return policy;
}

/**
 * Mark DOMPurify (or otherwise sanitized) HTML for assignment to innerHTML.
 * @param {string} html
 * @returns {string | TrustedHTML}
 */
export function trustedSanitizedHtml(html) {
  const s = String(html ?? "");
  const p = getPolicy();
  return /** @type {string | TrustedHTML} */ (p ? p.createHTML(s) : s);
}

/**
 * Mark app-controlled static HTML (SVG icons, fixed placeholders).
 * @param {string} html
 * @returns {string | TrustedHTML}
 */
export function trustedStaticHtml(html) {
  return trustedSanitizedHtml(html);
}

/** @internal Reset cached policy (unit tests). */
export function resetTrustedHtmlPolicyForTests() {
  policy = undefined;
}
