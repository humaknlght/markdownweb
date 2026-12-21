import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  alignCompareLines,
  COMPARE_SPACER,
  paddedSideFromRows,
  unpadCompareText,
} from "../../src/lib/compare-align.js";

describe("compare line alignment", () => {
  it("inserts spacers so matching lines share a row", () => {
    const left = "# Title\n\nEric,\n\nLocal only.\n";
    const right = "# Title\n\nLocal only.\n";
    const rows = alignCompareLines(left, right);
    const leftSide = paddedSideFromRows(rows, "left");
    const rightSide = paddedSideFromRows(rows, "right");
    const leftLines = leftSide.text.split("\n");
    const rightLines = rightSide.text.split("\n");
    const leftShared = leftLines.indexOf("Local only.");
    const rightShared = rightLines.indexOf("Local only.");
    assert.equal(leftShared, rightShared);
    assert.equal(leftSide.lineNos[leftShared], 5);
    assert.equal(rightSide.lineNos[rightShared], 3);
    assert.equal(rightLines[2], COMPARE_SPACER);
    assert.equal(unpadCompareText(leftSide.text), left);
    assert.equal(unpadCompareText(rightSide.text), right);
  });

  it("aligns a moved matching line instead of pairing neighbors", () => {
    const left = [
      "# Title",
      "",
      "Local only. Not the Google sheet.",
      "",
      "Release line Eric key: 266",
      "",
      "Eric",
      "",
      "Non-working days.",
      "",
    ].join("\n");
    const right = [
      "# Title",
      "",
      "Eric,",
      "",
      "Local only. Not the Google sheet.",
      "",
      "Release line Eric Perret key: 266",
      "",
      "Non-working days.",
      "",
    ].join("\n");
    const rows = alignCompareLines(left, right);
    const leftSide = paddedSideFromRows(rows, "left");
    const rightSide = paddedSideFromRows(rows, "right");
    const leftLines = leftSide.text.split("\n");
    const rightLines = rightSide.text.split("\n");
    const shared = "Local only. Not the Google sheet.";
    const leftShared = leftLines.indexOf(shared);
    const rightShared = rightLines.indexOf(shared);
    assert.equal(leftShared, rightShared);
    assert.equal(leftSide.lineNos[leftShared], 3);
    assert.equal(rightSide.lineNos[rightShared], 5);
    const leftRelease = leftLines.indexOf("Release line Eric key: 266");
    const rightRelease = rightLines.indexOf(
      "Release line Eric Perret key: 266",
    );
    assert.equal(leftRelease, rightRelease);
    assert.equal(unpadCompareText(leftSide.text), left);
    assert.equal(unpadCompareText(rightSide.text), right);
  });
});
