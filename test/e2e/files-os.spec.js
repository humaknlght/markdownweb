import { expect, test } from "./fixtures.js";
import { openFreshApp } from "./helpers.js";

test.describe("local file OS actions", () => {
  test("copies the resolved path and reveals a local file", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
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

    /** @type {unknown} */
    let resolveBody = null;
    /** @type {unknown} */
    let revealBody = null;
    await page.route("**/__local-fs/resolve", async (route) => {
      resolveBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ path: "/tmp/e2e-notes/hello.md" }),
      });
    });
    await page.route("**/__local-fs/reveal", async (route) => {
      revealBody = route.request().postDataJSON();
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true }),
      });
    });

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-folder-btn").click();
    const row = page.locator('.files-tree-row[data-path="hello.md"]');
    await expect(row).toBeVisible();

    await row.click({ button: "right" });
    const menu = page.locator("#files-context-menu");
    await expect(menu).toBeVisible();
    await expect(menu.locator('[data-fs-action="copy-path"]')).toBeVisible();
    await expect(menu.locator('[data-fs-action="reveal-os"]')).toBeVisible();

    await menu.locator('[data-fs-action="copy-path"]').click();
    await expect(page.locator("#toast")).toHaveText("Path copied");
    await expect
      .poll(async () => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("/tmp/e2e-notes/hello.md");
    expect(resolveBody).toMatchObject({
      rootName: "e2e-notes",
      relativePath: "hello.md",
      kind: "file",
      name: "hello.md",
    });

    await row.click({ button: "right" });
    await menu.locator('[data-fs-action="reveal-os"]').click();
    await expect
      .poll(() => revealBody)
      .toMatchObject({
        rootName: "e2e-notes",
        relativePath: "hello.md",
        kind: "file",
        name: "hello.md",
      });
  });
});
