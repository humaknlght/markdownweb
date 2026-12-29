import { expect, test } from "./fixtures.js";
import {
  installIsolatedClipboard,
  openSettings,
  preparePage,
  waitForAppReady,
} from "./helpers.js";

test.describe("install AI skill", () => {
  test("More menu opens the skill install dialog and serves the zip", async ({
    page,
    context,
  }) => {
    await installIsolatedClipboard(page, context);
    await preparePage(page);
    await page.goto("/");
    await waitForAppReady(page);

    await openSettings(page);
    await page.locator("#install-skill-btn").click();

    const dialog = page.locator("#install-skill-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#install-skill-command")).toContainText(
      "npx skills add",
    );
    await expect(page.locator("#install-skill-command")).toContainText(
      "/skills/review-markdown.zip",
    );

    await page.locator("#install-skill-copy-btn").click();
    await expect(page.locator("#install-skill-copy-btn")).toHaveText("Copied");
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain("/skills/review-markdown.zip");

    const zip = await page.request.get("/skills/review-markdown.zip");
    expect(zip.ok()).toBeTruthy();
    expect(zip.headers()["content-type"]).toMatch(/zip/);
    const body = await zip.body();
    expect(body.subarray(0, 2).toString("utf8")).toBe("PK");

    const sha = await page.request.get("/skills/review-markdown.zip.sha256");
    expect(sha.ok()).toBeTruthy();
    const hash = (await sha.text()).trim();
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    await expect(page.locator("#install-skill-hash")).toHaveText(
      `SHA-256 ${hash}`,
    );

    await page.locator("#install-skill-dialog .external-modal-accept").click();
    await expect(dialog).toBeHidden();
  });
});
