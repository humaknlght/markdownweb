/**
 * Callbacks the lazy Phonon module uses without importing the eager speech graph.
 * speak.js and highlight.js bind the real functions during startup.
 */
export const phononHost = {
  /** @param {string} _message */
  showToast(_message) {},
  /**
   * @param {number} _start
   * @param {number} _end
   */
  highlightSpeechOffsets(_start, _end) {},
  /** @param {number} [_generation] */
  speakNextChunk(_generation) {},
  stopSpeaking() {},
};

/** @param {Partial<typeof phononHost>} next */
export function bindPhononHost(next) {
  Object.assign(phononHost, next);
}
