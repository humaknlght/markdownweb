import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";
import {
  applyGithubGistConfig,
  isGithubGistConfigured,
  loadGithubGistConfig,
  resetGithubGistConfigForTests,
} from "../../src/gist/github-gist-config.js";
import { isSafeMediaUri } from "../../src/lib/safe-media-uri.js";

describe("github-gist-config", () => {
  beforeEach(() => {
    resetGithubGistConfigForTests();
  });

  it("enables only when enabled is true", () => {
    assert.equal(isGithubGistConfigured(), false);
    assert.equal(applyGithubGistConfig({ enabled: true }), true);
    assert.equal(isGithubGistConfigured(), true);
    assert.equal(applyGithubGistConfig({ enabled: false }), false);
    assert.equal(isGithubGistConfigured(), false);
  });

  it("reuses the HTML boot fetch instead of starting a second request", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock.fn(async () => {
      throw new Error("should reuse the early fetch");
    });
    globalThis.__MD_GIST_CONFIG_FETCH__ = Promise.resolve({
      ok: true,
      json: async () => ({ enabled: true }),
    });
    try {
      assert.equal(await loadGithubGistConfig(), true);
      assert.equal(isGithubGistConfigured(), true);
      assert.equal(globalThis.fetch.mock.callCount(), 0);
    } finally {
      globalThis.fetch = original;
      resetGithubGistConfigForTests();
    }
  });
});

describe("gist + no-phone-home coexistence", () => {
  it("still blocks GitHub raw image hosts in media allowlist", () => {
    assert.equal(
      isSafeMediaUri("https://gist.githubusercontent.com/u/1/raw/x.png"),
      false,
    );
    assert.equal(isSafeMediaUri("https://api.github.com/gists/1"), false);
  });
});
