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
