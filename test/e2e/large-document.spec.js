import {
  EDITOR_GUTTER_FULL_MAX,
  EDITOR_HIGHLIGHT_MAX,
  RENDER_EAGER_LOADING_MIN,
  RENDER_SECTIONS_MIN,
} from "../../src/app/constants.js";
import { expect, test } from "./fixtures.js";
import { fillEditor, openFreshApp, previewLocator } from "./helpers.js";

/** Markdown of at least `size` characters, in lines of `width`. */
function makeDoc(title, size, width = 500) {
  const filler = "lorem ipsum dolor sit amet ".repeat(width).slice(0, width);
  // Every fifth line is blank.
  const count = Math.ceil((size * 1.25) / width);
  const body = [];
  for (let i = 0; i < count; i++)
    body.push(i % 5 === 4 ? "" : `${i} ${filler}`);
  return `# ${title}\n\n${body.join("\n")}\nEnd of document`;
}

const openFile = (page, name, text) =>
  page.locator("#file-input").setInputFiles({
    name,
    mimeType: "text/markdown",
    buffer: Buffer.from(text),
  });

/** Record whether the spinner is showing whenever a render starts parsing. */
async function watchParses(page) {
  await page.evaluate(async () => {
    const { marked } = await import("/app/vendor-deps.js");
    const { hooks } = marked.defaults;
    const preprocess = hooks.preprocess;
    window.__parses = [];
    hooks.preprocess = function (src) {
      const spinner = document.getElementById("render-loading");
      const preview = document
        .getElementById("preview-frame")
        .contentDocument.getElementById("preview");
      window.__parses.push({
        length: src.length,
        spinner:
          spinner.classList.contains("is-visible") && spinner.checkVisibility(),
        preview: preview.textContent.slice(0, 60),
      });
      return preprocess.call(this, src);
    };
  });
}

const takeParses = (page) =>
  page.evaluate(() => window.__parses.splice(0, window.__parses.length));

const editorLook = (page) =>
  page.locator("#editor").evaluate((el) => ({
    color: getComputedStyle(el).color,
    selection: getComputedStyle(el, "::selection").color,
    overlay: getComputedStyle(document.getElementById("editor-highlight"))
      .color,
    paddingLeft: Number.parseFloat(getComputedStyle(el).paddingLeft),
  }));

test.describe("large documents", () => {
  test.beforeEach(({ page }) => {
    page.on("dialog", (dialog) => dialog.accept());
  });

  test("accept and reject show the spinner before parsing", async ({
    page,
  }) => {
    await openFreshApp(page);
    await fillEditor(page, "Original draft");
    await watchParses(page);
    const dialog = page.locator("#external-modal");

    await openFile(page, "a.md", "Rejected text");
    await dialog.locator(".external-modal-reject").click();
    await expect(previewLocator(page)).toContainText("Original draft");
    expect(await takeParses(page)).toEqual([
      expect.objectContaining({ spinner: true, preview: "" }),
    ]);

    await openFile(page, "b.md", "Accepted text");
    await dialog.locator(".external-modal-accept").click();
    await expect(previewLocator(page)).toContainText("Accepted text");
    expect(await takeParses(page)).toEqual([
      expect.objectContaining({ spinner: true, preview: "" }),
    ]);

    // Small in-place edits keep the delayed spinner.
    await fillEditor(page, "Small edit");
    expect(await takeParses(page)).toEqual([
      expect.objectContaining({ spinner: false }),
    ]);
    await expect(page.locator("#render-loading")).toBeHidden();
  });

  test("large files use lighter editor chrome and small files restore it", async ({
    page,
  }) => {
    test.slow();
    await openFreshApp(page);
    const editor = page.locator("#editor");
    const overlay = page.locator("#editor-highlight code");
    const gutter = page.locator("#editor-gutter-inner");
    const gutterBox = page.locator("#editor-gutter");
    const rows = gutter.locator(".editor-gutter-num");
    const wrapBtn = page.locator("#line-wrap-btn");
    if ((await wrapBtn.getAttribute("aria-pressed")) !== "true") {
      await wrapBtn.click();
    }

    const size = Math.max(EDITOR_GUTTER_FULL_MAX, RENDER_EAGER_LOADING_MIN);
    const doc = makeDoc("Big doc", size + 10_000, 250);
    const lineCount = doc.split("\n").length;

    await watchParses(page);
    await openFile(page, "big.md", doc);
    await expect(page.locator("#external-modal")).toBeVisible();
    await expect(editor).toHaveAttribute("data-plain-text", "1");
    await page.locator("#external-modal .external-modal-accept").click();
    await expect(previewLocator(page, "h1")).toContainText("Big doc", {
      timeout: 30_000,
    });
    expect((await takeParses(page))[0]).toMatchObject({ spinner: true });

    await expect(overlay).toHaveText("");
    let look = await editorLook(page);
    expect(look.color).toBe(look.overlay);
    expect(look.selection).toBe(look.overlay);
    await expect(gutterBox).toBeHidden();
    await expect(gutter.locator("*")).toHaveCount(0);
    const hiddenPad = look.paddingLeft;

    await previewLocator(page).evaluate((el) => {
      el.__last = el.lastElementChild;
    });
    // A local edit re-parses only nearby sections, without an eager spinner.
    await editor.evaluate((el) => {
      el.setRangeText(" edited", 9, 9, "end");
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(previewLocator(page, "h1")).toContainText("Big doc edited", {
      timeout: 30_000,
    });
    const [edit] = await takeParses(page);
    expect(edit.spinner).toBe(false);
    expect(edit.length).toBeLessThan(size / 10);
    // Blocks outside the edit stay in the preview DOM.
    expect(
      await previewLocator(page).evaluate((el) => el.__last.isConnected),
    ).toBe(true);

    // An edit that must re-parse a very large document spins over the old
    // preview. Open raw HTML keeps this one from being split.
    const replace = (at, len, text) =>
      editor.evaluate(
        (el, args) => {
          const [from, n, t] = args;
          el.setRangeText(t, from, from + n, "end");
          el.dispatchEvent(new Event("input", { bubbles: true }));
        },
        [at, len, text],
      );
    const slow = { timeout: 30_000 };
    await replace(18, 0, "<b>wide");
    await expect(previewLocator(page, "b").first()).toBeAttached(slow);
    await takeParses(page);
    await replace(25, 0, "r");
    await expect(previewLocator(page, "b").first()).toContainText(
      "wider",
      slow,
    );
    const [whole] = await takeParses(page);
    expect(whole.spinner).toBe(true);
    expect(whole.preview).toContain("Big doc");
    await replace(18, 8, "");
    await expect(previewLocator(page, "b")).toHaveCount(0, slow);

    await wrapBtn.click();
    const win = gutter.locator(".editor-gutter-window");
    await expect(win).toBeVisible();
    expect((await win.textContent()).split("\n")[0]).toBe("1");
    expect((await win.textContent()).split("\n").length).toBeLessThan(200);

    await editor.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(win).toHaveText(new RegExp(`\\n${lineCount}$`), {});

    await wrapBtn.click();
    await expect(gutterBox).toBeHidden();

    await editor.evaluate(async (el) => {
      const { showDiffPreviewPane } = await import("/app/diff-preview.js");
      showDiffPreviewPane(el.value, `${el.value}\nChanged`, {
        mode: "proofread",
      });
    });
    await expect(editor).not.toHaveAttribute("data-plain-text");
    await expect(gutterBox).toBeVisible();
    await expect(rows.first()).toHaveText("1");
    expect(
      await overlay.evaluate((el) => el.textContent.length),
    ).toBeGreaterThan(size);
    await page.evaluate(async () => {
      const { clearDiffPreviewPane } = await import("/app/diff-preview.js");
      clearDiffPreviewPane();
    });
    await expect(editor).toHaveAttribute("data-plain-text", "1");
    await expect(gutterBox).toBeHidden();
    await expect(overlay).toHaveText("");

    // Between the two limits: plain text, but every line is numbered.
    await fillEditor(page, makeDoc("Medium doc", EDITOR_HIGHLIGHT_MAX + 5_000));
    await expect(editor).toHaveAttribute("data-plain-text", "1");
    await expect(gutterBox).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(200);
    look = await editorLook(page);
    expect(look.paddingLeft).toBeGreaterThan(hiddenPad);

    await fillEditor(page, "# Small doc\n\nBack to normal");
    await expect(editor).not.toHaveAttribute("data-plain-text");
    await expect(overlay).toContainText("Back to normal");
    await expect(rows).toHaveText(["1", "2", "3"]);
    look = await editorLook(page);
    expect(look.color).toBe("rgba(0, 0, 0, 0)");
    expect(look.paddingLeft).toBeGreaterThan(hiddenPad);
  });

  test("edited sections render exactly like a whole parse", async ({
    page,
  }) => {
    await openFreshApp(page);
    const editor = page.locator("#editor");
    const chapters = [];
    for (let i = 0; i < 160; i++) {
      chapters.push(
        `## Chapter ${i} {#c${i}}`,
        `MARK${i} ${"lorem ipsum *dolor* ".repeat(14)}[^all] [link][ref] HTML :tada:`,
        `<div>raw ${i}</div>`,
        i % 5 ? `- one\n- [ ] two` : `Term\n: Meaning[^n${i}]`,
        i % 7
          ? "| a | `b|c` |\n| - | - |\n| 1 | 2 |"
          : "> [!TIP]\n> line\n> two",
        i % 5 ? `Unused ${i}` : `[^n${i}]: note ${i}`,
        "---",
      );
    }
    const doc = `---\ntitle: Sections\n---\n\nIntro\n\n*[HTML]: Hyper Text\n\n${chapters.join("\n\n")}\n\n[ref]: https://example.com\n\n[^all]: shared\n`;
    expect(doc.length).toBeGreaterThan(RENDER_SECTIONS_MIN);
    await fillEditor(page, doc);
    await watchParses(page);

    const compare = () =>
      editor.evaluate(async (el) => {
        const { marked } = await import("/app/vendor-deps.js");
        const preview = document
          .getElementById("preview-frame")
          .contentDocument.getElementById("preview");
        const tpl = document.createElement("template");
        const { trustedSanitizedHtml } = await import("/lib/trusted-html.js");
        tpl.innerHTML = trustedSanitizedHtml(
          marked.parse(el.value, { async: false }),
        );
        const shape = (root) =>
          [
            ...root.querySelectorAll(
              "[data-source-line], a[href^='#fn'], li[id^='fn-']",
            ),
          ].map((n) =>
            [
              n.tagName,
              n.getAttribute("data-source-line"),
              n.getAttribute("data-source-line-end"),
              n.id,
              n.textContent,
            ].join("|"),
          );
        const live = shape(preview);
        const want = shape(tpl.content);
        const at = live.findIndex((v, i) => v !== want[i]);
        return {
          at:
            at === -1 && live.length === want.length
              ? -1
              : [at, live[at], want[at]],
          links: [preview, tpl.content].map(
            (root) => root.querySelectorAll("a[href^='https']").length,
          ),
        };
      });

    for (const [marker, text] of [
      ["MARK2", "added2\n\n### Inserted\n\nmore [ref] HTML"],
      ["MARK80", "added80[^all]"],
      ["MARK150", "added150\nsecond line"],
      ["MARK120", "added120"],
      ["note 30", "renote30"],
    ]) {
      await takeParses(page);
      await editor.evaluate(
        (el, [from, to]) => {
          const at = el.value.indexOf(from);
          el.setRangeText(to, at, at + from.length, "end");
          el.dispatchEvent(new Event("input", { bubbles: true }));
        },
        [marker, text],
      );
      await expect(previewLocator(page)).toContainText(text.split(/[\n[]/)[0]);
      const parses = await takeParses(page);
      expect(
        parses.at(-1).length < doc.length,
        `${text} ${JSON.stringify(parses)}`,
      ).toBe(!text.includes("[^"));
      const result = await compare();
      expect(result.at).toBe(-1);
      expect(result.links[0]).toBe(result.links[1]);
    }
  });
});
