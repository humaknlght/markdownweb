/**
 * Optional on-device TTS via Phonon 31M (gradium/phonon-31m-en on Hugging Face).
 * Runtime is same-origin under ./vendor/phonon-tts (COEP blocks CDN module workers)
 * and every JS/WASM file is hash-checked before load. Model weights download
 * once from Hugging Face and stay in Cache API.
 */

import {
  alignSpeechWordTimes,
  holdSpeechWordDuringPause,
  speakableSpeechText,
  speechVoicedSegments,
  speechWordAt,
  speechWordAtTime,
  speechWordRanges,
} from "../../lib/speech-text.js";
import { createTimeStretcher } from "../../lib/time-stretch.js";
import { trustedScriptURL } from "../../lib/trusted-html.js";
import { loadVerifiedBytes } from "../../lib/verified-download.js";
import { hooks } from "../hooks.js";
import { phononDownloadModal, state } from "../state.js";
import { phononWorkerBootstrapSource } from "./phonon-bootstrap.js";
import { phononHost } from "./phonon-host.js";
import { PHONON_MODEL_FILES } from "./phonon-model.js";
import { verifyPhononRuntime } from "./phonon-runtime.js";
import {
  isPhononVoice,
  PHONON_VOICE,
  PHONON_VOICE_URI,
  phononRuntimeSupported,
} from "./phonon-voice.js";
import { setSpeechWaveVoice } from "./wave.js";

export {
  isPhononVoice,
  PHONON_VOICE,
  PHONON_VOICE_URI,
  phononRuntimeSupported,
};

/** Same-origin package root (build copies here; src/dev is served from node_modules). */
export const PHONON_VENDOR_BASE = "./vendor/phonon-tts/";

/** Absolute URL for a file under the Phonon vendor tree. */
export function phononVendorUrl(file) {
  return new URL(file, new URL(PHONON_VENDOR_BASE, document.baseURI)).href;
}

/**
 * @type {string | null}
 */
let phononWorkerBootstrapObjectUrl = null;

/** TrustedScriptURL (or string) for the Phonon module worker entry. */
export function phononWorkerBootstrapUrl() {
  if (!phononWorkerBootstrapObjectUrl) {
    phononWorkerBootstrapObjectUrl = URL.createObjectURL(
      new Blob([phononWorkerBootstrapSource(phononVendorUrl("worker.js"))], {
        type: "text/javascript",
      }),
    );
  }
  return trustedScriptURL(phononWorkerBootstrapObjectUrl);
}

/** phonon-tts Cache API name — keep in sync with the package's CACHE_NAME. */
const PHONON_CACHE_NAME = "phonon-tts-v1";

/** @type {import("phonon-tts").PhononTTS | null} */
let phononInstance = null;
/** @type {Promise<import("phonon-tts").PhononTTS> | null} */
let phononLoadPromise = null;
/** @type {AbortController | null} */
let phononAbort = null;
/** @type {AudioContext | null} */
let phononAudioCtx = null;
/** @type {import("phonon-tts").SpeechStream | null} */
let phononStream = null;
let phononHighlightFrame = 0;

/** True when Phonon model bytes are already in the Cache API. */
export async function phononModelCached() {
  if (typeof caches === "undefined") return false;
  try {
    const cache = await caches.open(PHONON_CACHE_NAME);
    const keys = await cache.keys();
    return keys.some((req) =>
      /model\.q8\.gguf|model\.safetensors/i.test(req.url),
    );
  } catch {
    return false;
  }
}

/**
 * Confirm before the first ~65 MB Hugging Face download.
 * @returns {boolean | Promise<boolean>}
 */
export function confirmPhononDownloadIfNeeded() {
  if (state.phononDownloadAllowedThisSession) return true;
  return phononModelCached().then((cached) => {
    if (cached) {
      state.phononDownloadAllowedThisSession = true;
      return true;
    }
    if (
      !phononDownloadModal ||
      typeof phononDownloadModal.showModal !== "function"
    ) {
      const ok = window.confirm(
        "Phonon downloads about 65 MB of on-device voice data from Hugging Face once, then works offline. Continue?",
      );
      if (ok) state.phononDownloadAllowedThisSession = true;
      return ok;
    }
    if (phononDownloadModal.open) return false;
    return new Promise((resolve) => {
      const onClose = () => {
        phononDownloadModal.removeEventListener("close", onClose);
        const ok = phononDownloadModal.returnValue === "continue";
        if (ok) state.phononDownloadAllowedThisSession = true;
        resolve(ok);
      };
      phononDownloadModal.addEventListener("close", onClose);
      phononDownloadModal.returnValue = "";
      phononDownloadModal.showModal();
    });
  });
}

function formatDownloadProgress({ loaded, total, cached }) {
  if (cached) return "Phonon voice ready (cached)";
  if (total && total > 0) {
    const pct = Math.min(100, Math.round((loaded / total) * 100));
    return `Downloading Phonon voice… ${pct}%`;
  }
  const mb = (loaded / (1024 * 1024)).toFixed(1);
  return `Downloading Phonon voice… ${mb} MB`;
}

/**
 * Verify every model file, then expose those exact bytes to the library as
 * blob: URLs. The library must not fetch or cache anything itself.
 * @param {Parameters<typeof loadVerifiedBytes>[1]["onProgress"]} onWeightsProgress
 */
async function verifiedPhononModel(onWeightsProgress) {
  const cache =
    typeof caches === "undefined"
      ? null
      : await caches.open(PHONON_CACHE_NAME).catch(() => null);
  /** @type {string[]} */
  const objectUrls = [];
  const revoke = () => {
    for (const url of objectUrls) URL.revokeObjectURL(url);
  };
  const blobUrl = async (file, onProgress) => {
    const bytes = await loadVerifiedBytes(file, { cache, onProgress });
    const url = URL.createObjectURL(new Blob([bytes]));
    objectUrls.push(url);
    return url;
  };
  try {
    const { config, tokenizer, voice, weights } = PHONON_MODEL_FILES;
    const spec = {
      config: await blobUrl(config),
      tokenizer: await blobUrl(tokenizer),
      voices: { default: await blobUrl(voice) },
      defaultVoice: "default",
      weights: { q8: await blobUrl(weights, onWeightsProgress) },
    };
    return { spec, revoke };
  } catch (err) {
    revoke();
    throw err;
  }
}

/**
 * @returns {Promise<import("phonon-tts").PhononTTS>}
 */
export async function ensurePhononLoaded() {
  if (phononInstance) return phononInstance;
  if (phononLoadPromise) return phononLoadPromise;

  phononLoadPromise = (async () => {
    phononHost.showToast("Loading Phonon…");
    const runtime = await verifyPhononRuntime(phononVendorUrl);
    let tts;
    try {
      const { PhononTTS } = await import("phonon-tts");
      let lastToast = 0;
      const model = await verifiedPhononModel((progress) => {
        const now = Date.now();
        if (now - lastToast < 400 && !progress.cached) return;
        lastToast = now;
        phononHost.showToast(formatDownloadProgress(progress));
      });
      try {
        tts = await PhononTTS.load({
          lang: "en",
          quant: "q8",
          device: "auto",
          model: model.spec,
          cache: false,
          workerUrl: /** @type {string} */ (phononWorkerBootstrapUrl()),
          ...runtime.wasmUrls,
        });
      } finally {
        model.revoke();
      }
    } finally {
      runtime.revoke();
    }
    phononInstance = tts;
    phononHost.showToast("Phonon voice ready");
    return tts;
  })().catch((err) => {
    phononLoadPromise = null;
    throw err;
  });

  return phononLoadPromise;
}

function ensurePhononAudioContext(sampleRate) {
  if (
    phononAudioCtx &&
    phononAudioCtx.state !== "closed" &&
    phononAudioCtx.sampleRate === sampleRate
  ) {
    return phononAudioCtx;
  }
  if (phononAudioCtx && phononAudioCtx.state !== "closed") {
    void phononAudioCtx.close().catch(() => {});
  }
  phononAudioCtx = new AudioContext({ sampleRate });
  return phononAudioCtx;
}

function stopPhononHighlightLoop() {
  if (!phononHighlightFrame) return;
  cancelAnimationFrame(phononHighlightFrame);
  phononHighlightFrame = 0;
}

export function stopPhononPlayback() {
  stopPhononHighlightLoop();
  try {
    phononStream?.cancel?.();
  } catch {
    /* ignore */
  }
  phononStream = null;
  if (phononAbort) {
    phononAbort.abort();
    phononAbort = null;
  }
  if (phononAudioCtx && phononAudioCtx.state !== "closed") {
    void phononAudioCtx.close().catch(() => {});
  }
  phononAudioCtx = null;
  setSpeechWaveVoice(false);
}

// Not gated on `state`: it lags a suspend() / resume() that is still in flight.
export function pausePhononPlayback() {
  if (phononAudioCtx && phononAudioCtx.state !== "closed") {
    void phononAudioCtx.suspend().catch(() => {});
  }
}

export function resumePhononPlayback() {
  if (phononAudioCtx && phononAudioCtx.state !== "closed") {
    void phononAudioCtx.resume().catch(() => {});
  }
}

/**
 * Speak one queue chunk with Phonon, then continue the speech queue.
 * @param {{ text: string, start: number }} chunk
 * @param {number} generation
 */
export async function speakPhononChunk(chunk, generation) {
  if (!state.speechActive || state.speechGeneration !== generation) return;

  let tts;
  try {
    tts = await ensurePhononLoaded();
  } catch (err) {
    if (state.speechGeneration !== generation) return;
    phononHost.stopSpeaking();
    phononHost.showToast(err?.message || "Could not load Phonon");
    return;
  }

  if (!state.speechActive || state.speechGeneration !== generation) return;

  stopPhononPlayback();
  phononAbort = new AbortController();
  const { signal } = phononAbort;
  const ctx = ensurePhononAudioContext(tts.sampleRate);
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      /* autoplay policies */
    }
  }
  // A skip or stop may have replaced this chunk while resuming.
  if (signal.aborted) return;
  // Pause can be pressed while loading, before this context existed.
  if (state.speechPaused) await ctx.suspend().catch(() => {});
  if (signal.aborted) return;

  const words = speechWordRanges(chunk.text);
  /** @type {Float32Array[]} */
  const pcmParts = [];
  let pcmCache = /** @type {Float32Array | null} */ (null);
  /** @type {ReturnType<typeof speechVoicedSegments> | null} */
  let segmentCache = null;
  /** @type {ReturnType<typeof alignSpeechWordTimes>} */
  let wordTimings = [];
  /** @type {{ start: number, end: number } | null} */
  let lastHighlightWord = null;

  const currentPcm = () => {
    if (pcmCache) return pcmCache;
    let length = 0;
    for (const part of pcmParts) length += part.length;
    const pcm = new Float32Array(length);
    let offset = 0;
    for (const part of pcmParts) {
      pcm.set(part, offset);
      offset += part.length;
    }
    pcmCache = pcm;
    segmentCache = null;
    return pcm;
  };

  const currentSegments = () => {
    if (segmentCache) return segmentCache;
    if (!pcmParts.length) return [];
    segmentCache = speechVoicedSegments(currentPcm(), tts.sampleRate);
    return segmentCache;
  };

  const refreshWordTimings = () => {
    if (!generationDone || !pcmParts.length || wordTimings.length) return;
    wordTimings = alignSpeechWordTimes(
      words,
      currentPcm(),
      tts.sampleRate,
      chunk.text,
    );
  };

  // Fixed for this line; changing the speed restarts it.
  const rate = state.speechRate;
  const stretcher = createTimeStretcher(rate, tts.sampleRate);
  /** @type {Array<{ at: number, duration: number }>} */
  const scheduled = [];
  let nextTime = ctx.currentTime;
  let generatedDuration = 0;
  let generationDone = false;
  let startedPlayback = false;

  const highlightPhononWord = () => {
    phononHighlightFrame = 0;
    if (!state.speechActive || state.speechGeneration !== generation) return;
    if (!startedPlayback || !words.length) return;
    if (state.speechPaused) {
      phononHighlightFrame = requestAnimationFrame(highlightPhononWord);
      return;
    }
    // Position in the generated audio. Counting only what has played keeps the
    // highlight still if generation falls behind playback.
    const now = ctx.currentTime;
    let played = 0;
    for (const { at, duration } of scheduled) {
      played += Math.min(duration, Math.max(0, now - at));
    }
    const elapsed = played * rate;
    refreshWordTimings();
    let word = wordTimings.length
      ? speechWordAtTime(wordTimings, elapsed)
      : null;
    if (!word) {
      // Full-clip alignment needs the finished waveform. Until then, follow a
      // speaking-rate estimate so the highlight does not stick on word one
      // while later syllables are still being generated.
      const estimate = Math.max(
        generatedDuration,
        Math.max(0.4, chunk.text.length * 0.06),
      );
      const progress = estimate > 0 ? Math.min(1, elapsed / estimate) : 0;
      const charPos = Math.min(
        Math.max(0, chunk.text.length - 1),
        Math.floor(progress * chunk.text.length),
      );
      word = speechWordAt(chunk.text, charPos) || words[0];
    }
    const segments = currentSegments();
    // Silence in the generated clip is a real pause: line ends, sentences.
    const speaking =
      elapsed < generatedDuration &&
      (!segments.length ||
        segments.some(
          (segment) => elapsed + 1e-4 >= segment.start && elapsed < segment.end,
        ));
    setSpeechWaveVoice(speaking);
    word = holdSpeechWordDuringPause(word, segments, elapsed, wordTimings);
    // Streaming estimates have no timings yet, so keep the previous word
    // while the generated waveform is in a pause. Also never step back: audio
    // generates faster than it plays, which lengthens the estimate.
    if (
      !wordTimings.length &&
      lastHighlightWord &&
      (word.start < lastHighlightWord.start ||
        segments.some(
          (segment, index) =>
            index < segments.length - 1 &&
            elapsed >= segment.end &&
            elapsed < segments[index + 1].start,
        ))
    ) {
      word = lastHighlightWord;
    }
    if (word) {
      lastHighlightWord = word;
      phononHost.highlightSpeechOffsets(
        chunk.start + word.start,
        chunk.start + word.end,
      );
    }
    if (
      state.speechActive &&
      state.speechGeneration === generation &&
      (!generationDone || elapsed < generatedDuration + 0.05)
    ) {
      phononHighlightFrame = requestAnimationFrame(highlightPhononWord);
    }
  };

  phononStream = tts.stream(
    speakableSpeechText(chunk.text, { endSentence: chunk.endSentence }),
    { signal },
  );

  const schedule = (samples) => {
    if (!samples.length) return;
    const buffer = ctx.createBuffer(1, samples.length, tts.sampleRate);
    buffer.getChannelData(0).set(samples);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    nextTime = Math.max(nextTime, ctx.currentTime);
    if (!startedPlayback) {
      startedPlayback = true;
      stopPhononHighlightLoop();
      phononHighlightFrame = requestAnimationFrame(highlightPhononWord);
    }
    source.start(nextTime);
    scheduled.push({ at: nextTime, duration: buffer.duration });
    nextTime += buffer.duration;
  };

  try {
    for await (const pcm of phononStream) {
      if (!state.speechActive || state.speechGeneration !== generation) break;
      if (signal.aborted) break;

      // Before push: the stretcher may hand back this very array.
      pcmParts.push(pcm.slice());
      pcmCache = null;
      generatedDuration += pcm.length / tts.sampleRate;
      schedule(stretcher.push(pcm));
    }
    if (!signal.aborted && state.speechGeneration === generation) {
      schedule(stretcher.flush());
    }
    generationDone = true;
    refreshWordTimings();

    // Drain scheduled audio before advancing. Follow the audio clock, which
    // stops while paused; a wall-clock timer would run on to the next line.
    while (
      !signal.aborted &&
      state.speechActive &&
      state.speechGeneration === generation &&
      (state.speechPaused || ctx.currentTime < nextTime + 0.03)
    ) {
      await new Promise((r) => setTimeout(r, 30));
    }

    if (!state.speechActive || state.speechGeneration !== generation) return;
    setSpeechWaveVoice(false);
    phononHost.speakNextChunk(generation);
  } catch (err) {
    if (signal.aborted || err?.name === "AbortError") return;
    if (state.speechGeneration !== generation) return;
    phononHost.stopSpeaking();
    phononHost.showToast(err?.message || "Could not read aloud");
  }
}

hooks.isPhononVoice = isPhononVoice;
hooks.phononRuntimeSupported = phononRuntimeSupported;
hooks.phononModelCached = phononModelCached;
hooks.confirmPhononDownloadIfNeeded = confirmPhononDownloadIfNeeded;
hooks.ensurePhononLoaded = ensurePhononLoaded;
hooks.stopPhononPlayback = stopPhononPlayback;
hooks.pausePhononPlayback = pausePhononPlayback;
hooks.resumePhononPlayback = resumePhononPlayback;
hooks.speakPhononChunk = speakPhononChunk;
