import { expect, test } from "./fixtures.js";
import {
  closeSettings,
  fillEditor,
  openFreshApp,
  openSettings,
  previewLocator,
} from "./helpers.js";

/** @param {string} source */
const mermaid = (source) => `# Chart\n\n\`\`\`mermaid\n${source}\n\`\`\`\n`;

/** @param {import("playwright/test").Locator} svg */
function pieColors(svg) {
  return svg.evaluate((el) => {
    const fill = (node) => getComputedStyle(node).fill;
    return {
      slices: Array.from(el.querySelectorAll("path.pieCircle"), fill),
      legend: Object.fromEntries(
        Array.from(el.querySelectorAll("g.legend"), (item) => [
          item.querySelector("text").textContent,
          fill(item.querySelector("rect")),
        ]),
      ),
    };
  });
}

/** Date labels on the axis, left to right. */
function axisLabels(svg) {
  return svg.evaluate((el) => ({
    ticks: el.querySelectorAll(".grid .tick line").length,
    labels: Array.from(el.querySelectorAll(".grid .tick text"), (text) => {
      const { left, right } = text.getBoundingClientRect();
      return { text: text.textContent, left, right };
    }).sort((a, b) => a.left - b.left),
  }));
}

function expectNoOverlap(labels) {
  for (let i = 1; i < labels.length; i++) {
    expect(labels[i].left).toBeGreaterThan(labels[i - 1].right);
  }
}

test.describe("Mermaid charts", () => {
  test("pie legend colors match their slices", async ({ page }) => {
    await openFreshApp(page);
    // Mermaid draws no slice under 1%, but still lists it in the legend.
    await fillEditor(
      page,
      mermaid(
        'pie title Pets\n  "Dogs" : 40\n  "Newts" : 0.1\n  "Cats" : 60\n  "Fish" : 20',
      ),
    );
    const svg = previewLocator(page, ".mermaid > svg");
    for (const theme of ["github-light", "github-dark", "fancy"]) {
      await openSettings(page);
      await page.locator("#theme-select").selectOption(theme);
      await closeSettings(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(svg).toBeVisible();
      await expect(async () => {
        const { slices, legend } = await pieColors(svg);
        expect(new Set(slices).size).toBe(3);
        expect([legend.Dogs, legend.Cats, legend.Fish]).toEqual(slices);
        expect(slices).not.toContain(legend.Newts);
      }).toPass({ timeout: 10_000 });
    }
  });

  test("pie slices all get their own color", async ({ page }) => {
    await openFreshApp(page);
    const names = Array.from({ length: 12 }, (_, i) => `Item ${i + 1}`);
    await fillEditor(
      page,
      mermaid(`pie\n${names.map((name) => `  "${name}" : 10`).join("\n")}`),
    );
    const svg = previewLocator(page, ".mermaid > svg");
    await expect(svg).toBeVisible();
    const { slices, legend } = await pieColors(svg);
    expect(new Set(slices).size).toBe(12);
    expect(names.map((name) => legend[name])).toEqual(slices);
  });

  test("hand-drawn pie colors follow the theme", async ({ page }) => {
    await openFreshApp(page);
    const names = Array.from({ length: 12 }, (_, i) => `Item ${i + 1}`);
    await fillEditor(
      page,
      mermaid(`pie\n${names.map((name) => `  "${name}" : 10`).join("\n")}`),
    );
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible();
    await openSettings(page);
    await page.locator("#mermaid-look-select").selectOption("handDrawn");
    await closeSettings(page);
    const svg = previewLocator(page, ".mermaid > svg[data-mermaid-sketched]");
    await expect(svg).toBeVisible();
    for (const theme of ["github-light", "github-dark", "fancy"]) {
      await openSettings(page);
      await page.locator("#theme-select").selectOption(theme);
      await closeSettings(page);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(async () => {
        const { palette, fills } = await svg.evaluate((el) => {
          const root = getComputedStyle(document.documentElement);
          const probe = document.createElement("canvas").getContext("2d");
          const hex = (color) => {
            probe.fillStyle = color;
            return probe.fillStyle;
          };
          return {
            palette: Array.from({ length: 12 }, (_, i) =>
              hex(root.getPropertyValue(`--mermaid-pie-${i + 1}`).trim()),
            ),
            fills: Array.from(
              el.querySelectorAll("path"),
              (path) => getComputedStyle(path).fill,
            )
              .filter((fill) => fill !== "none")
              .map(hex),
          };
        });
        // Slices first, then the legend boxes in the same order.
        expect(fills).toEqual([...palette, ...palette]);
      }).toPass({ timeout: 10_000 });
    }
  });

  test("hand-drawn pies sketched in another theme still get the current colors", async ({
    page,
  }) => {
    await openFreshApp(page);
    // What the sandbox returns when the theme changes while it is sketching:
    // fills from the old theme (here fancy) with github-light now active.
    const fills = await page.evaluate(async () => {
      const { normalizeMermaidHandDrawnColors } = await import(
        "/app/mermaid/sketch.js"
      );
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      const add = (tag, attrs) => {
        const el = document.createElementNS(ns, tag);
        for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
        svg.append(el);
      };
      const box = "M0 0h9v9z";
      add("path", { d: box, fill: "none", stroke: "#333333" });
      add("path", { d: box, fill: "#1588a8" });
      add("path", { d: box, fill: "#f5c40d" });
      add("text", { class: "slice" });
      add("text", { class: "slice" });
      add("path", { d: box, fill: "#1588a8" });
      add("path", { d: box, fill: "#f5c40d" });
      document.body.append(svg);
      normalizeMermaidHandDrawnColors(svg);
      return Array.from(svg.querySelectorAll("path"), (path) =>
        path.getAttribute("fill"),
      );
    });
    const pie = ["var(--mermaid-pie-1)", "var(--mermaid-pie-2)"];
    expect(fills).toEqual(["none", ...pie, ...pie]);
  });

  test("gantt date labels do not overlap", async ({ page }) => {
    await openFreshApp(page);
    await fillEditor(
      page,
      mermaid(
        "gantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section One\n" +
          "  Task A :a1, 2026-01-01, 10d\n  Task B :after a1, 8d",
      ),
    );
    const svg = previewLocator(page, ".mermaid > svg");
    await expect(svg).toBeVisible();
    const { ticks, labels } = await axisLabels(svg);
    expectNoOverlap(labels);
    // Every grid line stays, and the first date is always labeled.
    expect(labels.length).toBeGreaterThan(2);
    expect(labels.length).toBeLessThan(ticks);
    expect(labels[0].text).toBe("2026-01-01");
  });

  test("gantt keeps every date label that fits", async ({ page }) => {
    await openFreshApp(page);
    await fillEditor(
      page,
      mermaid(
        "gantt\n  dateFormat YYYY-MM-DD\n  axisFormat %d\n  section One\n" +
          "  Task A :a1, 2026-01-01, 10d\n  Task B :after a1, 8d",
      ),
    );
    const svg = previewLocator(page, ".mermaid > svg");
    await expect(svg).toBeVisible();
    const { ticks, labels } = await axisLabels(svg);
    expectNoOverlap(labels);
    expect(labels).toHaveLength(ticks);
  });
});
