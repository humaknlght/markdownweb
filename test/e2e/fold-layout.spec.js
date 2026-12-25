import { expect, test } from "./fixtures.js";
import { openFreshApp } from "./helpers.js";

/**
 * Emulate a partly folded dual-segment viewport through CDP.
 * @param {import('playwright/test').Page} page
 * @param {{
 *   width: number,
 *   height: number,
 *   orientation: "vertical" | "horizontal",
 *   offset: number,
 * }} fold
 */
async function emulateFoldedDevice(page, fold) {
  await page.setViewportSize({ width: fold.width, height: fold.height });
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setDeviceMetricsOverride", {
    width: fold.width,
    height: fold.height,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: fold.width,
    screenHeight: fold.height,
    displayFeature: {
      orientation: fold.orientation,
      offset: fold.offset,
      maskLength: 0,
    },
    devicePosture: { type: "folded" },
  });
  await client.send("Emulation.setDevicePostureOverride", {
    posture: { type: "folded" },
  });
  const ready = await page.evaluate(() => ({
    folded: matchMedia("(device-posture: folded)").matches,
    book: matchMedia("(horizontal-viewport-segments: 2)").matches,
    laptop: matchMedia("(vertical-viewport-segments: 2)").matches,
    segments: window.viewport?.segments?.length || 0,
  }));
  return { client, ready };
}

async function paneBoxes(page) {
  return page.evaluate(() => {
    const editor = document
      .getElementById("editor-pane")
      ?.getBoundingClientRect();
    const preview = document
      .getElementById("preview-pane")
      ?.getBoundingClientRect();
    const splitter = document
      .getElementById("splitter")
      ?.getBoundingClientRect();
    const segments = [...(window.viewport?.segments || [])].map((segment) => ({
      left: segment.left,
      right: segment.right,
      top: segment.top,
      bottom: segment.bottom,
    }));
    return { editor, preview, splitter, segments };
  });
}

test.describe("foldable device posture", () => {
  test("book posture puts the editor left of the seam and the preview right", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 720, height: 800 });
    await openFreshApp(page);
    await page.evaluate(() => localStorage.setItem("md-editor:split", "30"));

    const { ready } = await emulateFoldedDevice(page, {
      width: 720,
      height: 800,
      orientation: "vertical",
      offset: 360,
    });
    test.skip(
      !ready.folded || !ready.book || ready.segments < 2,
      "browser does not emulate folded viewport segments",
    );

    await expect
      .poll(async () => {
        const box = await paneBoxes(page);
        if (!box.editor || !box.preview || !box.splitter) return false;
        const seam =
          ((box.segments[0]?.right ?? 360) + (box.segments[1]?.left ?? 360)) /
          2;
        const splitterMid = box.splitter.left + box.splitter.width / 2;
        return (
          box.editor.right <= box.preview.left + 1 &&
          box.editor.right <= seam + 8 &&
          box.preview.left >= seam - 8 &&
          Math.abs(splitterMid - seam) < 12
        );
      })
      .toBe(true);

    const box = await paneBoxes(page);
    expect(box.editor.bottom).toBeGreaterThan(box.preview.top + 40);

    await page.locator("#overflow-btn").click();
    await expect(page.locator("#toolbar-actions")).toBeVisible();
    await expect(page.locator("#collapse-editor .side-collapse")).toBeVisible();
    await expect(
      page.locator("#collapse-editor .stacked-collapse"),
    ).toBeHidden();
    await expect(
      page.locator("#collapse-preview .side-collapse"),
    ).toBeVisible();
    await expect(
      page.locator("#collapse-preview .stacked-collapse"),
    ).toBeHidden();

    await page.locator("#collapse-editor").click();
    await expect(page.locator("#panes")).toHaveClass(/editor-collapsed/);
    await page.locator("#overflow-btn").click();
    await expect(page.locator("#toolbar-actions")).toBeVisible();
    await expect(page.locator("#collapse-editor .side-expand")).toBeVisible();
    await expect(page.locator("#collapse-editor .stacked-expand")).toBeHidden();
  });

  test("laptop posture puts the editor above the seam and the preview below", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 960, height: 871 });
    await openFreshApp(page);

    const { ready } = await emulateFoldedDevice(page, {
      width: 960,
      height: 871,
      orientation: "horizontal",
      offset: 395,
    });
    test.skip(
      !ready.folded || !ready.laptop || ready.segments < 2,
      "browser does not emulate folded viewport segments",
    );

    await expect
      .poll(async () => {
        const box = await paneBoxes(page);
        if (!box.editor || !box.preview || !box.splitter) return false;
        const seam =
          ((box.segments[0]?.bottom ?? 395) + (box.segments[1]?.top ?? 395)) /
          2;
        const splitterMid = box.splitter.top + box.splitter.height / 2;
        return (
          box.editor.bottom <= box.preview.top + 1 &&
          box.editor.bottom <= seam + 8 &&
          box.preview.top >= seam - 8 &&
          Math.abs(splitterMid - seam) < 12
        );
      })
      .toBe(true);

    const box = await paneBoxes(page);
    expect(box.preview.left).toBeLessThan(box.editor.right);
  });
});
