import { expect, test } from "./fixtures.js";
import {
  clearAppStorage,
  fillEditor,
  preparePage,
  previewLocator,
  waitForAppReady,
} from "./helpers.js";

/**
 * Simulate an installed PWA before app modules read display-mode / WCO.
 * @param {import('playwright/test').Page} page
 * @param {{ standalone?: boolean, wcoVisible?: boolean }} mode
 */
async function mockInstalledPwa(
  page,
  { standalone = true, wcoVisible = false } = {},
) {
  await page.addInitScript(
    ({ standalone: isStandalone, wcoVisible: overlayOn }) => {
      if (window !== window.top) return;
      const realMatchMedia = window.matchMedia.bind(window);
      const stub = (query, matches) => ({
        matches,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      });
      window.matchMedia = (query) => {
        // Title-bar PWA → standalone. Overlay on → window-controls-overlay.
        if (query === "(display-mode: standalone)") {
          return stub(query, isStandalone && !overlayOn);
        }
        if (query === "(display-mode: window-controls-overlay)") {
          return stub(query, overlayOn);
        }
        return realMatchMedia(query);
      };
      Object.defineProperty(navigator, "windowControlsOverlay", {
        configurable: true,
        value: {
          visible: overlayOn,
          getTitlebarAreaRect() {
            return {
              x: 72,
              y: 0,
              width: 900,
              height: 36,
              top: 0,
              left: 72,
              bottom: 36,
              right: 972,
            };
          },
          addEventListener() {},
          removeEventListener() {},
        },
      });
    },
    { standalone, wcoVisible },
  );
}

/**
 * @param {import('playwright/test').Page} page
 */
async function toolbarBorderWidths(page) {
  return page.locator(".toolbar").evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      top: s.borderTopWidth,
      bottom: s.borderBottomWidth,
      hasPwa: document.documentElement.hasAttribute("data-pwa"),
      hasWco: document.documentElement.hasAttribute("data-wco"),
    };
  });
}

test.describe("PWA toolbar chrome", () => {
  test("browser tab keeps the default bottom border only", async ({ page }) => {
    await preparePage(page);
    await page.goto("/");
    await waitForAppReady(page);
    await clearAppStorage(page);
    await page.goto("/");
    await waitForAppReady(page);

    const border = await toolbarBorderWidths(page);
    expect(border.hasPwa).toBe(false);
    expect(border.hasWco).toBe(false);
    expect(border.bottom).not.toBe("0px");
    // Base .toolbar has no border-top; computed may be 0px.
    expect(border.top).toBe("0px");
  });

  test("installed PWA with system title bar gets top and bottom borders", async ({
    page,
  }) => {
    await mockInstalledPwa(page, { standalone: true, wcoVisible: false });
    await preparePage(page);
    await page.goto("/");
    await waitForAppReady(page);

    const border = await toolbarBorderWidths(page);
    expect(border.hasPwa).toBe(true);
    expect(border.hasWco).toBe(false);
    expect(border.top).not.toBe("0px");
    expect(border.bottom).not.toBe("0px");
  });

  test("installed PWA with Window Controls Overlay removes top and bottom borders", async ({
    page,
  }) => {
    await mockInstalledPwa(page, { standalone: true, wcoVisible: true });
    await preparePage(page);
    await page.goto("/");
    await waitForAppReady(page);

    const border = await toolbarBorderWidths(page);
    expect(border.hasPwa).toBe(true);
    expect(border.hasWco).toBe(true);
    expect(border.top).toBe("0px");
    expect(border.bottom).toBe("0px");
  });

  test("Window Controls Overlay toolbar buttons are borderless icons", async ({
    page,
  }) => {
    await mockInstalledPwa(page, { standalone: true, wcoVisible: true });
    await preparePage(page);
    await page.goto("/");
    await waitForAppReady(page);

    const style = await page.locator("#overflow-btn").evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        borderTopColor: s.borderTopColor,
        backgroundColor: s.backgroundColor,
      };
    });
    // Transparent border (layout width may remain 1px) — not a visible chrome edge.
    expect(style.borderTopColor).toMatch(/rgba?\(\s*0,\s*0,\s*0,\s*0\s*\)/);
    expect(style.backgroundColor).toMatch(/rgba?\(\s*0,\s*0,\s*0,\s*0\s*\)/);
  });

  test("mermaid zoom dialog clears the Window Controls Overlay titlebar", async ({
    page,
  }) => {
    await mockInstalledPwa(page, { standalone: true, wcoVisible: true });
    await preparePage(page);
    await page.goto("/");
    await waitForAppReady(page);
    await clearAppStorage(page);
    await page.goto("/");
    await waitForAppReady(page);
    await page.evaluate(() => {
      localStorage.setItem(
        "md-editor:draft",
        JSON.stringify({ v: 1, docKey: "untitled", content: "" }),
      );
    });
    await page.goto("/");
    await waitForAppReady(page);

    await fillEditor(page, "```mermaid\nflowchart LR\n  A-->B\n```\n");
    const diagram = previewLocator(page, ".mermaid").first();
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });
    await diagram.locator(".mermaid-zoom-btn").click();

    const zoomDialog = page.locator("#mermaid-zoom-dialog");
    await expect(zoomDialog).toBeVisible();

    const layout = await zoomDialog.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const toolbarH = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(
          "--toolbar-h",
        ),
      );
      return {
        top: rect.top,
        left: rect.left,
        right: rect.right,
        bottom: rect.bottom,
        toolbarH,
        viewportW: window.innerWidth,
        viewportH: window.innerHeight,
      };
    });

    // Fully inside the viewport with rounded corners clear of the titlebar.
    expect(layout.toolbarH).toBeGreaterThan(0);
    expect(layout.top).toBeGreaterThanOrEqual(layout.toolbarH);
    expect(layout.left).toBeGreaterThanOrEqual(0);
    expect(layout.right).toBeLessThanOrEqual(layout.viewportW);
    expect(layout.bottom).toBeLessThanOrEqual(layout.viewportH);
  });
});
