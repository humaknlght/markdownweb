import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPreviewFrameCsp,
  MERMAID_ZOOM_FRAME_SANDBOX,
  PREVIEW_FRAME_CSP,
  PREVIEW_FRAME_SANDBOX,
  PRINT_FRAME_SANDBOX,
  previewFrameOriginSrc,
} from "../../src/app/constants.js";

describe("preview / print / zoom frame sandbox", () => {
  it("never enables scripts or popups; print adds modals only", () => {
    expectSandboxTokens(PREVIEW_FRAME_SANDBOX, ["allow-same-origin"]);
    expectSandboxTokens(MERMAID_ZOOM_FRAME_SANDBOX, ["allow-same-origin"]);
    expectSandboxTokens(PRINT_FRAME_SANDBOX, [
      "allow-modals",
      "allow-same-origin",
    ]);
    for (const sandbox of [
      PREVIEW_FRAME_SANDBOX,
      MERMAID_ZOOM_FRAME_SANDBOX,
      PRINT_FRAME_SANDBOX,
    ]) {
      assert.doesNotMatch(sandbox, /\ballow-scripts\b/);
      assert.doesNotMatch(sandbox, /\ballow-popups\b/);
      assert.match(sandbox, /\ballow-same-origin\b/);
    }
  });
});

/**
 * @param {string} sandbox
 * @param {string[]} expected
 */
function expectSandboxTokens(sandbox, expected) {
  assert.equal(sandbox.split(/\s+/).sort().join(" "), expected.join(" "));
}

/** Full preview CSP directive list (keeps explicit denials in the threat model). */
function previewCspDirectives(originSrc = "") {
  const withOrigin = originSrc ? ` ${originSrc}` : "";
  return [
    "default-src 'none'",
    "script-src 'none'",
    `style-src 'self' 'unsafe-inline'${withOrigin}`,
    `img-src 'self' data: blob:${withOrigin}`,
    `media-src 'self' data: blob:${withOrigin}`,
    "font-src https://cdn.jsdelivr.net",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "connect-src 'none'",
    "child-src 'none'",
    "manifest-src 'none'",
  ];
}

describe("preview frame CSP", () => {
  it("whitelists the embedder origin so Firefox about:blank 'self' can load CSS", () => {
    const origin = "https://markdown.ericperret.org";
    assert.equal(
      buildPreviewFrameCsp(origin),
      previewCspDirectives(origin).join(";"),
    );
  });

  it("omits non-http origins from style/img/media sources", () => {
    assert.equal(previewFrameOriginSrc(""), "");
    assert.equal(previewFrameOriginSrc("null"), "");
    assert.equal(previewFrameOriginSrc("file://"), "");
    assert.equal(buildPreviewFrameCsp(""), PREVIEW_FRAME_CSP);
    assert.equal(PREVIEW_FRAME_CSP, previewCspDirectives().join(";"));
  });

  it("blocks scripts, networking, frames, and plugins", () => {
    assert.match(PREVIEW_FRAME_CSP, /script-src 'none'/);
    assert.match(PREVIEW_FRAME_CSP, /connect-src 'none'/);
    assert.match(PREVIEW_FRAME_CSP, /frame-src 'none'/);
    assert.match(PREVIEW_FRAME_CSP, /object-src 'none'/);
    assert.match(PREVIEW_FRAME_CSP, /worker-src 'none'/);
  });
});
