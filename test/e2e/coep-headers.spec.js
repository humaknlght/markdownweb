import fs from "node:fs/promises";
import path from "node:path";
import {
  acceptEncodingsFor,
  collectHtmlUrls,
  expectedCoep,
  startDistApache,
} from "./apache-dist-server.js";
import { expect, test } from "./fixtures.js";

const distDir = path.resolve(process.cwd(), "dist");

/**
 * @param {string} urlPath
 * @param {string | null} csp
 * @returns {string | null} failure detail, or null when OK
 */
function helperCspFailure(urlPath, csp) {
  if (!csp) return "csp=(missing)";
  if (/\/mermaid-sandbox\//.test(urlPath)) {
    if (!/\bsandbox allow-scripts\b/.test(csp)) {
      return `csp missing sandbox allow-scripts: ${csp}`;
    }
    if (!/script-src blob:/.test(csp)) {
      return `csp missing script-src blob:: ${csp}`;
    }
    return null;
  }
  if (/\/url-fetch-helper\//.test(urlPath)) {
    if (!/connect-src 'self' https:/.test(csp)) {
      return `csp missing connect-src https:: ${csp}`;
    }
    return null;
  }
  if (/\/drive-helper\//.test(urlPath)) {
    if (!/accounts\.google\.com/.test(csp)) {
      return `csp missing accounts.google.com: ${csp}`;
    }
    return null;
  }
  // Main shell / other HTML: require Trusted Types (security deploy invariant).
  if (!/trusted-types md-editor/.test(csp)) {
    return `csp missing trusted-types md-editor: ${csp}`;
  }
  return null;
}

test.describe("production Apache COEP + helper CSP", () => {
  test("every HTML document sends COEP and the CSP that surface needs", async () => {
    test.setTimeout(120_000);
    await fs.access(path.join(distDir, ".htaccess"));

    const urls = await collectHtmlUrls(distDir);
    expect(
      urls.length,
      "dist has no HTML documents; run npm run build",
    ).toBeGreaterThan(0);
    expect(
      urls.some((url) =>
        /^\/mermaid-sandbox\/index\.[a-f0-9]{8}\.html$/.test(url),
      ),
      "production iframe loads the content-hashed sandbox document",
    ).toBe(true);

    const server = await startDistApache(distDir);
    /** @type {string[]} */
    const failures = [];
    try {
      for (const urlPath of urls) {
        const encodings = await acceptEncodingsFor(distDir, urlPath);
        for (const encoding of encodings) {
          const response = await fetch(`${server.origin}${urlPath}`, {
            headers: { "Accept-Encoding": encoding },
            redirect: "manual",
          });
          const coep = response.headers.get("cross-origin-embedder-policy");
          const csp = response.headers.get("content-security-policy");
          const expected = expectedCoep(urlPath);
          if (response.status !== 200 || coep !== expected) {
            failures.push(
              `${urlPath} [${encoding}] status=${response.status} coep=${coep ?? "(missing)"} expected=${expected}`,
            );
          }
          const cspIssue = helperCspFailure(urlPath, csp);
          if (cspIssue) {
            failures.push(`${urlPath} [${encoding}] ${cspIssue}`);
          }
        }
      }
    } finally {
      await server.stop();
    }

    expect(failures, failures.join("\n")).toEqual([]);
  });
});
