/**
 * Google Drive credentials loaded at runtime from an optional JSON file.
 * Missing or empty config disables Drive UI. Each host supplies their own
 * Google Cloud OAuth Client ID — see CONTRIBUTING.md.
 *
 * File: ./google-drive-config.json (same directory as the app HTML).
 * Copy google-drive-config.example.json and fill in your values.
 *
 * Only `clientId` is required (OAuth + Drive REST). `apiKey` / `appId` are
 * optional leftovers from an earlier Picker-based flow and are ignored.
 */

/** Same-origin config path relative to the main app HTML. */
export const GOOGLE_DRIVE_CONFIG_URL = "./google-drive-config.json";

/**
 * Config URL for the Drive auth helper under ./drive-helper/.
 * Resolves to the app-root google-drive-config.json.
 */
export const GOOGLE_DRIVE_HELPER_CONFIG_URL = "../google-drive-config.json";

/** @type {{ clientId: string, apiKey: string, appId: string }} */
export const GOOGLE_DRIVE = {
  clientId: "",
  apiKey: "",
  appId: "",
};

/** OAuth scope: only files the user opens or creates with this app. */
export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** @type {Promise<boolean> | null} */
let loadPromise = null;

/**
 * Reuse the HTML boot fetch when the main app already started it.
 * @param {string} configUrl
 * @returns {Promise<Response> | null}
 */
function takeEarlyDriveConfigFetch(configUrl) {
  if (configUrl !== GOOGLE_DRIVE_CONFIG_URL) return null;
  const pending = globalThis.__MD_DRIVE_CONFIG_FETCH__;
  if (!pending) return null;
  globalThis.__MD_DRIVE_CONFIG_FETCH__ = undefined;
  return pending;
}

/**
 * @returns {boolean}
 */
export function isGoogleDriveConfigured() {
  return Boolean(GOOGLE_DRIVE.clientId?.trim());
}

/**
 * Apply a config object (from JSON). Clears credentials when fields are missing.
 * @param {unknown} data
 * @returns {boolean} Whether Drive is fully configured after apply
 */
export function applyGoogleDriveConfig(data) {
  GOOGLE_DRIVE.clientId = "";
  GOOGLE_DRIVE.apiKey = "";
  GOOGLE_DRIVE.appId = "";
  if (!data || typeof data !== "object") return false;
  const obj = /** @type {Record<string, unknown>} */ (data);
  GOOGLE_DRIVE.clientId = String(obj.clientId ?? "").trim();
  GOOGLE_DRIVE.apiKey = String(obj.apiKey ?? "").trim();
  GOOGLE_DRIVE.appId = String(obj.appId ?? "").trim();
  return isGoogleDriveConfigured();
}

/**
 * Fetch optional google-drive-config.json. 404 / network errors leave Drive disabled.
 * Safe to call multiple times; shares one in-flight promise.
 * @param {string} [configUrl] Override path (helper uses ../google-drive-config.json).
 * @returns {Promise<boolean>}
 */
export function loadGoogleDriveConfig(configUrl = GOOGLE_DRIVE_CONFIG_URL) {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      const res = await (takeEarlyDriveConfigFetch(configUrl) ??
        fetch(configUrl, { cache: "no-cache" }));
      if (!res.ok) return false;
      const data = await res.json();
      return applyGoogleDriveConfig(data);
    } catch {
      applyGoogleDriveConfig(null);
      return false;
    }
  })();
  return loadPromise;
}

/** Test helper: reset cached load promise and credentials. */
export function resetGoogleDriveConfigForTests() {
  loadPromise = null;
  applyGoogleDriveConfig(null);
  globalThis.__MD_DRIVE_CONFIG_FETCH__ = undefined;
}
