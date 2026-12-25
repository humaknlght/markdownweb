import { expect, test } from "./fixtures.js";
import { fillEditor, openFreshApp } from "./helpers.js";

/** History restore prompts when the untitled draft is dirty — always accept. */
function acceptDiscardDialogs(page) {
  page.on("dialog", (dialog) => dialog.accept());
}

async function pushHistoryNow(page, titleRe) {
  await page.clock.fastForward(16_000);
  await expect
    .poll(
      async () => {
        const title = await page.evaluate(() => {
          try {
            const hist = JSON.parse(
              localStorage.getItem("md-editor:history") || "{}",
            );
            return hist.entries?.[0]?.title || "";
          } catch {
            return "";
          }
        });
        return title;
      },
      { timeout: 15_000, intervals: [50, 100, 200, 400] },
    )
    .toMatch(titleRe);
}

async function compareHistoryAt(page, index) {
  await page.keyboard.press("Escape");
  await page.locator("#history-btn").click();
  const item = page.locator("#history-menu .history-item-compare").nth(index);
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.locator("#history-menu")).toBeHidden();
}

async function stubPromptApi(page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const session = {
      async prompt() {
        return "TLDR: The current document replaces First version with Second version.\n\nThe compared version still uses the earlier wording.";
      },
      async *promptStreaming() {
        await new Promise((resolve) => setTimeout(resolve, 250));
        yield "TLDR: The current document replaces First version with Second version.\n\nThe compared version still uses the earlier wording.";
      },
      destroy() {},
    };
    globalThis.LanguageModel = {
      async availability() {
        return "available";
      },
      async create(opts) {
        const listeners = [];
        opts?.monitor?.({
          addEventListener(type, fn) {
            if (type === "downloadprogress") listeners.push(fn);
          },
        });
        for (const fn of listeners) fn({ loaded: 0.42 });
        await new Promise((resolve) => setTimeout(resolve, 250));
        for (const fn of listeners) fn({ loaded: 1 });
        await new Promise((resolve) => setTimeout(resolve, 250));
        return session;
      },
    };
  });
}

async function stripPromptApi(page) {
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

async function openHistoryCompare(page) {
  acceptDiscardDialogs(page);
  await page.clock.install();
  await openFreshApp(page);
  await fillEditor(page, "# History One\n\nFirst version.");
  await pushHistoryNow(page, /History One|First/);
  await fillEditor(page, "# History Two\n\nSecond version.");
  await pushHistoryNow(page, /History Two|Second/);
  await page.clock.resume();
  await compareHistoryAt(page, 1);
  await expect(page.locator("#ai-proof-editor-wrap")).toBeVisible();
}

test.describe("compare explain", () => {
  test("Explain stays hidden when the Prompt API is absent", async ({
    page,
  }) => {
    await stripPromptApi(page);
    await openHistoryCompare(page);
    await expect(page.locator("#compare-explain-btn")).toBeHidden();
  });

  test("Explain floats on the right compare pane and opens a local AI summary", async ({
    page,
  }) => {
    await stubPromptApi(page);
    await openHistoryCompare(page);

    const btn = page.locator("#compare-explain-btn");
    await expect(btn).toBeVisible();
    await expect(btn).toHaveText(/AI Explain/);
    const wrap = page.locator("#ai-proof-editor-wrap");
    const btnBox = await btn.boundingBox();
    const wrapBox = await wrap.boundingBox();
    expect(btnBox).toBeTruthy();
    expect(wrapBox).toBeTruthy();
    expect(btnBox.x + btnBox.width).toBeGreaterThan(
      wrapBox.x + wrapBox.width - 80,
    );
    expect(btnBox.y).toBeLessThan(wrapBox.y + 80);

    await btn.click();
    await expect(page.locator("#compare-explain-dialog")).toBeVisible();
    await expect(page.locator("#compare-explain-status")).toContainText(
      /Downloading model… 42%/,
    );
    await expect(page.locator("#compare-explain-status")).toContainText(
      /Loading model…/,
    );
    await expect(page.locator("#compare-explain-status")).toContainText(
      /Generating AI difference summary…/,
    );
    await expect(page.locator("#compare-explain-title")).toHaveText(
      "Explain differences with AI",
    );
    await expect(page.locator("#compare-explain-desc")).toContainText(
      /on-device AI/,
    );
    await expect(page.locator("#compare-explain-body")).toContainText(/TLDR:/);
    await expect(page.locator("#compare-explain-body")).toContainText(
      /First version/,
    );
    await expect(page.locator("#compare-explain-body")).toContainText(
      /Second version/,
    );
    await expect(page.locator("#compare-explain-body")).not.toContainText(
      /These are the differences/,
    );

    await page.locator("#compare-explain-close").click();
    await expect(page.locator("#compare-explain-dialog")).toBeHidden();

    await page.locator("#ai-diff-preview-close").click();
    await expect(page.locator("#ai-proof-editor-wrap")).toBeHidden();
    await expect(btn).toBeHidden();
  });
});
