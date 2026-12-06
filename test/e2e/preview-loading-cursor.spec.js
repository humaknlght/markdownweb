import { expect, test } from "./fixtures.js";
import { preparePage, waitForAppReady } from "./helpers.js";

/** 1×1 PNG. Held open so `window` `load` stays pending until the test releases it. */
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const SAMPLE_POINTS = ["#editor", ".toolbar", "#preview-pane"];

/**
 * Hit target and cursor under the center of a control.
 * @param {import("playwright/test").Page} page
 * @param {string} selector
 */
async function cursorUnder(page, selector) {
  return page.locator(selector).evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const x = Math.min(Math.max(rect.left + 12, 0), window.innerWidth - 1);
    const y = Math.min(Math.max(rect.top + 8, 0), window.innerHeight - 1);
    const hit = document.elementFromPoint(x, y);
    return {
      id: hit?.id || "",
      cursor: hit ? getComputedStyle(hit).cursor : "",
      x,
      y,
    };
  });
}

test("busy cursor covers the page only while the preview spinner is visible", async ({
  page,
}) => {
  await preparePage(page);
  await page.goto("/");
  await waitForAppReady(page);

  const layer = page.locator("#preview-loading-cursor");
  await expect(layer).toBeHidden();
  await expect(page.locator("html")).not.toHaveClass(/preview-loading/);

  for (const selector of SAMPLE_POINTS) {
    const idle = await cursorUnder(page, selector);
    expect(idle.id, selector).not.toBe("preview-loading-cursor");
    expect(idle.cursor, selector).not.toBe("progress");
  }

  await page.evaluate(async () => {
    const mod = await import("./app/ui-feedback.js");
    mod.beginRenderLoading({ eager: true });
  });

  await expect(layer).toBeVisible();
  await expect(page.locator("#render-loading")).toBeVisible();

  for (const selector of SAMPLE_POINTS) {
    const busy = await cursorUnder(page, selector);
    await page.mouse.move(busy.x, busy.y);
    expect(busy.id, selector).toBe("preview-loading-cursor");
    expect(busy.cursor, selector).toBe("progress");
  }

  await page.evaluate(async () => {
    const mod = await import("./app/ui-feedback.js");
    mod.endRenderLoading();
  });

  await expect(layer).toBeHidden();
  await expect(page.locator("#render-loading")).toBeHidden();

  for (const selector of SAMPLE_POINTS) {
    const done = await cursorUnder(page, selector);
    await page.mouse.move(done.x, done.y);
    expect(done.id, selector).not.toBe("preview-loading-cursor");
    expect(done.cursor, selector).not.toBe("progress");
  }
});

test("first preview parse waits for the rest of window load", async ({
  page,
}) => {
  await preparePage(page);

  /** @type {(() => void) | undefined} */
  let releaseHold;
  const hold = new Promise((resolve) => {
    releaseHold = resolve;
  });
  await page.route("**/e2e-load-hold.png", async (route) => {
    await hold;
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: TINY_PNG,
    });
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const add = () => {
      if (
        !document.documentElement ||
        document.getElementById("e2e-load-hold")
      ) {
        return;
      }
      const img = document.createElement("img");
      img.id = "e2e-load-hold";
      img.src = "/e2e-load-hold.png";
      img.alt = "";
      img.width = 1;
      img.height = 1;
      img.hidden = true;
      document.documentElement.appendChild(img);
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", add, { once: true });
    } else {
      add();
    }
  });

  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => performance.getEntriesByName("md-cursor-paint-wait-start").length > 0,
  );
  const stillWaiting = await page.evaluate(
    () => performance.getEntriesByName("md-cursor-paint-wait-end").length,
  );
  expect(stillWaiting).toBe(0);

  releaseHold?.();

  await page.waitForFunction(
    () => performance.getEntriesByName("md-cursor-paint-wait-end").length > 0,
  );
  const timing = await page.evaluate(() => {
    const start = performance.getEntriesByName("md-cursor-paint-wait-start")[0]
      .startTime;
    const end = performance.getEntriesByName("md-cursor-paint-wait-end")[0]
      .startTime;
    const nav = performance.getEntriesByType("navigation")[0];
    const leftUntilLoad = nav.loadEventStart - start;
    return {
      waitMs: end - start,
      leftUntilLoad,
      afterLoadMs: end - nav.loadEventStart,
    };
  });

  test.info().annotations.push({
    type: "parse wait",
    description: `${timing.waitMs.toFixed(1)}ms for the rest of load (${timing.leftUntilLoad.toFixed(1)}ms until load, ${timing.afterLoadMs.toFixed(1)}ms after)`,
  });

  // The parse stays blocked until load, then one timer turn.
  expect(timing.leftUntilLoad).toBeGreaterThan(0);
  expect(timing.waitMs).toBeGreaterThanOrEqual(timing.leftUntilLoad);
  expect(timing.afterLoadMs).toBeGreaterThanOrEqual(0);
  expect(timing.afterLoadMs).toBeLessThan(500);
});
