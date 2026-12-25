/** Max characters per SpeechSynthesis utterance (Chrome silently fails on long ones). */
export const SPEECH_CHUNK_MAX = 180;

/**
 * `name.ext` where ext looks like a file extension (not a decimal or initials).
 * Basename has a letter; extension is 2–10 letters/digits starting with a letter.
 */
const FILE_NAME_WITH_EXT =
  /\b([A-Za-z0-9_+-]*[A-Za-z][A-Za-z0-9_+-]*)\.([A-Za-z][A-Za-z0-9]{1,9})\b/g;

/**
 * True when `src[index]` is `.` inside a filename-like `name.ext` (not a sentence end).
 * @param {string} src
 * @param {number} index
 */
export function isFileExtensionPeriod(src, index) {
  if (src[index] !== ".") return false;
  const before = src.slice(Math.max(0, index - 64), index);
  const after = src.slice(index + 1, index + 11);
  return (
    /[A-Za-z0-9_+-]*[A-Za-z][A-Za-z0-9_+-]*$/.test(before) &&
    /^[A-Za-z][A-Za-z0-9]{1,9}\b/.test(after)
  );
}

/**
 * Rewrite filename dots so TTS does not treat them as sentence ends.
 * Highlighting still uses the original chunk offsets/text.
 * Repeats for compound names like `foo.min.js`.
 * @param {string} text
 */
export function speakableSpeechText(text, { endSentence = false } = {}) {
  let out = String(text || "");
  let prev = "";
  while (out !== prev) {
    prev = out;
    out = out.replace(
      FILE_NAME_WITH_EXT,
      (_, base, ext) => `${base} dot ${ext}`,
    );
  }
  if (endSentence) {
    const trimmed = out.trimEnd();
    if (trimmed && !/[.!?…]["')\]]*$/.test(trimmed)) out = `${trimmed}.`;
  }
  return out;
}

/**
 * Original-text index for each speakable index, plus a sentinel at `spoken.length`.
 * @param {string} original
 * @param {{ endSentence?: boolean }} [options]
 * @returns {{ spoken: string, originalAt: number[] }}
 */
function speakableIndexMap(original, { endSentence = false } = {}) {
  const src = String(original || "");
  let text = src;
  /** @type {number[]} */
  let originalAt = Array.from({ length: src.length + 1 }, (_, i) => i);

  let prev = "";
  while (text !== prev) {
    prev = text;
    const next = [];
    const nextAt = [];
    let last = 0;
    const fileNameRe = new RegExp(FILE_NAME_WITH_EXT.source, "g");
    let match = fileNameRe.exec(text);
    while (match) {
      const [full, base, ext] = match;
      const start = match.index;
      for (let i = last; i < start; i += 1) {
        next.push(text[i]);
        nextAt.push(originalAt[i]);
      }
      for (let i = 0; i < base.length; i += 1) {
        next.push(base[i]);
        nextAt.push(originalAt[start + i]);
      }
      const periodAt = originalAt[start + base.length];
      for (const ch of " dot ") {
        next.push(ch);
        nextAt.push(periodAt);
      }
      const extStart = start + base.length + 1;
      for (let i = 0; i < ext.length; i += 1) {
        next.push(ext[i]);
        nextAt.push(originalAt[extStart + i]);
      }
      last = start + full.length;
      match = fileNameRe.exec(text);
    }
    for (let i = last; i < text.length; i += 1) {
      next.push(text[i]);
      nextAt.push(originalAt[i]);
    }
    nextAt.push(originalAt[text.length] ?? src.length);
    text = next.join("");
    originalAt = nextAt;
  }

  if (endSentence) {
    const trimmed = text.trimEnd();
    if (trimmed && !/[.!?…]["')\]]*$/.test(trimmed)) {
      originalAt = originalAt.slice(0, trimmed.length);
      originalAt.push(src.length);
      originalAt.push(src.length);
      text = `${trimmed}.`;
    }
  }

  return { spoken: text, originalAt };
}

/**
 * Map a SpeechSynthesis boundary index in rewritten utterance text back to the
 * original preview chunk so highlighting stays aligned.
 * @param {string} original
 * @param {number} spokenIndex
 * @param {{ endSentence?: boolean }} [options]
 * @returns {number}
 */
export function originalSpeechOffset(
  original,
  spokenIndex,
  { endSentence = false } = {},
) {
  const src = String(original || "");
  const idx = Math.max(0, spokenIndex | 0);
  const { spoken, originalAt } = speakableIndexMap(src, { endSentence });
  if (spoken === src) return Math.min(src.length, idx);
  if (idx >= originalAt.length) return src.length;
  return originalAt[idx];
}

/**
 * Word ranges in `text` (`\\S+`), used when the engine has no boundary events.
 * @param {string} text
 * @returns {Array<{ start: number, end: number }>}
 */
export function speechWordRanges(text) {
  const src = String(text || "");
  const ranges = [];
  const re = /\S+/g;
  let match = re.exec(src);
  while (match) {
    ranges.push({ start: match.index, end: match.index + match[0].length });
    match = re.exec(src);
  }
  return ranges;
}

/**
 * Start of the sentence or line that contains `offset`.
 * @param {string} text
 * @param {number} offset
 */
export function speechSentenceStart(text, offset) {
  const before = String(text || "").slice(0, Math.max(0, offset));
  let start = 0;
  for (const match of before.matchAll(/(?:[.!?…]["')\]]*\s|\n)\s*/g)) {
    start = match.index + match[0].length;
  }
  return start;
}

/**
 * Word covering `offset`, or the next word if `offset` sits in whitespace.
 * @param {string} text
 * @param {number} offset
 * @returns {{ start: number, end: number } | null}
 */
export function speechWordAt(text, offset) {
  const ranges = speechWordRanges(text);
  if (!ranges.length) return null;
  const at = Math.max(0, offset | 0);
  for (const range of ranges) {
    if (at < range.end) return range;
  }
  return ranges[ranges.length - 1];
}

const SPEECH_FRAME_SEC = 0.01;
/** Silence longer than this is treated as a pause, not part of a word. */
const SPEECH_PAUSE_SEC = 0.18;

/**
 * Short-time RMS frames for onset / voiced-span detection.
 * @param {ArrayLike<number>} pcm
 * @param {number} sampleRate
 * @returns {number[]}
 */
function speechFrameEnergies(pcm, sampleRate) {
  const hop = Math.max(1, Math.round(sampleRate * SPEECH_FRAME_SEC));
  const frames = [];
  for (let i = 0; i < pcm.length; i += hop) {
    let sum = 0;
    const n = Math.min(hop, pcm.length - i);
    for (let j = 0; j < n; j += 1) {
      const sample = pcm[i + j] || 0;
      sum += sample * sample;
    }
    frames.push(Math.sqrt(sum / n));
  }
  return frames;
}

/**
 * Voiced span of a PCM clip, ignoring leading/trailing silence.
 * @param {ArrayLike<number>} pcm
 * @param {number} sampleRate
 * @returns {{ start: number, end: number }}
 */
export function speechEnergyBounds(pcm, sampleRate) {
  if (!pcm?.length || !(sampleRate > 0)) return { start: 0, end: 0 };
  const frames = speechFrameEnergies(pcm, sampleRate);
  const maxE = Math.max(...frames, 1e-9);
  const thresh = maxE * 0.06;
  let start = 0;
  let end = frames.length - 1;
  while (start < frames.length && frames[start] < thresh) start += 1;
  while (end > start && frames[end] < thresh) end -= 1;
  if (start >= frames.length) {
    const duration = pcm.length / sampleRate;
    return { start: 0, end: duration };
  }
  return {
    start: start * SPEECH_FRAME_SEC,
    end: Math.min(pcm.length / sampleRate, (end + 1) * SPEECH_FRAME_SEC),
  };
}

/**
 * Speech onsets (energy rising after a short dip), in seconds.
 * @param {ArrayLike<number>} pcm
 * @param {number} sampleRate
 * @returns {number[]}
 */
export function speechOnsetTimes(pcm, sampleRate) {
  if (!pcm?.length || !(sampleRate > 0)) return [];
  const frames = speechFrameEnergies(pcm, sampleRate);
  const maxE = Math.max(...frames, 1e-9);
  const onsets = [];
  let speaking = false;
  let silentFrames = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const energy = frames[i] / maxE;
    if (energy < 0.045) silentFrames += 1;
    else silentFrames = 0;
    if (!speaking && energy > 0.09) {
      onsets.push(i * SPEECH_FRAME_SEC);
      speaking = true;
    } else if (speaking && silentFrames >= 3) {
      speaking = false;
    }
  }
  return onsets;
}

/**
 * Voiced islands in a clip. Short dips stay inside a word; longer gaps are pauses.
 * @param {ArrayLike<number>} pcm
 * @param {number} sampleRate
 * @returns {Array<{ start: number, end: number }>}
 */
export function speechVoicedSegments(pcm, sampleRate) {
  if (!pcm?.length || !(sampleRate > 0)) return [];
  const frames = speechFrameEnergies(pcm, sampleRate);
  const maxE = Math.max(...frames, 1e-9);
  const thresh = maxE * 0.06;
  const voiced = frames.map((energy) => energy >= thresh);
  const maxHole = Math.max(1, Math.round(SPEECH_PAUSE_SEC / SPEECH_FRAME_SEC));
  for (let i = 0; i < voiced.length; ) {
    if (voiced[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < voiced.length && !voiced[j]) j += 1;
    if (i > 0 && j < voiced.length && j - i < maxHole) {
      for (let k = i; k < j; k += 1) voiced[k] = true;
    }
    i = j;
  }
  const duration = pcm.length / sampleRate;
  const segments = [];
  for (let i = 0; i < voiced.length; ) {
    if (!voiced[i]) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < voiced.length && voiced[j]) j += 1;
    segments.push({
      start: i * SPEECH_FRAME_SEC,
      end: Math.min(duration, j * SPEECH_FRAME_SEC),
    });
    i = j;
  }
  return segments;
}

/** Spoken length of one digit, in letters: "2026" is "twenty twenty-six". */
const SPEECH_DIGIT_WEIGHT = 5;

/**
 * How long a token takes to say, in roughly letter-sized units. Character
 * count alone badly underrates dates, numbers, acronyms and symbols.
 * @param {string} token
 */
export function speechWordWeight(token) {
  // "phonon.js" is read as "phonon dot js".
  const raw = speakableSpeechText(token);
  const digits = raw.match(/\d/g)?.length ?? 0;
  const letters = raw.match(/\p{L}/gu)?.length ?? 0;
  const symbols = raw.match(/[=&+%$@#<>~]/g)?.length ?? 0;
  const spelled = /^\P{L}*\p{Lu}{2,4}\P{L}*$/u.test(raw);
  const weight =
    letters * (spelled ? 2.5 : 1) + digits * SPEECH_DIGIT_WEIGHT + symbols * 6;
  return Math.max(1, weight);
}

/**
 * How likely the voice is to pause between a word and the next one.
 * @param {string} text
 * @param {{ start: number, end: number }} word
 * @param {{ start: number, end: number }} next
 */
export function speechPauseLikelihood(text, word, next) {
  const token = text.slice(word.start, word.end).replace(/["')\]]+$/g, "");
  if (/[.!?…:;]$/.test(token)) return 1;
  if (text.slice(word.end, next.start).includes("\n")) return 1;
  if (/,$/.test(token) || text[word.end - 1] === ")") return 0.8;
  // The voice pauses after the first word of an aside: "(or … install".
  if (token.startsWith("(")) return 0.5;
  return 0;
}

/**
 * Decide which word boundary each detected pause belongs to. Between two
 * matched pauses the voiced time should fit the words' spoken length, and
 * pauses prefer punctuation or line breaks. Unmatched pauses fall inside a
 * word group (a date can be read with a pause in the middle).
 * @param {number[]} weights
 * @param {number[]} likelihood pause likelihood after each word
 * @param {Array<{ start: number, end: number }>} segments
 * @returns {Array<{ word: number, segment: number }>} group starts
 */
function matchSpeechPauses(weights, likelihood, segments) {
  const cumulative = [0];
  for (const weight of weights) cumulative.push(cumulative.at(-1) + weight);
  const voiced = [0];
  for (const segment of segments) {
    voiced.push(voiced.at(-1) + segment.end - segment.start);
  }
  const rate = voiced.at(-1) / cumulative.at(-1);
  const fit = (fromWord, toWord, fromSegment, toSegment) => {
    const expected = rate * (cumulative[toWord] - cumulative[fromWord]);
    const actual = voiced[toSegment] - voiced[fromSegment];
    return (actual - expected) ** 2 / (0.08 + 0.1 * expected);
  };
  // Cost of pauses left unmatched between two segments.
  const pauses = [0, 0];
  for (let s = 1; s < segments.length; s += 1) {
    pauses.push(pauses[s] + (segments[s].start - segments[s - 1].end) * 3);
  }
  const skipped = (from, to) => pauses[to] - pauses[from + 1];
  const nodes = [{ word: 0, segment: 0, cost: 0, prev: null }];
  for (let segment = 1; segment < segments.length; segment += 1) {
    const found = [];
    for (let word = 1; word < weights.length; word += 1) {
      let best = null;
      for (const prev of nodes) {
        if (prev.word >= word || prev.segment >= segment) continue;
        const cost =
          prev.cost +
          fit(prev.word, word, prev.segment, segment) +
          skipped(prev.segment, segment) +
          (1 - likelihood[word - 1]);
        if (!best || cost < best.cost) best = { word, segment, cost, prev };
      }
      if (best) found.push(best);
    }
    nodes.push(...found);
  }
  let end = null;
  let endCost = Infinity;
  for (const node of nodes) {
    const cost =
      node.cost +
      fit(node.word, weights.length, node.segment, segments.length) +
      skipped(node.segment, segments.length);
    if (cost < endCost) {
      endCost = cost;
      end = node;
    }
  }
  const path = [];
  for (let node = end; node; node = node.prev) path.unshift(node);
  return path;
}

/**
 * Spread a word group over the voiced time of its segments, skipping pauses.
 * @param {Array<{ start: number, end: number }>} words
 * @param {number[]} weights
 * @param {Array<{ start: number, end: number }>} segments
 */
function alignWordGroup(words, weights, segments) {
  const span = segments.reduce((sum, s) => sum + s.end - s.start, 0);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const timeAt = (offset, isStart) => {
    let left = offset;
    for (const segment of segments) {
      const length = segment.end - segment.start;
      if (left < length - 1e-6 || (!isStart && left < length + 1e-6)) {
        return segment.start + left;
      }
      left -= length;
    }
    return segments.at(-1).end;
  };
  let acc = 0;
  return words.map((word, index) => {
    const startTime = timeAt((acc / total) * span, true);
    acc += weights[index];
    return { ...word, startTime, endTime: timeAt((acc / total) * span, false) };
  });
}

/**
 * Place words across voiced audio. Detected pauses are matched to word
 * boundaries, then each group is spread by estimated spoken length. Snap to
 * onsets when the detector finds one onset per word.
 * @param {Array<{ start: number, end: number }>} words
 * @param {ArrayLike<number>} pcm
 * @param {number} sampleRate
 * @param {string} [text]
 * @returns {Array<{ start: number, end: number, startTime: number, endTime: number }>}
 */
export function alignSpeechWordTimes(words, pcm, sampleRate, text = "") {
  if (!words?.length) return [];
  const duration = pcm?.length && sampleRate > 0 ? pcm.length / sampleRate : 0;
  const bounds = speechEnergyBounds(pcm, sampleRate);
  const spanEnd = bounds.end > bounds.start ? bounds.end : duration;
  const onsets = speechOnsetTimes(pcm, sampleRate);
  if (onsets.length === words.length) {
    return words.map((word, index) => ({
      ...word,
      startTime: onsets[index],
      endTime: onsets[index + 1] ?? spanEnd,
    }));
  }
  let segments = speechVoicedSegments(pcm, sampleRate);
  if (!segments.length) {
    segments = [{ start: 0, end: Math.max(0.04, duration || spanEnd) }];
  }
  const weights = words.map((word) =>
    text
      ? speechWordWeight(text.slice(word.start, word.end))
      : Math.max(1, word.end - word.start),
  );
  const likelihood = words.map((word, index) =>
    text && index < words.length - 1
      ? speechPauseLikelihood(text, word, words[index + 1])
      : 0,
  );
  const path = matchSpeechPauses(weights, likelihood, segments);
  return path.flatMap((node, index) => {
    const next = path[index + 1];
    return alignWordGroup(
      words.slice(node.word, next?.word),
      weights.slice(node.word, next?.word),
      segments.slice(node.segment, next?.segment),
    );
  });
}

/**
 * Word active at `elapsed` seconds into the clip.
 * Holds the last started word through pauses and trailing silence.
 * @param {Array<{ start: number, end: number, startTime: number, endTime: number }>} timings
 * @param {number} elapsed
 */
export function speechWordAtTime(timings, elapsed) {
  if (!timings?.length) return null;
  const t = Math.max(0, elapsed);
  let current = timings[0];
  for (const timing of timings) {
    if (t + 1e-4 >= timing.startTime) current = timing;
    else break;
  }
  return current;
}

/**
 * Keep the word that was active when a pause began. Alignment can place the
 * next word's start inside an unmarked silence, such as a parenthetical.
 * @param {{ start: number, end: number } | null} word
 * @param {Array<{ start: number, end: number }>} segments
 * @param {number} elapsed
 * @param {Array<{ start: number, end: number, startTime: number, endTime: number }>} [timings]
 */
export function holdSpeechWordDuringPause(
  word,
  segments,
  elapsed,
  timings = [],
) {
  if (!word || !segments?.length) return word;
  const t = Math.max(0, elapsed);
  for (let i = 0; i < segments.length - 1; i += 1) {
    const gapStart = segments[i].end;
    const gapEnd = segments[i + 1].start;
    if (t + 1e-4 >= gapStart && t < gapEnd) {
      return speechWordAtTime(timings, Math.max(0, gapStart - 0.001)) || word;
    }
  }
  const last = segments[segments.length - 1];
  if (t + 1e-4 >= last.end) {
    return speechWordAtTime(timings, Math.max(0, last.end - 0.001)) || word;
  }
  return word;
}

/**
 * Chunk speech text, keeping heading ranges as their own utterances so TTS
 * pauses after a title the way it pauses after a sentence.
 * @param {string} text
 * @param {Array<{ start: number, end: number }>} [headingRanges]
 * @param {number} [maxChars]
 * @returns {Array<{ text: string, start: number, endSentence?: boolean }>}
 */
export function chunkSpeechTextWithHeadings(
  text,
  headingRanges = [],
  maxChars = SPEECH_CHUNK_MAX,
) {
  const src = String(text || "");
  if (!headingRanges.length) return chunkSpeechText(src, maxChars);

  const ranges = [...headingRanges]
    .map((range) => ({
      start: Math.max(0, range.start),
      end: Math.min(src.length, range.end),
    }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);

  const chunks = [];
  let cursor = 0;

  const pushBody = (from, to) => {
    if (to <= from) return;
    for (const chunk of chunkSpeechText(src.slice(from, to), maxChars)) {
      chunks.push({ text: chunk.text, start: chunk.start + from });
    }
  };

  for (const range of ranges) {
    if (range.start < cursor) continue;
    pushBody(cursor, range.start);
    const headingChunks = chunkSpeechText(
      src.slice(range.start, range.end),
      maxChars,
    );
    headingChunks.forEach((chunk, index) => {
      chunks.push({
        text: chunk.text,
        start: chunk.start + range.start,
        endSentence: index === headingChunks.length - 1,
      });
    });
    cursor = range.end;
  }
  pushBody(cursor, src.length);
  return chunks;
}

/**
 * Split text into ≤SPEECH_CHUNK_MAX chunks, preferring sentence ends then whitespace.
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {Array<{ text: string, start: number }>}
 */
export function chunkSpeechText(text, maxChars = SPEECH_CHUNK_MAX) {
  const chunks = [];
  let i = 0;
  const src = String(text || "");

  while (i < src.length) {
    while (i < src.length && /\s/.test(src[i])) i += 1;
    if (i >= src.length) break;

    let end = Math.min(i + maxChars, src.length);
    if (end < src.length) {
      const window = src.slice(i, end);
      let breakAt = -1;
      for (
        let k = window.length - 1;
        k > Math.floor(window.length * 0.4);
        k -= 1
      ) {
        const ch = window[k];
        if (
          ch === "!" ||
          ch === "?" ||
          ch === "…" ||
          (ch === "." && !isFileExtensionPeriod(src, i + k))
        ) {
          breakAt = k + 1;
          break;
        }
        if (/\s/.test(ch)) breakAt = k;
      }
      if (breakAt > 0) end = i + breakAt;
    }

    while (end > i && /\s/.test(src[end - 1])) end -= 1;
    if (end > i) chunks.push({ text: src.slice(i, end), start: i });
    i = Math.max(end, i + 1);
  }

  return chunks;
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} charLength
 * @returns {number}
 */
export function wordEndOffset(text, start, charLength) {
  if (charLength > 0) return Math.min(text.length, start + charLength);
  let end = start;
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  return end;
}

/**
 * @param {{ name?: string, lang?: string, voiceURI?: string, localService?: boolean }} voice
 * @returns {string}
 */
export function voiceKey(voice) {
  return voice.voiceURI || `${voice.name || ""}::${voice.lang || ""}`;
}

/**
 * @param {{ name?: string }} voice
 * @returns {string}
 */
export function voiceName(voice) {
  return voice.name || "";
}

/**
 * @param {{ lang?: string }} voice
 * @returns {boolean}
 */
export function isEnglishVoice(voice) {
  return (voice.lang || "").toLowerCase().startsWith("en");
}

/**
 * Heuristic quality score for browser/OS voices (higher is better).
 * @param {{ name?: string, localService?: boolean }} voice
 * @returns {number}
 */
export function voiceQualityScore(voice) {
  const name = voiceName(voice).toLowerCase();
  let score = 0;

  if (/\bphonon\b/.test(name)) score += 110;
  if (/\bsiri\b/.test(name)) score += 100;
  if (/\bgoogle\b/.test(name)) score += 90;
  if (/\b(neural|natural|online|wavenet|studio|superstar)\b/.test(name))
    score += 85;
  if (/\b(enhanced|premium|mature)\b/.test(name)) score += 75;

  if (
    /\b(samantha|ava|zoe|allison|nicky|susan|tom|daniel|moira|tessa|karen|lee|fiona|veena|rishi|martha|gordon|aria|guy|jenny|ryan)\b/.test(
      name,
    )
  ) {
    score += 55;
  }

  if (
    /\b(fred|junior|kathy|princess|ralph|albert|zarvox|trinoids|boing|bells|cellos|pipe organ|bad news|good news|whisper|bubbles|deranged|hysterical|bahh|buzko)\b/.test(
      name,
    )
  ) {
    score -= 120;
  }
  if (/\b(compact|eloquence|novelty)\b/.test(name)) score -= 60;

  if (voice.localService) score += 30;
  else if (score >= 0) score -= 25;

  return score;
}

/**
 * @param {{ name?: string, lang?: string, localService?: boolean }} voice
 * @returns {boolean}
 */
export function isHighQualityVoice(voice) {
  return isEnglishVoice(voice) && voiceQualityScore(voice) >= 50;
}

/**
 * Deduplicate high-quality English voices (prefer local) and sort local-first by score.
 * @param {Iterable<{ name?: string, lang?: string, voiceURI?: string, localService?: boolean }>} voices
 * @returns {Array<object>}
 */
export function listVoices(voices) {
  const seen = new Map();

  for (const voice of voices) {
    if (!isHighQualityVoice(voice)) continue;

    const dedupeKey = `${voiceName(voice).toLowerCase()}::${(voice.lang || "").toLowerCase()}`;
    const existing = seen.get(dedupeKey);
    if (!existing) {
      seen.set(dedupeKey, voice);
      continue;
    }
    if (!existing.localService && voice.localService) {
      seen.set(dedupeKey, voice);
    }
  }

  return [...seen.values()].sort((a, b) => {
    // Default selection uses listVoices()[0]; keep on-device voices ahead of cloud.
    if (Boolean(a.localService) !== Boolean(b.localService)) {
      return a.localService ? -1 : 1;
    }
    const scoreCmp = voiceQualityScore(b) - voiceQualityScore(a);
    if (scoreCmp) return scoreCmp;
    const langCmp = (a.lang || "").localeCompare(b.lang || "", undefined, {
      sensitivity: "base",
    });
    if (langCmp) return langCmp;
    return (a.name || "").localeCompare(b.name || "", undefined, {
      sensitivity: "base",
    });
  });
}

export const SPEECH_RATE_MIN = 0.5;
export const SPEECH_RATE_MAX = 5;

/**
 * Playback speed from typed or stored text such as "1.5" or "2x", kept within
 * range. Returns null when there is no usable number.
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseSpeechRate(value) {
  const rate = Number(
    String(value ?? "")
      .trim()
      .replace(/\s*[x×]$/i, ""),
  );
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const clamped = Math.min(SPEECH_RATE_MAX, Math.max(SPEECH_RATE_MIN, rate));
  return Math.round(clamped * 100) / 100;
}

/** @param {number} rate */
export function formatSpeechRate(rate) {
  return rate === 1 ? "1.0" : String(rate);
}
