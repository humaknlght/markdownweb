/**
 * Hand-drawn diagram face, loaded with Subresource Integrity.
 * CSS `@font-face` cannot carry an integrity hash, so the bytes are fetched
 * here and registered with the FontFace API.
 */

export const EXCALIFONT_FAMILY = "Excalifont";

export const EXCALIFONT_WOFF2 = Object.freeze({
  url: "https://cdn.jsdelivr.net/npm/excalifont@1.0.0/fonts/Excalifont-Regular.woff2",
  integrity:
    "sha384-Ux1zUAnbyWiAvOrZ3iebtkqpsB9gcSUdnrJNqzDhPb1V2eMjOl25Q/cOGX9zGaEG",
});

export const EXCALIFONT_WOFF = Object.freeze({
  url: "https://cdn.jsdelivr.net/npm/excalifont@1.0.0/fonts/Excalifont-Regular.woff",
  integrity:
    "sha384-Qt7pwYnZ1KmHHphRHksC+rS2xZz67eo6Ydg4U6fWQez1LS+e+SUtErowC85y4POg",
});

const FONT_TIMEOUT_MS = 5000;

/** @type {Promise<Uint8Array> | null} */
let bytesPromise = null;

/**
 * Verified Excalifont bytes (woff2). Throws when the download fails SRI.
 * @returns {Promise<Uint8Array>}
 */
export function loadExcalifontBytes() {
  bytesPromise ??= fetch(EXCALIFONT_WOFF2.url, {
    mode: "cors",
    credentials: "omit",
    integrity: EXCALIFONT_WOFF2.integrity,
    signal: AbortSignal.timeout(FONT_TIMEOUT_MS),
  })
    .then(async (res) => {
      if (!res.ok) throw new Error(`Font request failed: ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    })
    .catch((err) => {
      bytesPromise = null;
      throw err;
    });
  return bytesPromise;
}

/**
 * Register the verified face on `doc` so `font-family: Excalifont` can paint.
 * @param {Document} [doc]
 * @returns {Promise<boolean>}
 */
export async function registerExcalifont(doc = document) {
  const view = doc?.defaultView;
  if (!view?.FontFace || !doc.fonts) return false;
  const already = [...doc.fonts].some(
    (face) => face.family === EXCALIFONT_FAMILY && face.status === "loaded",
  );
  if (already) return true;
  const bytes = await loadExcalifontBytes();
  const face = new view.FontFace(EXCALIFONT_FAMILY, bytes);
  await face.load();
  doc.fonts.add(face);
  return true;
}
