import { expect, test } from "./fixtures.js";
import { preparePage, previewLocator, waitForAppReady } from "./helpers.js";

/**
 * Every other e2e spec runs the unbundled `src/` tree. The production bundler
 * (esbuild + hooks/state mangler) only runs in `scripts/build.mjs`, so a
 * build-only break (missing export, bad import rewrite, mangled name) passes
 * those specs. This spec runs the built `dist/` bundle that `playwright.config.js`
 * rebuilds before the run, and fails the run if that build fails.
 */
const DIST_PORT = Number(process.env.E2E_DIST_PORT || 18766);
test.use({ baseURL: `https://127.0.0.1:${DIST_PORT}` });

/** @param {import("playwright/test").Page} page */
async function appEntryScript(page) {
  return page.evaluate(
    () =>
      [...document.scripts]
        .map((script) => script.src)
        .find((src) => /\/app\.[a-f0-9]{8}\.js$/.test(src)) ?? "",
  );
}

test.describe("production bundle (dist)", () => {
  test("boots the built app, renders the guide, and survives a reload", async ({
    page,
  }) => {
    await preparePage(page);
    await page.goto("/");
    await waitForAppReady(page);

    // Content-hashed entry only exists in dist/. Proves this is not `src/`.
    expect(await appEntryScript(page)).toMatch(/\/app\.[a-f0-9]{8}\.js$/);
    const appPreload = await page.evaluate(
      () =>
        [...document.querySelectorAll('link[rel="modulepreload"]')]
          .map((link) => link.getAttribute("href") || "")
          .find((href) => /(?:^|\/)app\.[a-f0-9]{8}\.js$/.test(href)) ?? "",
    );
    expect(appPreload).toMatch(/app\.[a-f0-9]{8}\.js$/);

    await expect(previewLocator(page, "h1").first()).toContainText(
      "Markdown Editor",
    );
    await expect(page.locator("#preview-pane")).not.toHaveAttribute(
      "aria-busy",
      "true",
    );
    await expect(page.locator("#preview-loading-cursor")).toBeHidden();

    await page.reload();
    await waitForAppReady(page);
    expect(await appEntryScript(page)).toMatch(/\/app\.[a-f0-9]{8}\.js$/);
    await expect(previewLocator(page, "h1").first()).toContainText(
      "Markdown Editor",
    );
    await expect(page.locator("#preview-loading-cursor")).toBeHidden();
  });
});
