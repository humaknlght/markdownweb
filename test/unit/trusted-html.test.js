import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  resetTrustedHtmlPolicyForTests,
  TRUSTED_HTML_POLICY_NAME,
  trustedSanitizedHtml,
  trustedStaticHtml,
} from "../../src/lib/trusted-html.js";

describe("trusted-html", () => {
  afterEach(() => {
    resetTrustedHtmlPolicyForTests();
    delete globalThis.trustedTypes;
  });

  it("passthrough when Trusted Types is unavailable", () => {
    delete globalThis.trustedTypes;
    resetTrustedHtmlPolicyForTests();
    assert.equal(trustedSanitizedHtml("<p>x</p>"), "<p>x</p>");
    assert.equal(trustedStaticHtml("<svg></svg>"), "<svg></svg>");
  });

  it("creates TrustedHTML via the md-editor policy when available", () => {
    /** @type {string[]} */
    const created = [];
    globalThis.trustedTypes = {
      createPolicy(name, _rules) {
        assert.equal(name, TRUSTED_HTML_POLICY_NAME);
        return {
          createHTML(s) {
            created.push(String(s));
            return { __trusted: true, value: String(s) };
          },
        };
      },
    };
    resetTrustedHtmlPolicyForTests();
    const out = trustedSanitizedHtml("<b>ok</b>");
    assert.deepEqual(out, { __trusted: true, value: "<b>ok</b>" });
    assert.deepEqual(created, ["<b>ok</b>"]);
  });
});
