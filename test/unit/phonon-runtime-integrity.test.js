import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadCdnIntegrity } from "../../scripts/cdn-integrity.mjs";
import {
  computePhononRuntimeIntegrity,
  PHONON_RUNTIME_INTEGRITY_JS,
} from "../../scripts/phonon-integrity.mjs";
import { PHONON_WASM_LOAD_OPTIONS } from "../../src/app/speech/phonon-runtime.js";
import { PHONON_RUNTIME_INTEGRITY } from "../../src/app/speech/phonon-runtime-integrity.js";
import { EXCALIFONT_WOFF, EXCALIFONT_WOFF2 } from "../../src/lib/excalifont.js";

describe("Phonon runtime integrity", () => {
  it("pins every installed JS and WASM file, including all four WASM builds", async () => {
    const live = await computePhononRuntimeIntegrity();
    assert.deepEqual(PHONON_RUNTIME_INTEGRITY, live);
    for (const rel of Object.values(PHONON_WASM_LOAD_OPTIONS)) {
      assert.match(
        PHONON_RUNTIME_INTEGRITY[rel],
        /^sha384-[A-Za-z0-9+/]{64}$/,
        `missing WASM hash for ${rel}`,
      );
    }
    assert.ok(
      Object.keys(PHONON_RUNTIME_INTEGRITY).some((rel) =>
        rel.endsWith("workerHelpers.js"),
      ),
      "threaded WASM worker helper must be hashed",
    );
    assert.ok(
      PHONON_RUNTIME_INTEGRITY_JS.endsWith("phonon-runtime-integrity.js"),
    );
  });
});

describe("Excalifont SRI", () => {
  it("matches the CDN integrity manifest", async () => {
    const integrity = await loadCdnIntegrity();
    assert.equal(integrity[EXCALIFONT_WOFF2.url], EXCALIFONT_WOFF2.integrity);
    assert.equal(integrity[EXCALIFONT_WOFF.url], EXCALIFONT_WOFF.integrity);
  });
});
