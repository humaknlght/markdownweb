import { test as base, expect } from "playwright/test";

/**
 * Browser console / page errors that are not app failures.
 * Keep this list tight — prefer fixing the app over growing ignores.
 * @param {string} text
 */
export function isIgnoredConsoleError(text) {
  // Chrome DevTools / automation probing sandboxed preview or zoom frames
  // (allow-same-origin without allow-scripts). Not an app script failure.
  if (
    /Blocked script execution in .+ because the document's frame is sandboxed and the 'allow-scripts' permission is not set/i.test(
      text,
    )
  ) {
    return true;
  }
  // Chrome logs these as console noise when the Permissions-Policy header
  // names features the build does not recognize yet.
  if (/Error with Permissions-Policy header/i.test(text)) {
    return true;
  }
  // Network failures (expected 404s in Open URL tests, CDN misses, etc.) —
  // not JavaScript exceptions.
  if (/^Failed to load resource:/i.test(text)) {
    return true;
  }
  // CI serves mkcert HTTPS; Chromium still logs this when the service worker
  // script is fetched even though Playwright ignores HTTPS errors for pages.
  if (
    /An SSL certificate error occurred when fetching the script/i.test(text)
  ) {
    return true;
  }
  return false;
}

/**
 * Attach console + pageerror listeners; push into `jsErrors`.
 * @param {import('playwright/test').Page} page
 * @param {string[]} jsErrors
 */
function attachJsErrorListeners(page, jsErrors) {
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (isIgnoredConsoleError(text)) return;
    const loc = msg.location();
    const where =
      loc?.url && loc.url !== "about:blank"
        ? ` (${loc.url}:${loc.lineNumber})`
        : "";
    jsErrors.push(`console.error: ${text}${where}`);
  });
  page.on("pageerror", (err) => {
    const text = err?.message || String(err);
    if (isIgnoredConsoleError(text)) return;
    jsErrors.push(`pageerror: ${text}`);
  });
}

/**
 * Playwright test with a zero-JS-console-error guarantee on every page in the
 * context (including pages from `context.newPage()`).
 */
export const test = base.extend({
  context: async ({ context }, use) => {
    /** @type {string[]} */
    const jsErrors = [];

    for (const page of context.pages()) {
      attachJsErrorListeners(page, jsErrors);
    }
    context.on("page", (page) => {
      attachJsErrorListeners(page, jsErrors);
    });

    await use(context);

    expect(
      jsErrors,
      `Unexpected JS errors in the browser console:\n${jsErrors.join("\n")}`,
    ).toEqual([]);
  },
});

export { expect };
