import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseSpeechRate } from "../../src/lib/speech-text.js";
import { createTimeStretcher } from "../../src/lib/time-stretch.js";

const SAMPLE_RATE = 24000;

const tone = (seconds, hz = 200) =>
  Float32Array.from(
    { length: Math.round(seconds * SAMPLE_RATE) },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE),
  );

/** Feed `pcm` in uneven pieces, the way a streaming voice delivers it. */
function stretch(pcm, rate) {
  const stretcher = createTimeStretcher(rate, SAMPLE_RATE);
  const out = [];
  for (let at = 0; at < pcm.length; at += 1777) {
    out.push(...stretcher.push(pcm.slice(at, at + 1777)));
  }
  out.push(...stretcher.flush());
  return out;
}

const risingCrossings = (samples) =>
  samples.filter((value, i) => i > 0 && samples[i - 1] < 0 && value >= 0)
    .length;

describe("time stretch", () => {
  for (const rate of [0.5, 1, 1.1, 1.5, 2, 3, 5]) {
    it(`changes length but not pitch at ${rate}x`, () => {
      const out = stretch(tone(3), rate);
      // Output comes in 15ms steps, so it may run over by less than one.
      const extra = out.length - Math.round((3 * SAMPLE_RATE) / rate);
      assert.ok(extra >= 0 && extra < 0.015 * SAMPLE_RATE, `extra ${extra}`);
      const hz = risingCrossings(out) / (out.length / SAMPLE_RATE);
      assert.ok(Math.abs(hz - 200) < 6, `pitch ${hz}`);
    });
  }

  it("keeps sounds at proportional times", () => {
    const pcm = tone(3);
    pcm.fill(0, SAMPLE_RATE, 2 * SAMPLE_RATE);
    const out = stretch(pcm, 2);
    const level = (from, to) =>
      Math.max(...out.slice(from * SAMPLE_RATE, to * SAMPLE_RATE));
    assert.ok(level(0.1, 0.45) > 0.4);
    assert.equal(level(0.55, 0.95), 0);
    assert.ok(level(1.05, 1.4) > 0.4);
  });
});

describe("parseSpeechRate", () => {
  it("reads typed speeds and keeps them in range", () => {
    assert.equal(parseSpeechRate("1.0"), 1);
    assert.equal(parseSpeechRate(" 1.5x "), 1.5);
    assert.equal(parseSpeechRate("9"), 5);
    assert.equal(parseSpeechRate("0.1"), 0.5);
    for (const bad of ["", "fast", "-2", "0", null]) {
      assert.equal(parseSpeechRate(bad), null);
    }
  });
});
