import { expect, test } from "./fixtures.js";
import { openFreshApp } from "./helpers.js";

/** History restore prompts when the untitled draft is dirty — always accept. */
function acceptDiscardDialogs(page) {
  page.on("dialog", (dialog) => dialog.accept());
}

/**
 * Advance the idle debounce, then wait until IndexedDB + localStorage index
 * reflect a tip whose title matches `titleRe`.
 */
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

async function restoreHistoryAt(page, index) {
  await page.keyboard.press("Escape");
  await page.locator("#history-btn").click();
  const item = page.locator("#history-menu .history-item-restore").nth(index);
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.locator("#history-menu")).toBeHidden();
}

async function compareHistoryAt(page, index) {
  await page.keyboard.press("Escape");
  await page.locator("#history-btn").click();
  const item = page.locator("#history-menu .history-item-compare").nth(index);
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.locator("#history-menu")).toBeHidden();
}

test.describe("history", () => {
  test("records a history entry after idle debounce and restores it", async ({
    page,
  }) => {
    acceptDiscardDialogs(page);
    await page.clock.install();
    await openFreshApp(page);

    await page.locator("#editor").fill("# History One\n\nFirst version.");
    await pushHistoryNow(page, /History One|First/);

    await page.locator("#history-btn").click();
    await expect(
      page.locator("#history-menu .history-item .item-title").first(),
    ).toContainText(/History One|First/);
    await expect(
      page.locator("#history-menu .history-item-restore").first(),
    ).toBeVisible();
    await expect(
      page.locator("#history-menu .history-item-compare").first(),
    ).toBeVisible();
    await page.keyboard.press("Escape");

    await page.locator("#editor").fill("# History Two\n\nSecond version.");
    await pushHistoryNow(page, /History Two|Second/);

    await restoreHistoryAt(page, 1);
    await expect(page.locator("#editor")).toHaveValue(
      /History One|First version/,
    );
  });

  test("compare shows a highlighted diff against the current document", async ({
    page,
  }) => {
    acceptDiscardDialogs(page);
    await page.clock.install();
    await openFreshApp(page);

    await page.locator("#editor").fill("# History One\n\nFirst version.");
    await pushHistoryNow(page, /History One|First/);
    await page.locator("#editor").fill("# History Two\n\nSecond version.");
    await pushHistoryNow(page, /History Two|Second/);
    await page.clock.resume();

    await compareHistoryAt(page, 1);
    await expect(page.locator("#ai-proof-editor-wrap")).toBeVisible();
    await expect(page.locator("#ai-diff-preview-titlebar")).toBeVisible();
    await expect(page.locator("#ai-diff-preview-title")).toContainText(
      /History One|First/,
    );
    await expect(page.locator("#ai-diff-preview-subtitle")).toBeVisible();
    await expect(page.locator("#ai-diff-preview-close")).toBeVisible();
    await expect(
      page.locator("#ai-proof-highlight .ai-diff").first(),
    ).toBeVisible();
    await expect(
      page
        .locator(
          "#ai-proof-highlight .hljs-section, #ai-proof-highlight .hljs-code",
        )
        .first(),
    ).toBeVisible();
    await expect(page.locator("#ai-proof-editor")).toHaveValue(
      /History One|First version/,
    );
    await expect(page.locator("#editor")).toHaveValue(
      /History Two|Second version/,
    );
    await expect(page.locator("#view-mode-main-btn")).toBeDisabled();
    await expect(page.locator("#view-mode-menu-btn")).toBeDisabled();

    await page.locator("#ai-diff-preview-close").click();
    await expect(page.locator("#ai-proof-editor-wrap")).toBeHidden();
    await expect(page.locator("#view-mode-main-btn")).toBeEnabled();
    await expect(page.locator("#view-mode-menu-btn")).toBeEnabled();
  });

  test("compare wrap width matches across themes", async ({ page }) => {
    test.setTimeout(90_000);
    acceptDiscardDialogs(page);
    await page.clock.install();
    await openFreshApp(page);

    const long =
      "A long prose line that should wrap in both panes when the column is narrow enough for soft wrap testing of compare alignment. ".repeat(
        4,
      );
    const base = `# Wrap Check\n\n${long}\n`;
    await page.locator("#editor").fill(base);
    await pushHistoryNow(page, /Wrap Check/);
    await page.locator("#editor").fill(`${base}\nEdited tip.\n`);
    await pushHistoryNow(page, /Wrap Check/);
    await page.clock.resume();

    // Ensure soft-wrap is on for this assertion.
    const wrapBtn = page.locator("#line-wrap-btn");
    if ((await wrapBtn.getAttribute("aria-pressed")) !== "true") {
      await wrapBtn.click();
    }

    await compareHistoryAt(page, 1);
    await expect(page.locator("#ai-proof-editor-wrap")).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(() => document.body.dataset.compareWrap === "1"),
      )
      .toBe(true);

    // Uneven split so a naive full-pane width would diverge.
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--split", "32%");
      window.dispatchEvent(new Event("resize"));
    });

    const themes = [
      "github-light",
      "github-dark",
      "sepia",
      "terminal",
      "salesforce",
      "fancy",
      "zen",
    ];

    for (const theme of themes) {
      // Theme <select> often lives in the overflow menu — set via DOM.
      await page.evaluate((t) => {
        const sel = document.getElementById("theme-select");
        if (!sel) throw new Error("missing #theme-select");
        sel.value = t;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        window.dispatchEvent(new Event("resize"));
      }, theme);

      if (theme === "zen") {
        await expect
          .poll(async () =>
            page.evaluate(() =>
              Boolean(document.getElementById("zen-theme-css")),
            ),
          )
          .toBe(true);
        await page.evaluate(() => window.dispatchEvent(new Event("resize")));
      }

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const left = document.getElementById("editor");
              const right = document.getElementById("ai-proof-editor");
              const formatBar = document.getElementById("format-bar");
              const titlebar = document.getElementById(
                "ai-diff-preview-titlebar",
              );
              const previewPane = document.getElementById("preview-pane");
              const leftHl = document.getElementById("editor-highlight");
              const rightHl = document.getElementById("ai-proof-highlight");
              if (
                !left ||
                !right ||
                !leftHl ||
                !rightHl ||
                left.clientWidth <= 0
              )
                return null;
              // Allow 1px subpixel/theme chrome drift; wraps still match.
              if (Math.abs(left.clientWidth - right.clientWidth) > 1) {
                return null;
              }
              // Wait until overlay gutters catch up (set in rAF after theme/resize).
              if (
                Math.abs(left.clientWidth - leftHl.clientWidth) > 1 ||
                Math.abs(right.clientWidth - rightHl.clientWidth) > 1
              ) {
                return null;
              }
              const mark = document.querySelector(
                "#ai-proof-highlight .ai-diff",
              );
              const barH = formatBar?.getBoundingClientRect().height ?? 0;
              const titleH = titlebar?.getBoundingClientRect().height ?? 0;
              const topDelta = Math.abs(
                left.getBoundingClientRect().top -
                  right.getBoundingClientRect().top,
              );
              return {
                left: left.clientWidth,
                right: right.clientWidth,
                padL: getComputedStyle(left).paddingLeft,
                padR: getComputedStyle(right).paddingLeft,
                markPad: mark ? getComputedStyle(mark).paddingLeft : "0px",
                markPadRight: mark
                  ? getComputedStyle(mark).paddingRight
                  : "0px",
                theme: document.documentElement.getAttribute("data-theme"),
                previewPad: getComputedStyle(previewPane).padding,
                barTitleDelta: Math.abs(barH - titleH),
                editorTopDelta: topDelta,
                leftHlDelta: Math.abs(left.clientWidth - leftHl.clientWidth),
                rightHlDelta: Math.abs(right.clientWidth - rightHl.clientWidth),
              };
            }),
          { timeout: 8_000 },
        )
        .toEqual(
          expect.objectContaining({
            theme,
            markPad: "0px",
            markPadRight: "0px",
            previewPad: "0px",
          }),
        );

      const align = await page.evaluate(() => {
        const left = document.getElementById("editor");
        const right = document.getElementById("ai-proof-editor");
        const leftHl = document.getElementById("editor-highlight");
        const rightHl = document.getElementById("ai-proof-highlight");
        const formatBar = document.getElementById("format-bar");
        const titlebar = document.getElementById("ai-diff-preview-titlebar");
        return {
          barTitleDelta: Math.abs(
            (formatBar?.getBoundingClientRect().height ?? 0) -
              (titlebar?.getBoundingClientRect().height ?? 0),
          ),
          editorTopDelta: Math.abs(
            left.getBoundingClientRect().top -
              right.getBoundingClientRect().top,
          ),
          leftHlDelta: Math.abs(left.clientWidth - leftHl.clientWidth),
          rightHlDelta: Math.abs(right.clientWidth - rightHl.clientWidth),
        };
      });
      expect(
        align.barTitleDelta,
        `${theme}: titlebar height vs format-bar`,
      ).toBeLessThanOrEqual(1);
      expect(
        align.editorTopDelta,
        `${theme}: editor tops should share a baseline`,
      ).toBeLessThanOrEqual(1);
      expect(
        align.leftHlDelta,
        `${theme}: left highlight width vs editor content box`,
      ).toBeLessThanOrEqual(1);
      expect(
        align.rightHlDelta,
        `${theme}: right highlight width vs proof editor content box`,
      ).toBeLessThanOrEqual(1);
    }
  });

  test("theme change while comparing re-syncs Salesforce padding and baselines", async ({
    page,
  }) => {
    acceptDiscardDialogs(page);
    await page.clock.install();
    await openFreshApp(page);

    await page.locator("#editor").fill("# Theme Sync\n\nBody line.\n");
    await pushHistoryNow(page, /Theme Sync/);
    await page.locator("#editor").fill("# Theme Sync\n\nBody line edited.\n");
    await pushHistoryNow(page, /Theme Sync/);
    await page.clock.resume();

    await page.evaluate(() => {
      const sel = document.getElementById("theme-select");
      sel.value = "github-light";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await compareHistoryAt(page, 1);
    await expect(page.locator("#ai-proof-editor-wrap")).toBeVisible();

    await page.evaluate(() => {
      const sel = document.getElementById("theme-select");
      sel.value = "salesforce";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await expect
      .poll(async () =>
        page.evaluate(() => ({
          theme: document.documentElement.getAttribute("data-theme"),
          previewPad: getComputedStyle(document.getElementById("preview-pane"))
            .padding,
          barTitleDelta: Math.abs(
            document.getElementById("format-bar").getBoundingClientRect()
              .height -
              document
                .getElementById("ai-diff-preview-titlebar")
                .getBoundingClientRect().height,
          ),
          editorTopDelta: Math.abs(
            document.getElementById("editor").getBoundingClientRect().top -
              document.getElementById("ai-proof-editor").getBoundingClientRect()
                .top,
          ),
          widthDelta: Math.abs(
            document.getElementById("editor").clientWidth -
              document.getElementById("ai-proof-editor").clientWidth,
          ),
          leftHlDelta: Math.abs(
            document.getElementById("editor").clientWidth -
              document.getElementById("editor-highlight").clientWidth,
          ),
        })),
      )
      .toEqual(
        expect.objectContaining({
          theme: "salesforce",
          previewPad: "0px",
        }),
      );

    const metrics = await page.evaluate(() => ({
      barTitleDelta: Math.abs(
        document.getElementById("format-bar").getBoundingClientRect().height -
          document
            .getElementById("ai-diff-preview-titlebar")
            .getBoundingClientRect().height,
      ),
      editorTopDelta: Math.abs(
        document.getElementById("editor").getBoundingClientRect().top -
          document.getElementById("ai-proof-editor").getBoundingClientRect()
            .top,
      ),
      widthDelta: Math.abs(
        document.getElementById("editor").clientWidth -
          document.getElementById("ai-proof-editor").clientWidth,
      ),
      leftHlDelta: Math.abs(
        document.getElementById("editor").clientWidth -
          document.getElementById("editor-highlight").clientWidth,
      ),
    }));
    expect(metrics.barTitleDelta).toBeLessThanOrEqual(1);
    expect(metrics.editorTopDelta).toBeLessThanOrEqual(1);
    expect(metrics.widthDelta).toBeLessThanOrEqual(1);
    expect(metrics.leftHlDelta).toBeLessThanOrEqual(1);
  });

  test("re-saving an older revision keeps the chain intact", async ({
    page,
  }) => {
    acceptDiscardDialogs(page);
    await page.clock.install();
    await openFreshApp(page);

    // Large enough that reverse patches are used (not full bodies).
    const docs = {
      A: `# Alpha\n\n${"alpha line\n".repeat(50)}`,
      B: `# Bravo\n\n${"bravo line\n".repeat(50)}`,
      C: `# Charlie\n\n${"charlie line\n".repeat(50)}`,
      D: `# Delta\n\n${"delta line\n".repeat(50)}`,
    };

    for (const [key, titleRe] of [
      ["A", /Alpha/],
      ["B", /Bravo/],
      ["C", /Charlie/],
      ["D", /Delta/],
    ]) {
      await page.locator("#editor").fill(docs[key]);
      await pushHistoryNow(page, titleRe);
    }

    await page.locator("#editor").fill(docs.B);
    await pushHistoryNow(page, /Bravo/);

    // Let real time flow again for menu / restore interactions.
    await page.clock.resume();

    await page.locator("#history-btn").click();
    const items = page.locator("#history-menu .history-item");
    await expect(items.first().locator(".item-title")).toContainText(/Bravo/);
    const count = await items.count();
    expect(count).toBeGreaterThanOrEqual(3);
    await page.keyboard.press("Escape");

    await expect(page.locator("#editor")).toHaveValue(/Bravo/);

    for (let i = 0; i < Math.min(count, 4); i++) {
      await restoreHistoryAt(page, i);
      const value = await page.locator("#editor").inputValue();
      const labels = ["Alpha", "Bravo", "Charlie", "Delta"].filter((l) =>
        value.includes(l),
      );
      expect(labels.length, `corrupt history body: ${value.slice(0, 80)}`).toBe(
        1,
      );
      expect(value.startsWith(`# ${labels[0]}`)).toBe(true);
    }
  });
});
