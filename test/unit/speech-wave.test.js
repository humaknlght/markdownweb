import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { speechWavePath } from "../../src/app/speech/wave.js";

const ribbon = { lobes: 5, phase: 0 };

describe("speechWavePath", () => {
  it("is one closed line that stays clear of the icon and in the viewBox", () => {
    for (let time = 0; time < 10; time += 0.37) {
      const d = speechWavePath(ribbon, 0, time);
      assert.match(d, /^M[^MZ]+Z$/);
      for (const [, x, y] of d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)) {
        const radius = Math.hypot(x - 20, y - 20);
        assert.ok(radius > 5.9 && radius < 18.1, `radius ${radius}`);
      }
    }
  });

  it("changes shape over time", () => {
    assert.notEqual(
      speechWavePath(ribbon, 0, 0),
      speechWavePath(ribbon, 0, 0.1),
    );
  });

  it("settles to the plain ring when the level is zero", () => {
    const d = speechWavePath(ribbon, 0, 1.2, 0);
    for (const [, x, y] of d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)) {
      assert.ok(Math.abs(Math.hypot(x - 20, y - 20) - 12) < 0.02);
    }
  });

  it("carries the swell clockwise", () => {
    const angleOfPeak = (time) => {
      const d = speechWavePath(ribbon, 0, time);
      let best = -1;
      let angle = 0;
      let i = 0;
      for (const [, x, y] of d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)) {
        const spread = Math.abs(Math.hypot(x - 20, y - 20) - 12);
        if (spread > best) {
          best = spread;
          angle = (i / 72) * Math.PI * 2;
        }
        i += 1;
      }
      return angle;
    };
    const start = angleOfPeak(0);
    const later = angleOfPeak(0.4);
    // Angles grow clockwise on screen. A jump backward means the peak wrapped.
    const delta = (later - start + Math.PI * 2) % (Math.PI * 2);
    assert.ok(delta > 0.2 && delta < Math.PI, `clockwise delta ${delta}`);
  });

  it("does not rotate: the points where lobes cross the ring stay put", () => {
    // With no phase, lobe crossings fall every 1/10 turn: point 0 and then
    // every 36th of 72 is sampled exactly.
    for (const time of [0, 0.4, 1.3, 2.9]) {
      const d = speechWavePath(ribbon, 0, time);
      const points = [...d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)];
      for (const i of [0, 36]) {
        const [, x, y] = points[i];
        assert.ok(Math.abs(Math.hypot(x - 20, y - 20) - 12) < 0.02);
      }
    }
  });
});
