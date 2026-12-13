import { expect, test } from "./fixtures.js";
import { fillEditor, openFreshApp } from "./helpers.js";

/** Stub Chrome Writing Assistance APIs before app boot. */
async function stubWritingApis(page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;

    const session = {
      async write() {
        return "Generated **Markdown** line.";
      },
      async rewrite(text) {
        return String(text ?? "").replace(/\bquick\b/g, "swift");
      },
      async proofread(input) {
        const text = String(input ?? "");
        const corrected = text.replace(/\bteh\b/g, "the");
        return {
          correctedInput: corrected,
          corrections:
            corrected === text ? [] : [{ startIndex: 0, endIndex: 3 }],
        };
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
  });
}

async function openWritingTool(page, menuBtnId) {
  await expect(page.locator("#writing-tools-dropdown")).toBeVisible();
  await page.locator("#writing-tools-btn").click();
  await expect(page.locator("#writing-tools-menu")).toBeVisible();
  await page.locator(menuBtnId).click();
}

test.describe("writing tools", () => {
  test("Writing tools stay hidden when Chrome AI APIs are absent", async ({
    page,
  }) => {
    // Playwright Chromium may ship LanguageModel / Writer globals; strip them
    // so this case stays hermetic for “unsupported browser”.
    await page.addInitScript(() => {
      if (window !== window.top) return;
      for (const key of [
        "Writer",
        "Rewriter",
        "Proofreader",
        "LanguageModel",
      ]) {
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
    await openFreshApp(page);
    await expect(page.locator("#writing-tools-dropdown")).toBeHidden();
    await expect(page.locator("#ai-write-dialog")).toBeHidden();
    await expect(page.locator("#ai-rewrite-dialog")).toBeHidden();
    await expect(page.locator("#ai-proofread-dialog")).toBeHidden();
  });

  test("Write shows an in-dialog diff of the generated Markdown", async ({
    page,
  }) => {
    await stubWritingApis(page);
    await openFreshApp(page);
    await fillEditor(page, "# Doc\n\n");

    await openWritingTool(page, "#ai-write-menu-btn");
    await expect(page.locator("#ai-write-dialog")).toBeVisible();
    await page.locator("#ai-write-prompt").fill("Say hello");
    await page.locator("#ai-write-generate").click();

    await expect(page.locator("#ai-write-preview")).toBeVisible();
    await expect(
      page.locator("#ai-write-preview .ai-diff").first(),
    ).toBeVisible();
    await expect(page.locator("#ai-write-insert")).toBeVisible();
    // Write keeps the right pane for the live preview, not the compare titlebar.
    await expect(page.locator("#ai-diff-preview-titlebar")).toBeHidden();
  });

  test("Rewrite shows an in-dialog diff of the suggested rewrite", async ({
    page,
  }) => {
    await stubWritingApis(page);
    await openFreshApp(page);
    await fillEditor(page, "The quick brown fox.\n");

    await openWritingTool(page, "#ai-rewrite-menu-btn");
    await expect(page.locator("#ai-rewrite-dialog")).toBeVisible();
    await page.locator("#ai-rewrite-run").click();

    await expect(page.locator("#ai-rewrite-preview")).toBeVisible();
    await expect(
      page.locator("#ai-rewrite-preview .ai-diff").first(),
    ).toBeVisible();
    await expect(page.locator("#ai-rewrite-preview")).toContainText("swift");
    await expect(page.locator("#ai-diff-preview-titlebar")).toBeHidden();
  });

  test("Proofread opens the compare titlebar pane with highlighted edits", async ({
    page,
  }) => {
    await stubWritingApis(page);
    await openFreshApp(page);
    await fillEditor(page, "# Notes\n\nFix teh typo here.\n");

    await openWritingTool(page, "#ai-proofread-menu-btn");
    await expect(page.locator("#ai-proofread-dialog")).toBeVisible();
    await page.locator("#ai-proofread-run").click();

    await expect(page.locator("#ai-proof-editor-wrap")).toBeVisible();
    await expect(page.locator("#ai-diff-preview-titlebar")).toBeVisible();
    await expect(page.locator("#ai-diff-preview-title")).toHaveText(
      "Proofread",
    );
    await expect(page.locator("#ai-diff-preview-subtitle")).toBeVisible();
    await expect(
      page.locator("#ai-proof-highlight .ai-diff").first(),
    ).toBeVisible();
    await expect(page.locator("#ai-proof-editor")).toHaveValue(/the typo/);

    await page.locator("#ai-proofread-cancel").click();
    await expect(page.locator("#ai-proof-editor-wrap")).toBeHidden();
    await expect(page.locator("#ai-diff-preview-titlebar")).toBeHidden();
  });

  test("compare titlebar defaults cover write and rewrite modes", async ({
    page,
  }) => {
    await openFreshApp(page);
    await fillEditor(page, "# Title\n\nbody\n");

    const modes = await page.evaluate(async () => {
      const { showDiffPreviewPane, clearDiffPreviewPane } = await import(
        "/app/diff-preview.js"
      );
      const out = [];
      for (const mode of ["write", "rewrite", "proofread"]) {
        showDiffPreviewPane("# Title\n\nbody\n", "# Title\n\nedited body\n", {
          mode,
        });
        out.push({
          mode,
          title: document.getElementById("ai-diff-preview-title")?.textContent,
          subtitle: document.getElementById("ai-diff-preview-subtitle")
            ?.textContent,
          subtitleHidden: document.getElementById("ai-diff-preview-subtitle")
            ?.hidden,
          paneOpen: document.body.dataset.aiProofPreview === "1",
        });
      }
      clearDiffPreviewPane();
      return out;
    });

    expect(modes).toEqual([
      {
        mode: "write",
        title: "Write",
        subtitle: "Generated Markdown",
        subtitleHidden: false,
        paneOpen: true,
      },
      {
        mode: "rewrite",
        title: "Rewrite",
        subtitle: "Suggested rewrite",
        subtitleHidden: false,
        paneOpen: true,
      },
      {
        mode: "proofread",
        title: "Proofread",
        subtitle: "Suggested corrections",
        subtitleHidden: false,
        paneOpen: true,
      },
    ]);
    await expect(page.locator("#ai-proof-editor-wrap")).toBeHidden();
  });
});
