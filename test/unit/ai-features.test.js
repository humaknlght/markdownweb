import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AI_FEATURES_OFF,
  AI_FEATURES_ON,
  aiFeaturesEnabled,
  readAiFeaturesPreference,
  writeAiFeaturesPreference,
} from "../../src/lib/ai-features.js";

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

describe("ai features preference", () => {
  it("treats a missing value as unset", () => {
    const storage = memoryStorage();
    assert.equal(readAiFeaturesPreference(storage), "unset");
    assert.equal(aiFeaturesEnabled(storage), false);
  });

  it("reads enabled and declined values", () => {
    assert.equal(
      readAiFeaturesPreference(
        memoryStorage({ "md-editor:ai-features": AI_FEATURES_ON }),
      ),
      "on",
    );
    assert.equal(
      readAiFeaturesPreference(
        memoryStorage({ "md-editor:ai-features": AI_FEATURES_OFF }),
      ),
      "off",
    );
    assert.equal(
      aiFeaturesEnabled(
        memoryStorage({ "md-editor:ai-features": AI_FEATURES_ON }),
      ),
      true,
    );
  });

  it("writes the enabled flag", () => {
    const storage = memoryStorage();
    writeAiFeaturesPreference(true, storage);
    assert.equal(storage.getItem("md-editor:ai-features"), AI_FEATURES_ON);
    writeAiFeaturesPreference(false, storage);
    assert.equal(storage.getItem("md-editor:ai-features"), AI_FEATURES_OFF);
  });
});
