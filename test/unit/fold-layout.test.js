import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  foldSeamSplitPercent,
  foldSplitAxis,
  mediaMatches,
} from "../../src/app/fold-layout.js";

function fakeMatchMedia(matches) {
  return (query) => ({ matches: Boolean(matches[query]) });
}

describe("foldSplitAxis", () => {
  it("returns book when the device is folded with side-by-side segments", () => {
    const matchMedia = fakeMatchMedia({
      "(device-posture: folded)": true,
      "(device-posture: continuous)": false,
      "(horizontal-viewport-segments: 2)": true,
      "(vertical-viewport-segments: 2)": false,
    });
    assert.equal(foldSplitAxis(matchMedia), "book");
  });

  it("returns laptop when the device is folded with stacked segments", () => {
    const matchMedia = fakeMatchMedia({
      "(device-posture: folded)": true,
      "(device-posture: continuous)": false,
      "(horizontal-viewport-segments: 2)": false,
      "(vertical-viewport-segments: 2)": true,
    });
    assert.equal(foldSplitAxis(matchMedia), "laptop");
  });

  it("ignores dual segments while the posture is continuous", () => {
    const matchMedia = fakeMatchMedia({
      "(device-posture: folded)": false,
      "(device-posture: continuous)": true,
      "(horizontal-viewport-segments: 2)": true,
    });
    assert.equal(foldSplitAxis(matchMedia), null);
  });

  it("uses segments alone when the posture API is absent", () => {
    const matchMedia = fakeMatchMedia({
      "(horizontal-viewport-segments: 2)": true,
    });
    assert.equal(foldSplitAxis(matchMedia), "book");
  });
});

describe("foldSeamSplitPercent", () => {
  it("places a book split on the vertical seam", () => {
    const percent = foldSeamSplitPercent(
      "book",
      { left: 0, top: 48, width: 720, height: 700 },
      [
        { x: 0, y: 0, width: 360, height: 800, right: 360 },
        { x: 360, y: 0, width: 360, height: 800, left: 360 },
      ],
    );
    assert.equal(percent, 50);
  });

  it("accounts for a panes offset when the files drawer is open", () => {
    const percent = foldSeamSplitPercent(
      "book",
      { left: 200, top: 48, width: 520, height: 700 },
      [
        { right: 360, left: 0 },
        { left: 360, right: 720 },
      ],
    );
    assert.equal(percent, ((360 - 200) / 520) * 100);
  });

  it("places a laptop split on the horizontal seam", () => {
    const percent = foldSeamSplitPercent(
      "laptop",
      { left: 0, top: 40, width: 669, height: 800 },
      [
        { y: 0, height: 395, bottom: 395 },
        { y: 395, height: 476, top: 395 },
      ],
    );
    assert.equal(percent, ((395 - 40) / 800) * 100);
  });
});

describe("mediaMatches", () => {
  it("returns false when matchMedia throws", () => {
    assert.equal(
      mediaMatches("(device-posture: folded)", () => {
        throw new Error("unsupported");
      }),
      false,
    );
  });
});
