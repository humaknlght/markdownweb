/**
 * Streaming pitch-preserving speed change (WSOLA). Overlapping slices of the
 * input are crossfaded, each nudged to line up with the previous one so the
 * pitch periods stay intact. Output time × rate ≈ input time.
 */

const HOP_SEC = 0.015;
const SEARCH_SEC = 0.01;

/**
 * @param {number} rate playback speed; 2 is twice as fast
 * @param {number} sampleRate
 * @returns {{ push: (pcm: Float32Array) => Float32Array, flush: () => Float32Array }}
 */
export function createTimeStretcher(rate, sampleRate) {
  if (rate === 1) {
    return { push: (pcm) => pcm, flush: () => new Float32Array(0) };
  }
  const hop = Math.max(1, Math.round(sampleRate * HOP_SEC));
  const search = Math.round(sampleRate * SEARCH_SEC);
  let input = new Float32Array(sampleRate);
  let length = 0;
  let frame = 0;
  /** Input position of the last slice used. */
  let position = 0;
  let produced = 0;

  const append = (pcm) => {
    if (length + pcm.length > input.length) {
      const grown = new Float32Array((length + pcm.length) * 2);
      grown.set(input.subarray(0, length));
      input = grown;
    }
    input.set(pcm, length);
    length += pcm.length;
  };

  /** Offset near `target` that best continues the audio starting at `from`. */
  const bestMatch = (from, target) => {
    let best = target;
    let bestScore = -Infinity;
    const last = target + search;
    for (let at = Math.max(0, target - search); at <= last; at += 1) {
      let dot = 0;
      let energy = 1e-9;
      for (let i = 0; i < hop; i += 1) {
        dot += input[at + i] * input[from + i];
        energy += input[at + i] * input[at + i];
      }
      const score = dot / Math.sqrt(energy);
      if (score > bestScore) {
        bestScore = score;
        best = at;
      }
    }
    return best;
  };

  /** Emit every hop whose input has arrived, up to `limit` output samples. */
  const drain = (limit) => {
    const hops = [];
    while (produced < limit) {
      const target = Math.round(frame * hop * rate);
      const from = frame ? position + hop : 0;
      if (Math.max(target + search, from) + hop > length) break;
      const out = new Float32Array(hop);
      if (frame) {
        const at = bestMatch(from, target);
        for (let i = 0; i < hop; i += 1) {
          const fade = i / hop;
          out[i] = input[from + i] * (1 - fade) + input[at + i] * fade;
        }
        position = at;
      } else {
        out.set(input.subarray(0, hop));
      }
      hops.push(out);
      produced += hop;
      frame += 1;
    }
    const joined = new Float32Array(hops.length * hop);
    hops.forEach((part, index) => {
      joined.set(part, index * hop);
    });
    return joined;
  };

  return {
    push(pcm) {
      append(pcm);
      return drain(Number.POSITIVE_INFINITY);
    },
    flush() {
      const wanted = Math.round(length / rate);
      const emitted = produced;
      if (wanted <= emitted) return new Float32Array(0);
      // Silence past the end lets the last slices be read.
      append(
        new Float32Array(
          Math.ceil(wanted * rate - length) +
            4 * hop +
            2 * search +
            Math.ceil(2 * hop * rate),
        ),
      );
      return drain(wanted).subarray(0, wanted - emitted);
    },
  };
}
