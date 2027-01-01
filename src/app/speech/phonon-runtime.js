/**
 * Verify every Phonon runtime file (JS modules and WASM) before the worker
 * loads them. WASM is handed to the library as blob: URLs so wasm-bindgen
 * never fetches an unchecked module.
 */

import { PHONON_RUNTIME_INTEGRITY } from "./phonon-runtime-integrity.js";

/** WASM paths the Phonon loader may request, keyed by `PhononTTS.load` option. */
export const PHONON_WASM_LOAD_OPTIONS = Object.freeze({
  wasmUrl: "wasm/phonon_tts_bg.wasm",
  simdWasmUrl: "wasm/phonon_tts_simd_bg.wasm",
  threadsWasmUrl: "wasm-threads/phonon_tts_bg.wasm",
  threadsSimdWasmUrl: "wasm-threads/phonon_tts_simd_bg.wasm",
});

/**
 * Fetch `url` with Subresource Integrity and return the body.
 * @param {string} url
 * @param {string} integrity
 * @returns {Promise<ArrayBuffer>}
 */
async function fetchVerified(url, integrity) {
  const response = await fetch(url, {
    integrity,
    credentials: "same-origin",
  });
  if (!response.ok) {
    throw new Error(`Could not download ${url}: HTTP ${response.status}`);
  }
  return response.arrayBuffer();
}

/**
 * Check every runtime file against its pinned hash. WASM responses become
 * blob: URLs for `PhononTTS.load`.
 * @param {(file: string) => string} vendorUrl
 * @returns {Promise<{ wasmUrls: Record<string, string>, revoke: () => void }>}
 */
export async function verifyPhononRuntime(vendorUrl) {
  const entries = Object.entries(PHONON_RUNTIME_INTEGRITY);
  if (!entries.length) {
    throw new Error("Phonon runtime integrity map is empty");
  }
  for (const wasmPath of Object.values(PHONON_WASM_LOAD_OPTIONS)) {
    if (typeof PHONON_RUNTIME_INTEGRITY[wasmPath] !== "string") {
      throw new Error(`Missing SRI for Phonon WASM ${wasmPath}`);
    }
  }

  /** @type {string[]} */
  const objectUrls = [];
  const revoke = () => {
    for (const url of objectUrls) URL.revokeObjectURL(url);
  };

  try {
    /** @type {Record<string, ArrayBuffer>} */
    const wasmBytes = {};
    await Promise.all(
      entries.map(async ([rel, integrity]) => {
        if (typeof integrity !== "string" || !integrity.startsWith("sha384-")) {
          throw new Error(`Missing SRI for Phonon runtime ${rel}`);
        }
        const bytes = await fetchVerified(vendorUrl(rel), integrity);
        if (rel.endsWith(".wasm")) wasmBytes[rel] = bytes;
      }),
    );

    /** @type {Record<string, string>} */
    const wasmUrls = {};
    for (const [option, rel] of Object.entries(PHONON_WASM_LOAD_OPTIONS)) {
      const bytes = wasmBytes[rel];
      if (!bytes) throw new Error(`Phonon WASM ${rel} was not verified`);
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/wasm" }),
      );
      objectUrls.push(url);
      wasmUrls[option] = url;
    }
    return { wasmUrls, revoke };
  } catch (err) {
    revoke();
    throw err;
  }
}
