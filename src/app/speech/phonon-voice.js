/** Phonon voice identity. Kept out of phonon.js so the voice list can be built
 * before the playback module loads. */

export const PHONON_VOICE_URI = "phonon:31m-en";

/** Synthetic SpeechSynthesisVoice-shaped entry for the voice picker. */
export const PHONON_VOICE = Object.freeze({
  name: "Phonon 31M",
  lang: "en-US",
  voiceURI: PHONON_VOICE_URI,
  localService: true,
  default: false,
});

export function isPhononVoice(voice) {
  const key = voice?.voiceURI || `${voice?.name || ""}::${voice?.lang || ""}`;
  return Boolean(voice && key === PHONON_VOICE_URI);
}

export function phononRuntimeSupported() {
  // E2E can set this to exercise cloud-voice fallbacks without Phonon.
  if (globalThis.__MD_DISABLE_PHONON__) return false;
  return typeof WebAssembly === "object" && typeof Worker === "function";
}
