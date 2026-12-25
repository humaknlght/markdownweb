import {
  originalSpeechOffset,
  parseSpeechRate,
  speakableSpeechText,
  speechPauseLikelihood,
  speechSentenceStart,
  speechWordRanges,
  speechWordWeight,
} from "../../lib/speech-text.js";
import { STORAGE_KEYS } from "../constants.js";
import { hooks } from "../hooks.js";
import { cloudSpeechModal, panes, previewPane, state } from "../state.js";
import { wordEndOffset } from "../vendor-deps.js";
import { bindPhononHost } from "./phonon-host.js";
import { loadPhononApp } from "./phonon-load.js";
import { isPhononVoice } from "./phonon-voice.js";
import { setSpeechWaveVoice } from "./wave.js";

/** Rough speaking time per speechWordWeight unit, in ms. */
const MS_PER_WORD_WEIGHT = 70;
let browserPauseTimer = 0;

function clearBrowserPauseTimer() {
  if (!browserPauseTimer) return;
  window.clearTimeout(browserPauseTimer);
  browserPauseTimer = 0;
}

/** Browser voices expose no audio, so pauses are inferred from the text. */
function noteBrowserSpeechWord(chunk, localStart, localEnd) {
  setSpeechWaveVoice(true);
  clearBrowserPauseTimer();
  const ranges = speechWordRanges(chunk.text);
  const word = ranges.find(
    (range) => localStart >= range.start && localStart < range.end,
  ) ||
    ranges.find((range) => range.end > localStart) || {
      start: localStart,
      end: localEnd,
    };
  const next = ranges.find((range) => range.start >= word.end);
  // The last word's pause is the gap before the next chunk, handled on end.
  if (!next || speechPauseLikelihood(chunk.text, word, next) < 0.8) return;
  const holdMs = Math.max(
    220,
    speechWordWeight(chunk.text.slice(word.start, word.end)) *
      MS_PER_WORD_WEIGHT,
  );
  const generation = state.speechGeneration;
  browserPauseTimer = window.setTimeout(() => {
    browserPauseTimer = 0;
    if (
      !state.speechActive ||
      state.speechPaused ||
      state.speechGeneration !== generation
    )
      return;
    setSpeechWaveVoice(false);
  }, holdMs);
}

/** Chrome's Google voices stay silent, with no error, above this speed. */
const CLOUD_VOICE_RATE_MAX = 2;

export function speakPreviousTrack() {
  if (!state.speechActive || !state.speechTracks.length) return;
  if (state.speechTrackIndex > 0) speakTrackAt(state.speechTrackIndex - 1);
  else speakTrackAt(0);
}

export function speakNextTrack() {
  if (!state.speechActive || !state.speechTracks.length) return;
  if (state.speechTrackIndex < state.speechTracks.length - 1) {
    speakTrackAt(state.speechTrackIndex + 1);
  }
}

export function clearSpeechKeepalive() {
  if (!state.speechKeepalive) return;
  window.clearInterval(state.speechKeepalive);
  state.speechKeepalive = 0;
}

export function startSpeechKeepalive() {
  clearSpeechKeepalive();
  state.speechKeepalive = window.setInterval(() => {
    if (!state.speechActive) {
      clearSpeechKeepalive();
      return;
    }
    // Chrome often auto-pauses after ~15s; don't fight an intentional pause.
    if (!state.speechPaused && window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
    }
  }, 5_000);
}

export function stopSpeaking() {
  state.speechActive = false;
  state.speechPaused = false;
  state.speechQueue = [];
  state.speechChunk = null;
  state.speechTracks = [];
  state.speechTrackIndex = 0;
  state.speechGeneration += 1;
  state.speechMap = null;
  clearSpeechKeepalive();
  hooks.clearSpeechHighlight();
  void loadPhononApp().then((phonon) => phonon.stopPhononPlayback());
  hooks.stopSpeechSessionAudio();
  clearBrowserPauseTimer();
  setSpeechWaveVoice(false);
  if (
    window.speechSynthesis?.speaking ||
    window.speechSynthesis?.pending ||
    window.speechSynthesis?.paused
  ) {
    window.speechSynthesis.cancel();
  }
  hooks.updateSpeakButton();
}

export function pauseSpeaking() {
  if (!state.speechActive || state.speechPaused) return;
  state.speechPaused = true;
  clearBrowserPauseTimer();
  setSpeechWaveVoice(false);
  if (isPhononVoice(hooks.preferredVoice())) {
    void loadPhononApp().then((phonon) => phonon.pausePhononPlayback());
  } else {
    window.speechSynthesis.pause();
  }
  hooks.pauseSpeechSessionAudio();
  hooks.updateSpeakButton();
}

export function resumeSpeaking() {
  if (!state.speechActive || !state.speechPaused) return;
  state.speechPaused = false;
  // Resume does not fire another start event; the next word or audio frame
  // will settle the wave again if the voice is actually in a pause.
  setSpeechWaveVoice(true);
  if (isPhononVoice(hooks.preferredVoice())) {
    void loadPhononApp().then((phonon) => phonon.resumePhononPlayback());
  } else {
    window.speechSynthesis.resume();
  }
  void hooks.startSpeechSessionAudio();
  hooks.updateSpeakButton();
}

export function togglePauseSpeaking() {
  if (!state.speechActive) return;
  if (state.speechPaused) resumeSpeaking();
  else pauseSpeaking();
}

export function syncPreviewToSpeechTrack() {
  if (!state.speechTracks.length) return;
  const track = state.speechTracks[state.speechTrackIndex];
  const sectionIndex =
    typeof track?.sectionIndex === "number"
      ? track.sectionIndex
      : state.speechTrackIndex;

  if (hooks.isSlideNavView()) {
    if (sectionIndex < 0 || sectionIndex >= state.presentSections.length)
      return;
    if (sectionIndex !== state.presentIndex) {
      hooks.showPresentSection(sectionIndex);
      hooks.syncEditorToPresentSection();
    }
    return;
  }

  const previewVisible = !panes.classList.contains("preview-collapsed");
  if (!previewVisible) return;

  state.outlineScrollSource = "preview";
  const line = hooks.sourceLineForPresentSection(sectionIndex);
  if (line != null) {
    hooks.scrollPreviewToSourceLine(line);
    hooks.highlightActiveOutlineItem();
    return;
  }

  const el = state.presentSections[sectionIndex]?.[0];
  if (!hooks.previewNodeIsLaidOut(el)) return;
  hooks.beginSyncDriver(
    panes.classList.contains("editor-collapsed") ? "preview" : "editor",
  );
  hooks.clampScrollTop(previewPane, hooks.offsetWithin(el, previewPane) - 8);
  hooks.highlightActiveOutlineItem();
}

export function speakTrackAt(index) {
  if (!state.speechActive || !state.speechTracks.length) return;
  if (index < 0 || index >= state.speechTracks.length) {
    if (index >= state.speechTracks.length) stopSpeaking();
    return;
  }

  const track = state.speechTracks[index];
  const generation = ++state.speechGeneration;
  state.speechTrackIndex = index;
  state.speechPaused = false;
  state.speechChunk = null;
  clearBrowserPauseTimer();
  setSpeechWaveVoice(false);
  state.speechQueue = track.chunks.map((chunk) => ({
    text: chunk.text,
    start: chunk.start,
    endSentence: Boolean(chunk.endSentence),
  }));
  hooks.clearSpeechHighlight();
  syncPreviewToSpeechTrack();
  void hooks.startSpeechSessionAudio();
  hooks.updateSpeakButton();

  const usingPhonon = isPhononVoice(hooks.preferredVoice());
  if (usingPhonon) {
    void loadPhononApp().then((phonon) => phonon.stopPhononPlayback());
    speakNextChunk(generation);
    return;
  }

  const wasSpeaking =
    window.speechSynthesis.speaking ||
    window.speechSynthesis.pending ||
    window.speechSynthesis.paused;
  if (wasSpeaking) window.speechSynthesis.cancel();

  const kickoff = () => {
    if (!state.speechActive || state.speechGeneration !== generation) return;
    if (window.speechSynthesis.paused) window.speechSynthesis.resume();
    speakNextChunk(generation);
  };

  // After cancel(), Chrome needs a tick before the next speak() works.
  if (wasSpeaking) window.setTimeout(kickoff, 50);
  else kickoff();
}

/**
 * Set the playback speed. Mid-read, the current sentence starts over at it.
 * @param {string} value
 */
export function setSpeechRate(value) {
  const rate = parseSpeechRate(value);
  if (rate === null || rate === state.speechRate) return;
  state.speechRate = rate;
  try {
    localStorage.setItem(STORAGE_KEYS.speechRate, String(rate));
  } catch {
    /* storage may be unavailable */
  }
  restartSpeechWithVoice();
}

/**
 * Continue with the newly selected voice or speed from the current sentence,
 * staying paused if reading was.
 */
export function restartSpeechWithVoice() {
  if (!state.speechActive) return;
  const generation = ++state.speechGeneration;
  const chunk = state.speechChunk;
  if (chunk) {
    const skip = speechSentenceStart(
      chunk.text,
      state.speechWordStart - chunk.start,
    );
    state.speechQueue.unshift({
      ...chunk,
      text: chunk.text.slice(skip),
      start: chunk.start + skip,
    });
    state.speechChunk = null;
  }
  void loadPhononApp().then((phonon) => phonon.stopPhononPlayback());
  const wasSpeaking =
    window.speechSynthesis.speaking ||
    window.speechSynthesis.pending ||
    window.speechSynthesis.paused;
  if (wasSpeaking) window.speechSynthesis.cancel();

  // Show where reading will pick up.
  const next = state.speechQueue[0];
  const word = next && speechWordRanges(next.text)[0];
  if (word) {
    hooks.highlightSpeechOffsets(
      next.start + word.start,
      next.start + word.end,
    );
  }
  if (!state.speechPaused) void hooks.startSpeechSessionAudio();
  else if (hooks.speechVoiceOwnsBrowserSession())
    hooks.stopSpeechSessionAudio();
  hooks.updateSpeakButton();

  const kickoff = () => {
    if (!state.speechActive || state.speechGeneration !== generation) return;
    // cancel() can leave the engine paused, or a Phonon pause never set it.
    if (!isPhononVoice(hooks.preferredVoice())) {
      if (state.speechPaused) window.speechSynthesis.pause();
      else window.speechSynthesis.resume();
    }
    speakNextChunk(generation);
  };
  // After cancel(), Chrome needs a tick before the next speak() works.
  if (wasSpeaking) window.setTimeout(kickoff, 50);
  else kickoff();
}

export function speakNextChunk(generation = state.speechGeneration) {
  if (!state.speechActive || state.speechGeneration !== generation) return;
  if (!state.speechQueue.length) {
    if (state.speechTrackIndex < state.speechTracks.length - 1) {
      speakTrackAt(state.speechTrackIndex + 1);
      return;
    }
    state.speechActive = false;
    state.speechPaused = false;
    state.speechTracks = [];
    state.speechTrackIndex = 0;
    state.speechGeneration += 1;
    clearSpeechKeepalive();
    hooks.clearSpeechHighlight();
    void loadPhononApp().then((phonon) => phonon.stopPhononPlayback());
    hooks.stopSpeechSessionAudio();
    hooks.updateSpeakButton();
    return;
  }

  const chunk = state.speechQueue.shift();
  state.speechChunk = chunk;
  state.speechWordStart = -1;
  const voice = hooks.preferredVoice();
  if (isPhononVoice(voice)) {
    void loadPhononApp().then((phonon) =>
      phonon.speakPhononChunk(chunk, generation),
    );
    return;
  }

  const utterance = new SpeechSynthesisUtterance(
    speakableSpeechText(chunk.text, { endSentence: chunk.endSentence }),
  );
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang || document.documentElement.lang || "en-US";
  utterance.rate =
    voice?.localService === false
      ? Math.min(state.speechRate, CLOUD_VOICE_RATE_MAX)
      : state.speechRate;
  utterance.pitch = 1;
  utterance.volume = 1;

  // Only highlight when the engine fires word boundary events (many
  // Google/network voices do not support this in Chrome).
  utterance.addEventListener("boundary", (event) => {
    if (
      !state.speechActive ||
      state.speechGeneration !== generation ||
      event.name !== "word"
    )
      return;
    const spokenIndex = event.charIndex || 0;
    const localStart = originalSpeechOffset(chunk.text, spokenIndex, {
      endSentence: chunk.endSentence,
    });
    const absoluteStart = chunk.start + localStart;
    const spokenLength = event.charLength || 0;
    let absoluteEnd;
    if (spokenLength) {
      const localEnd = originalSpeechOffset(
        chunk.text,
        spokenIndex + spokenLength,
        { endSentence: chunk.endSentence },
      );
      absoluteEnd =
        chunk.start +
        Math.max(localStart + 1, Math.min(chunk.text.length, localEnd));
    } else {
      absoluteEnd = wordEndOffset(
        state.speechMap?.text || chunk.text,
        absoluteStart,
        0,
      );
    }
    hooks.highlightSpeechOffsets(absoluteStart, absoluteEnd);
    noteBrowserSpeechWord(chunk, localStart, absoluteEnd - chunk.start);
  });

  utterance.onstart = () => {
    if (!state.speechActive || state.speechGeneration !== generation) return;
    setSpeechWaveVoice(true);
  };
  utterance.onend = () => {
    clearBrowserPauseTimer();
    setSpeechWaveVoice(false);
    speakNextChunk(generation);
  };
  utterance.onerror = (event) => {
    if (event.error === "interrupted" || event.error === "canceled") return;
    if (state.speechGeneration !== generation) return;
    state.speechActive = false;
    state.speechPaused = false;
    state.speechQueue = [];
    state.speechTracks = [];
    state.speechTrackIndex = 0;
    state.speechGeneration += 1;
    clearSpeechKeepalive();
    hooks.clearSpeechHighlight();
    hooks.stopSpeechSessionAudio();
    clearBrowserPauseTimer();
    setSpeechWaveVoice(false);
    hooks.updateSpeakButton();
    hooks.showToast("Could not read aloud");
  };

  window.speechSynthesis.speak(utterance);
  if (state.speechPaused) window.speechSynthesis.pause();
}

/**
 * True when read-aloud would use a cloud voice because no local high-quality
 * English voice is available (the privacy-sensitive fallback default).
 * Phonon counts as local for this check.
 */
export function isDefaultedToCloudVoice() {
  const voice = hooks.preferredVoice();
  if (!voice || voice.localService || isPhononVoice(voice)) {
    return false;
  }
  // Own statement so the formatter cannot split `hooks.listVoices` across
  // lines; the build only rewrites contiguous `hooks.name` access.
  const voices = hooks.listVoices();
  return !voices.some((v) => v.localService || isPhononVoice(v));
}

/**
 * Confirm before starting cloud TTS when that voice is only the fallback default.
 * @returns {Promise<boolean>}
 */
/**
 * @returns {boolean | Promise<boolean>}
 */
export function confirmCloudSpeechIfNeeded() {
  if (state.cloudSpeechAllowedThisSession || !isDefaultedToCloudVoice()) {
    // Sync true keeps the initiating user gesture for speechSynthesis / audio.
    return true;
  }
  if (!cloudSpeechModal || typeof cloudSpeechModal.showModal !== "function") {
    return window.confirm(
      "No local voice is available. Read aloud will use a cloud voice and send document text to the voice provider. Continue?",
    );
  }
  if (cloudSpeechModal.open) return false;

  return new Promise((resolve) => {
    const onClose = () => {
      cloudSpeechModal.removeEventListener("close", onClose);
      const ok = cloudSpeechModal.returnValue === "continue";
      if (ok) state.cloudSpeechAllowedThisSession = true;
      resolve(ok);
    };
    cloudSpeechModal.addEventListener("close", onClose);
    cloudSpeechModal.returnValue = "";
    cloudSpeechModal.showModal();
  });
}

export function requestStartSpeaking() {
  const voice = hooks.preferredVoice();
  if (isPhononVoice(voice)) {
    const phononOk = loadPhononApp().then((phonon) =>
      phonon.confirmPhononDownloadIfNeeded(),
    );
    if (phononOk && typeof phononOk.then === "function") {
      void phononOk.then((ok) => {
        if (ok) startSpeaking();
      });
      return;
    }
    if (phononOk) startSpeaking();
    return;
  }

  const allowed = confirmCloudSpeechIfNeeded();
  if (allowed && typeof allowed.then === "function") {
    void allowed.then((ok) => {
      if (ok) startSpeaking();
    });
    return;
  }
  if (allowed) startSpeaking();
}

export function startSpeaking() {
  const tracks = hooks.buildSpeechTracks();
  if (!tracks.length) {
    hooks.showToast("Nothing to read");
    return;
  }

  const wasSpeaking =
    window.speechSynthesis.speaking ||
    window.speechSynthesis.pending ||
    window.speechSynthesis.paused;
  const map = state.speechMap;
  let startIndex = 0;
  if (hooks.isSlideNavView()) {
    const match = tracks.findIndex(
      (track) => track.sectionIndex === state.presentIndex,
    );
    startIndex =
      match >= 0
        ? match
        : Math.max(0, Math.min(state.presentIndex, tracks.length - 1));
  }

  stopSpeaking();
  state.speechMap = map;
  state.speechTracks = tracks;
  state.speechTrackIndex = startIndex;
  state.speechActive = true;
  state.speechPaused = false;
  hooks.updateSpeakButton();
  startSpeechKeepalive();
  hooks.closeVoiceMenu();
  syncPreviewToSpeechTrack();
  // Must start from the user gesture that triggered read-aloud so Chrome/macOS
  // media controllers attach to a real HTMLMediaElement session.
  void hooks.startSpeechSessionAudio();

  // speakTrackAt bumps generation and starts the engine.
  const kickoff = () => {
    if (!state.speechActive) return;
    speakTrackAt(startIndex);
  };

  // After cancel(), Chrome needs a tick before the next speak() works.
  if (wasSpeaking) window.setTimeout(kickoff, 50);
  else kickoff();
}

export function toggleSpeaking() {
  if (state.speechActive) stopSpeaking();
  else void requestStartSpeaking();
}

hooks.speakPreviousTrack = speakPreviousTrack;
hooks.speakNextTrack = speakNextTrack;
hooks.clearSpeechKeepalive = clearSpeechKeepalive;
hooks.startSpeechKeepalive = startSpeechKeepalive;
hooks.stopSpeaking = stopSpeaking;
hooks.pauseSpeaking = pauseSpeaking;
hooks.resumeSpeaking = resumeSpeaking;
hooks.togglePauseSpeaking = togglePauseSpeaking;
hooks.syncPreviewToSpeechTrack = syncPreviewToSpeechTrack;
hooks.speakTrackAt = speakTrackAt;
hooks.speakNextChunk = speakNextChunk;
hooks.restartSpeechWithVoice = restartSpeechWithVoice;
hooks.setSpeechRate = setSpeechRate;
hooks.isDefaultedToCloudVoice = isDefaultedToCloudVoice;
hooks.confirmCloudSpeechIfNeeded = confirmCloudSpeechIfNeeded;
hooks.requestStartSpeaking = requestStartSpeaking;
hooks.startSpeaking = startSpeaking;
hooks.toggleSpeaking = toggleSpeaking;
bindPhononHost({ speakNextChunk, stopSpeaking });
