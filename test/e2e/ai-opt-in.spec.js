import { expect, test } from "./fixtures.js";
import { openFreshApp, openSettings } from "./helpers.js";

async function stubWritingApis(page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const session = {
      async write() {
        return "Generated **Markdown** line.";
      },
      async rewrite(text) {
        return String(text ?? "");
      },
      async proofread(input) {
        return { correctedInput: String(input ?? ""), corrections: [] };
      },
      async prompt() {
        return "TLDR: stub";
      },
      destroy() {},
    };
    for (const key of ["Writer", "Rewriter", "Proofreader"]) {
      globalThis[key] = {
        async availability() {
          return "available";
        },
        async create() {
          return session;
        },
      };
    }
    globalThis.LanguageModel = {
      async availability() {
        return "available";
      },
      async create() {
        return session;
      },
    };
  });
}

async function stripWritingApis(page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    for (const key of ["Writer", "Rewriter", "Proofreader", "LanguageModel"]) {
      try {
        delete globalThis[key];
      } catch {
        /* ignore */
      }
      try {
        Object.defineProperty(globalThis, key, {
          configurable: true,
          get() {
            return undefined;
          },
        });
      } catch {
        /* ignore */
      }
    }
  });
}

test.describe("AI opt-in", () => {
  test("first launch asks to enable AI features and explains them", async ({
    page,
  }) => {
    await stubWritingApis(page);
    await openFreshApp(page, "/", { aiFeatures: "prompt" });

    const dialog = page.locator("#ai-opt-in-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#ai-opt-in-title")).toHaveText(
      "Enable AI features?",
    );
    await expect(page.locator("#ai-opt-in-desc")).toContainText(/on-device AI/);
    await expect(dialog).toContainText(/Write/);
    await expect(dialog).toContainText(/Rewrite/);
    await expect(dialog).toContainText(/Proofread/);
    await expect(dialog).toContainText(/AI Explain/);
    await expect(page.locator("#writing-tools-dropdown")).toBeHidden();
  });

  test("enabling AI features shows Writing tools and remembers the choice", async ({
    page,
  }) => {
    await stubWritingApis(page);
    await openFreshApp(page, "/", { aiFeatures: "prompt" });

    await expect(page.locator("#ai-opt-in-dialog")).toBeVisible();
    await page.locator("#ai-opt-in-dialog .external-modal-accept").click();
    await expect(page.locator("#ai-opt-in-dialog")).toBeHidden();
    await expect(page.locator("#writing-tools-dropdown")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem("md-editor:ai-features")),
      )
      .toBe("1");

    await page.reload();
    await expect(page.locator("#ai-opt-in-dialog")).toBeHidden();
    await expect(page.locator("#writing-tools-dropdown")).toBeVisible();
  });

  test("Not now keeps AI tools hidden and Enable AI features reopens the prompt", async ({
    page,
  }) => {
    await stubWritingApis(page);
    await openFreshApp(page, "/", { aiFeatures: "prompt" });

    await expect(page.locator("#ai-opt-in-dialog")).toBeVisible();
    await page.locator("#ai-opt-in-dialog .external-modal-reject").click();
    await expect(page.locator("#ai-opt-in-dialog")).toBeHidden();
    await expect(page.locator("#writing-tools-dropdown")).toBeHidden();
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem("md-editor:ai-features")),
      )
      .toBe("0");

    await openSettings(page);
    await expect(page.locator("#enable-ai-features-btn")).toBeVisible();
    await page.locator("#enable-ai-features-btn").click();
    await expect(page.locator("#ai-opt-in-dialog")).toBeVisible();
    await page.locator("#ai-opt-in-dialog .external-modal-accept").click();
    await expect(page.locator("#writing-tools-dropdown")).toBeVisible();
  });

  test("does not prompt when Chrome AI APIs are absent", async ({ page }) => {
    await stripWritingApis(page);
    await openFreshApp(page, "/", { aiFeatures: "prompt" });
    await expect(page.locator("#ai-opt-in-dialog")).toBeHidden();
    await expect(page.locator("#writing-tools-dropdown")).toBeHidden();
    await openSettings(page);
    await expect(page.locator("#enable-ai-features-btn")).toBeHidden();
  });
});
