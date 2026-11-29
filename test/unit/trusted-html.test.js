import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  resetTrustedHtmlPolicyForTests,
  TRUSTED_HTML_POLICY_NAME,
  trustedSanitizedHtml,
  trustedScriptURL,
  trustedStaticHtml,
  writeTrustedHtml,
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

  it("scopes policy creation to the sink window", () => {
    /** @type {string[]} */
    const names = [];
    const frameWin = {
      trustedTypes: {
        createPolicy(name, rules) {
          names.push(name);
          return {
            createHTML: (s) => ({ frame: true, value: rules.createHTML(s) }),
            createScriptURL: (s) => String(s),
          };
        },
      },
    };
    globalThis.trustedTypes = {
      createPolicy(name, rules) {
        names.push(`parent:${name}`);
        return {
          createHTML: (s) => ({ parent: true, value: rules.createHTML(s) }),
          createScriptURL: (s) => String(s),
        };
      },
    };
    resetTrustedHtmlPolicyForTests();
    assert.deepEqual(trustedSanitizedHtml("<p/>", frameWin), {
      frame: true,
      value: "<p/>",
    });
    assert.deepEqual(trustedSanitizedHtml("<p/>"), {
      parent: true,
      value: "<p/>",
    });
    assert.deepEqual(names, [
      TRUSTED_HTML_POLICY_NAME,
      `parent:${TRUSTED_HTML_POLICY_NAME}`,
    ]);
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
          createScriptURL(s) {
            return { __trustedUrl: true, value: String(s) };
          },
        };
      },
    };
    resetTrustedHtmlPolicyForTests();
    const out = trustedSanitizedHtml("<b>ok</b>");
    assert.deepEqual(out, { __trusted: true, value: "<b>ok</b>" });
    assert.deepEqual(created, ["<b>ok</b>"]);
    assert.deepEqual(trustedScriptURL("./sw.js"), {
      __trustedUrl: true,
      value: "./sw.js",
    });
  });

  it("writeTrustedHtml passes TrustedHTML into Document.write", () => {
    /** @type {unknown[]} */
    const writes = [];
    globalThis.trustedTypes = {
      createPolicy() {
        return {
          createHTML(s) {
            return { __trusted: true, value: String(s) };
          },
        };
      },
    };
    resetTrustedHtmlPolicyForTests();
    writeTrustedHtml(
      /** @type {Document} */ ({
        write(chunk) {
          writes.push(chunk);
        },
      }),
      "<p>shell</p>",
    );
    assert.deepEqual(writes, [{ __trusted: true, value: "<p>shell</p>" }]);
  });
});
