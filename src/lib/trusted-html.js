/**
 * Trusted Types policy for HTML sinks and script URLs (SW register).
 * When Trusted Types is unavailable, returns the string unchanged (Firefox/Safari).
 *
 * Policies are per-window: TrustedHTML created in the parent is not accepted on
 * same-origin iframe documents (preview / zoom / print). Pass the sink's
 * `document` (or its `defaultView`) when assigning into a frame.
 */

export const TRUSTED_HTML_POLICY_NAME = "md-editor";

/**
 * @typedef {{
 *   createHTML: (s: string) => unknown;
 *   createScriptURL?: (s: string) => unknown;
 * }} MdTrustedPolicy
 */

/** @type {WeakMap<object, { epoch: number, policy: MdTrustedPolicy | null }>} */
const policies = new WeakMap();

/** Bumped by {@link resetTrustedHtmlPolicyForTests} so caches invalidate. */
let policyEpoch = 0;

/**
 * @param {Window | Document | null | undefined} [scope]
 * @returns {object}
 */
function resolveWindow(scope) {
  if (scope && typeof scope === "object") {
    if ("defaultView" in scope && scope.defaultView) return scope.defaultView;
    if ("trustedTypes" in scope || "document" in scope) return scope;
  }
  return globalThis;
}

/**
 * @param {Window | Document | null | undefined} [scope]
 * @returns {MdTrustedPolicy | null}
 */
function getPolicy(scope) {
  const win = resolveWindow(scope);
  const cached = policies.get(win);
  if (cached && cached.epoch === policyEpoch) return cached.policy;

  const tt = /** @type {{ trustedTypes?: TrustedTypePolicyFactory }} */ (win)
    .trustedTypes;
  if (!tt || typeof tt.createPolicy !== "function") {
    policies.set(win, { epoch: policyEpoch, policy: null });
    return null;
  }
  try {
    const created = tt.createPolicy(TRUSTED_HTML_POLICY_NAME, {
      createHTML: (s) => String(s ?? ""),
      createScriptURL: (s) => String(s ?? ""),
    });
    policies.set(win, { epoch: policyEpoch, policy: created });
    return created;
  } catch {
    // Duplicate name (HMR) — fall back to passthrough; Chromium may still enforce.
    policies.set(win, { epoch: policyEpoch, policy: null });
    return null;
  }
}

/**
 * Mark DOMPurify (or otherwise sanitized) HTML for assignment to innerHTML.
 * @param {string} html
 * @param {Window | Document | null | undefined} [scope] Sink document/window
 * @returns {string | TrustedHTML}
 */
export function trustedSanitizedHtml(html, scope) {
  const s = String(html ?? "");
  const p = getPolicy(scope);
  return /** @type {string | TrustedHTML} */ (p ? p.createHTML(s) : s);
}

/**
 * Mark app-controlled static HTML (SVG icons, fixed placeholders).
 * @param {string} html
 * @param {Window | Document | null | undefined} [scope]
 * @returns {string | TrustedHTML}
 */
export function trustedStaticHtml(html, scope) {
  return trustedSanitizedHtml(html, scope);
}

/**
 * Mark a same-origin script URL (service worker registration).
 * @param {string} url
 * @param {Window | Document | null | undefined} [scope]
 * @returns {string | TrustedScriptURL}
 */
export function trustedScriptURL(url, scope) {
  const s = String(url ?? "");
  const p = getPolicy(scope);
  if (p?.createScriptURL) {
    return /** @type {string | TrustedScriptURL} */ (p.createScriptURL(s));
  }
  return s;
}

/**
 * `Document.write` under `require-trusted-types-for 'script'` needs TrustedHTML.
 * @param {Document} doc
 * @param {string} html
 */
export function writeTrustedHtml(doc, html) {
  doc.write(/** @type {string & TrustedHTML} */ (trustedStaticHtml(html, doc)));
}

/**
 * Point a DOMPurify instance at our `md-editor` policy so it does not call
 * `createPolicy("dompurify")` (which fails on a second instance without
 * CSP `'allow-duplicates'`).
 *
 * Injected per `sanitize()` call — not via `setConfig`. After `setConfig`,
 * DOMPurify freezes allowlists and ignores per-call `ADD_TAGS` (e.g.
 * `foreignObject` for Mermaid labels).
 * @param {{ sanitize?: (...args: unknown[]) => unknown, __mdTtPolicy?: boolean }} purify
 * @param {Window | Document | null | undefined} [scope]
 */
export function configureDomPurifyTrustedTypes(purify, scope) {
  const p = getPolicy(scope);
  if (!p || typeof purify?.sanitize !== "function" || purify.__mdTtPolicy) {
    return;
  }
  const original = purify.sanitize.bind(purify);
  purify.sanitize = (dirty, cfg = {}) =>
    original(dirty, { ...cfg, TRUSTED_TYPES_POLICY: p });
  purify.__mdTtPolicy = true;
}

/** @internal Reset cached policies (unit tests). */
export function resetTrustedHtmlPolicyForTests() {
  policyEpoch += 1;
}
