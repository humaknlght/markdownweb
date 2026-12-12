import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMarkdown } from "../helpers/render.js";

/** Generous so slow CI / loaded pre-commit passes; quadratic scans took many seconds here. */
const BUDGET_MS = 5000;

/**
 * @param {string} source
 * @returns {{ html: string, ms: number }}
 */
function timeParse(source) {
  parseMarkdown("warm up :) ==x== H~2~O");
  const start = performance.now();
  const html = parseMarkdown(source);
  return { html, ms: performance.now() - start };
}

describe("large document render performance", () => {
  it("parses long prose paragraphs in linear time", () => {
    const sentence =
      "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do " +
      "eiusmod tempor incididunt ut labore et dolore magna aliqua. Visit " +
      "https://example.com/some/long/path?with=query for docs. ";
    const source = Array.from({ length: 60 }, () => sentence.repeat(80)).join(
      "\n\n",
    );
    const { html, ms } = timeParse(source);
    assert.match(html, /<p>Lorem ipsum/);
    assert.ok(ms < BUDGET_MS, `long paragraphs took ${ms.toFixed(0)}ms`);
  });

  it("parses long unbroken tokens without rescanning them", () => {
    const token = `data:${"ABCDoxyz0123:".repeat(4000)}`;
    const source = Array.from({ length: 10 }, () => token).join("\n\n");
    const { ms } = timeParse(source);
    assert.ok(ms < BUDGET_MS, `long tokens took ${ms.toFixed(0)}ms`);
  });

  it("parses paragraphs dense with emoji, mark, and sub/sup candidates", () => {
    const words = [
      "foo",
      "box",
      "o:)",
      ":wink:",
      "http://a.com/:)",
      "www.x.org/:-)",
      "==hi==",
      "::m::",
      "H~2~O",
      "x^2^",
      "~~s~~",
      "a:b",
      "cost:$5",
    ];
    let source = "";
    for (let p = 0; p < 40; p++) {
      let line = "";
      for (let w = 0; w < 600; w++) line += `${words[(p * 7 + w) % 13]} `;
      source += `${line}\n\n`;
    }
    const { html, ms } = timeParse(source);
    assert.match(html, /😇/);
    assert.match(html, /<mark>hi<\/mark>/);
    assert.match(html, /H<sub>2<\/sub>O/);
    assert.ok(ms < BUDGET_MS, `dense candidates took ${ms.toFixed(0)}ms`);
  });
});
