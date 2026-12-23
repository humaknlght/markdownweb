/**
 * Subresource-Integrity-style loading for large files kept in the Cache API.
 * `fetch(url, { integrity })` cannot report progress (it settles only after the
 * whole body is checked) and never covers cache reads, so hash the bytes here.
 */

/** `sha384-<base64>` for `bytes`, the same format as an SRI `integrity` value. */
export async function sha384Integrity(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-384", bytes));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return `sha384-${btoa(binary)}`;
}

async function readWithProgress(response, onProgress) {
  const total = Number(response.headers.get("content-length")) || null;
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const parts = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onProgress?.({ loaded, total, cached: false });
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

/**
 * Bytes of `url` that match `integrity`, from `cache` or the network.
 * A cached copy that does not match is deleted and downloaded again. A download
 * that does not match throws and is never cached.
 * @param {{ url: string, integrity: string }} file
 * @param {{
 *   cache?: Cache | null,
 *   onProgress?: (p: { loaded: number, total: number | null, cached: boolean }) => void,
 * }} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function loadVerifiedBytes(
  { url, integrity },
  { cache = null, onProgress } = {},
) {
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if ((await sha384Integrity(bytes)) === integrity) {
      onProgress?.({
        loaded: bytes.length,
        total: bytes.length,
        cached: true,
      });
      return bytes;
    }
    await cache.delete(url);
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not download ${url}: HTTP ${response.status}`);
  }
  const bytes = await readWithProgress(response, onProgress);
  if ((await sha384Integrity(bytes)) !== integrity) {
    throw new Error(`Integrity check failed for ${url.split("/").pop()}`);
  }
  // A full or blocked cache only means downloading again next time.
  await cache?.put(url, new Response(bytes)).catch(() => {});
  return bytes;
}
