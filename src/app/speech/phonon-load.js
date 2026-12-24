/** Load the Phonon playback module once. The Link header starts the download. */

/** @type {Promise<typeof import("./phonon.js")> | null} */
let phononAppPromise = null;

export function loadPhononApp() {
  phononAppPromise ??= import("./phonon.js");
  return phononAppPromise;
}
