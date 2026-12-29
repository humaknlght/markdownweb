import fs from "node:fs/promises";
import path from "node:path";
import { startDistApache } from "./apache-dist-server.js";
import { expect, test } from "./fixtures.js";
import { installIsolatedClipboard, openFreshApp } from "./helpers.js";

const distDir = path.resolve(process.cwd(), "dist");

/**
 * Copy path asks once for the opened folder, then copies the joined OS path.
 * @param {import("playwright/test").Page} page
 * @param {import("playwright/test").BrowserContext} context
 * @param {string} [appPath]
 */
async function copyLocalFilePath(page, context, appPath = "/") {
  await installIsolatedClipboard(page, context);
  await page.addInitScript(() => {
    window.showDirectoryPicker = async () => {
      const opfs = await navigator.storage.getDirectory();
      const dir = await opfs.getDirectoryHandle("e2e-notes", {
        create: true,
      });
      const file = await dir.getFileHandle("hello.md", { create: true });
      const writable = await file.createWritable();
      await writable.write("# Hello from e2e\n");
      await writable.close();
      return dir;
    };
  });
  /** @type {string[]} */
  const prompts = [];
  page.on("dialog", (dialog) => {
    prompts.push(dialog.message());
    void dialog.accept("/tmp/e2e-notes");
  });

  await openFreshApp(page, appPath);
  await page.locator("#files-toggle-btn").click();
  await page.locator("#files-open-folder-btn").click();
  const row = page.locator('.files-tree-row[data-path="hello.md"]');
  await expect(row).toBeVisible();

  await row.click({ button: "right" });
  const menu = page.locator("#files-context-menu");
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-fs-action="copy-path"]')).toBeVisible();
  await expect(menu.locator('[data-fs-action="reveal-os"]')).toHaveCount(0);

  await menu.locator('[data-fs-action="copy-path"]').click();
  await expect(page.locator("#toast")).toHaveText("Path copied");
  await expect
    .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("/tmp/e2e-notes/hello.md");
  expect(prompts).toHaveLength(1);

  await page.evaluate(() => navigator.clipboard.writeText(""));
  await row.click({ button: "right" });
  await menu.locator('[data-fs-action="copy-path"]').click();
  await expect(page.locator("#toast")).toHaveText("Path copied");
  await expect
    .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("/tmp/e2e-notes/hello.md");
  expect(prompts).toHaveLength(1);

  await page.locator("#files-open-folder-btn").click();
  await expect(row).toBeVisible();
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await row.click({ button: "right" });
  await menu.locator('[data-fs-action="copy-path"]').click();
  await expect(page.locator("#toast")).toHaveText("Path copied");
  await expect
    .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
    .toBe("/tmp/e2e-notes/hello.md");
  expect(prompts).toHaveLength(2);
}

test.describe("local file copy path", () => {
  test("copies a joined path on Node", async ({ page, context }) => {
    await copyLocalFilePath(page, context);
  });

  test("copies a joined path on Apache", async ({ page, context }) => {
    test.setTimeout(120_000);
    await fs.access(path.join(distDir, ".htaccess"));
    const server = await startDistApache(distDir);
    try {
      await copyLocalFilePath(page, context, `${server.origin}/`);
    } finally {
      await server.stop();
    }
  });
});
