import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { HLJS_WARMUP_LANGS, loadOnce } from "../../src/app/hljs-lang-loads.js";

describe("loadOnce", () => {
  it("reuses a successful load", async () => {
    const cache = new Map();
    let starts = 0;
    const start = async () => {
      starts += 1;
      return true;
    };
    assert.equal(await loadOnce(cache, "python", start), true);
    assert.equal(await loadOnce(cache, "python", start), true);
    assert.equal(starts, 1);
    assert.equal(cache.has("python"), true);
  });

  it("shares a pending load between concurrent callers", async () => {
    const cache = new Map();
    let starts = 0;
    const start = () => {
      starts += 1;
      return new Promise((resolve) => setTimeout(() => resolve(true), 5));
    };
    const [a, b] = await Promise.all([
      loadOnce(cache, "go", start),
      loadOnce(cache, "go", start),
    ]);
    assert.equal(a, true);
    assert.equal(b, true);
    assert.equal(starts, 1);
  });

  it("retries after a failed load", async () => {
    const cache = new Map();
    let online = false;
    let starts = 0;
    const start = async () => {
      starts += 1;
      if (!online) return false;
      return true;
    };
    assert.equal(await loadOnce(cache, "rust", start), false);
    assert.equal(cache.has("rust"), false, "failed load is not memoized");

    online = true;
    assert.equal(await loadOnce(cache, "rust", start), true);
    assert.equal(starts, 2);
  });

  it("treats a rejected start as a failed load and retries", async () => {
    const cache = new Map();
    let attempt = 0;
    const start = async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("network down");
      return true;
    };
    assert.equal(await loadOnce(cache, "bash", start), false);
    assert.equal(await loadOnce(cache, "bash", start), true);
    assert.equal(attempt, 2);
  });
});

describe("HLJS_WARMUP_LANGS", () => {
  it("only lists grammars with an SRI entry", () => {
    const integrity = JSON.parse(
      readFileSync(
        new URL("../../src/cdn-integrity.json", import.meta.url),
        "utf8",
      ),
    );
    const base =
      "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.12.0/es/languages";
    for (const lang of HLJS_WARMUP_LANGS) {
      assert.ok(
        `${base}/${lang}.min.js` in integrity,
        `${lang} has no SRI entry; the warm-up would silently skip it`,
      );
    }
  });
});
