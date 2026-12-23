import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, describe, it, mock } from "node:test";
import { PHONON_MODEL_FILES } from "../../src/app/speech/phonon-model.js";
import {
  loadVerifiedBytes,
  sha384Integrity,
} from "../../src/lib/verified-download.js";

const url = "https://example.test/model.q8.gguf";
const good = new TextEncoder().encode("good model");
const integrity = `sha384-${createHash("sha384").update(good).digest("base64")}`;

function fakeCache(initial) {
  const store = new Map(initial ? [[url, initial]] : []);
  return {
    store,
    match: async (key) =>
      store.has(key) ? new Response(store.get(key)) : undefined,
    put: async (key, response) => {
      store.set(key, new Uint8Array(await response.arrayBuffer()));
    },
    delete: async (key) => store.delete(key),
  };
}

function serve(body) {
  return mock.method(globalThis, "fetch", async () => new Response(body));
}

describe("loadVerifiedBytes", () => {
  afterEach(() => mock.restoreAll());

  it("computes SRI-format sha384", async () => {
    assert.equal(await sha384Integrity(good), integrity);
  });

  it("caches a download that matches", async () => {
    serve(good);
    const cache = fakeCache();
    const bytes = await loadVerifiedBytes({ url, integrity }, { cache });
    assert.deepEqual(bytes, good);
    assert.deepEqual(cache.store.get(url), good);
  });

  it("rejects and does not cache a download that does not match", async () => {
    serve("tampered");
    const cache = fakeCache();
    await assert.rejects(
      loadVerifiedBytes({ url, integrity }, { cache }),
      /Integrity check failed for model\.q8\.gguf/,
    );
    assert.equal(cache.store.size, 0);
  });

  it("uses a matching cached copy without the network", async () => {
    const fetchMock = serve("unused");
    const cache = fakeCache(good);
    const bytes = await loadVerifiedBytes({ url, integrity }, { cache });
    assert.deepEqual(bytes, good);
    assert.equal(fetchMock.mock.callCount(), 0);
  });

  it("replaces a cached copy that does not match", async () => {
    const fetchMock = serve(good);
    const cache = fakeCache(new TextEncoder().encode("tampered"));
    const bytes = await loadVerifiedBytes({ url, integrity }, { cache });
    assert.deepEqual(bytes, good);
    assert.equal(fetchMock.mock.callCount(), 1);
    assert.deepEqual(cache.store.get(url), good);
  });

  it("pins every Phonon file to a commit and a sha384", () => {
    for (const file of Object.values(PHONON_MODEL_FILES)) {
      assert.match(file.url, /\/resolve\/[0-9a-f]{40}\//);
      assert.match(file.integrity, /^sha384-[A-Za-z0-9+/]{64}$/);
    }
  });
});
