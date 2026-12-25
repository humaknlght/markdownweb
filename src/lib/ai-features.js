/** localStorage value: AI features enabled. */
export const AI_FEATURES_ON = "1";
/** localStorage value: AI features declined. */
export const AI_FEATURES_OFF = "0";

/**
 * @param {Storage | { getItem(key: string): string | null } | null | undefined} [storage]
 * @param {string} [key]
 * @returns {"on" | "off" | "unset"}
 */
export function readAiFeaturesPreference(
  storage = globalThis.localStorage,
  key = "md-editor:ai-features",
) {
  try {
    const value = storage?.getItem(key);
    if (value === AI_FEATURES_ON) return "on";
    if (value === AI_FEATURES_OFF) return "off";
    return "unset";
  } catch {
    return "unset";
  }
}

/**
 * @param {boolean} enabled
 * @param {Storage | { setItem(key: string, value: string): void } | null | undefined} [storage]
 * @param {string} [key]
 */
export function writeAiFeaturesPreference(
  enabled,
  storage = globalThis.localStorage,
  key = "md-editor:ai-features",
) {
  try {
    storage?.setItem(key, enabled ? AI_FEATURES_ON : AI_FEATURES_OFF);
  } catch {
    /* ignore quota / private-mode failures */
  }
}

/**
 * @param {Storage | { getItem(key: string): string | null } | null | undefined} [storage]
 * @param {string} [key]
 */
export function aiFeaturesEnabled(
  storage = globalThis.localStorage,
  key = "md-editor:ai-features",
) {
  return readAiFeaturesPreference(storage, key) === "on";
}
