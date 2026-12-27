import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures.js";
import {
  closeSettings,
  fillEditor,
  openFreshApp,
  openSettings,
  previewLocator,
} from "./helpers.js";

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

const MARKDOWN = `# Export

- [x] Done
- With code:

  \`\`\`js
  if (a) {
    b();
  }
  \`\`\`

| Name | Qty |
| :--- | ---: |
| Pear | 12 |

\`\`\`mermaid
flowchart LR
  A[Start] --> B[Finish]
\`\`\`
`;

/**
 * @param {import("playwright/test").Page} page
 * @param {"docx" | "rtf"} format
 */
async function exportAs(page, format) {
  await page.locator("#export-btn").click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator(`[data-export="${format}"]`).click(),
  ]);
  return readFile(await download.path());
}

/** The PNG stored in an uncompressed DOCX zip. @param {Buffer} docx */
function firstPng(docx) {
  const start = docx.indexOf(PNG_SIGNATURE);
  if (start < 0) return null;
  // IEND is the last chunk: its name is followed by a 4-byte checksum.
  return docx.subarray(start, docx.indexOf("IEND", start) + 8);
}

/** Count distinct colors, so a blank image fails. */
function countColors(page, png) {
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    return new Set(new Uint32Array(data.buffer)).size;
  }, png.toString("base64"));
}

test.describe("DOCX and RTF export", () => {
  test("keeps code, tables, tasks, and Mermaid diagrams", async ({ page }) => {
    await openFreshApp(page);
    await fillEditor(page, MARKDOWN);
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible();

    const docx = await exportAs(page, "docx");
    const xml = docx.toString("utf8");
    const texts = Array.from(
      xml.matchAll(/<w:t xml:space="preserve">([^<]*)<\/w:t>/g),
      (m) => m[1],
    );
    expect(texts).toEqual([
      "Export",
      "☑ Done",
      "• With code:",
      "if (a) {",
      "  b();",
      "}",
      "Name",
      "Qty",
      "Pear",
      "12",
    ]);
    expect(xml).toContain("<w:tbl>");
    expect(xml).toContain('descr="Diagram: Start, Finish"');

    const png = firstPng(docx);
    expect(png).not.toBeNull();
    expect(await countColors(page, png)).toBeGreaterThan(10);

    const rtf = (await exportAs(page, "rtf")).toString("utf8");
    expect(rtf).toContain("\\f1 \\fs18   b();\\par}");
    expect(rtf.match(/\\trowd/g)).toHaveLength(2);
    const hex = rtf.match(/\\pngblip[^\n]*\n([0-9a-f\n]+)\}/)?.[1] ?? "";
    expect(hex.replaceAll("\n", "")).toBe(png.toString("hex"));
  });
});

test.describe("hand-drawn diagram export", () => {
  // The service worker caches the font, which would hide the blocked request.
  test.use({ serviceWorkers: "block" });

  test("hand-drawn labels keep their font, and export without it", async ({
    page,
  }) => {
    await openFreshApp(page);
    await fillEditor(page, MARKDOWN);
    await openSettings(page);
    await page.locator("#mermaid-look-select").selectOption("handDrawn");
    await closeSettings(page);
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible();

    // The page's own @font-face is already loaded; only block the export's.
    let blocked = 0;
    const fontUrl = "**/Excalifont-Regular.woff2";
    await page.route(fontUrl, (route) => {
      if (route.request().resourceType() !== "fetch") return route.continue();
      blocked++;
      return route.abort();
    });
    const fallback = firstPng(await exportAs(page, "docx"));
    expect(blocked).toBe(1);
    expect(await countColors(page, fallback)).toBeGreaterThan(10);

    // Sketch strokes are seeded, so only the label font can differ.
    await page.unroute(fontUrl);
    const drawn = firstPng(await exportAs(page, "docx"));
    const again = firstPng(await exportAs(page, "docx"));
    expect(drawn.equals(fallback)).toBe(false);
    expect(again.equals(drawn)).toBe(true);
  });
});
