import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  clearEmbeds,
  collapseDataUris,
  collapseDataUrisPreservingSelection,
  expandEmbeds,
  findCollapsedEmbeds,
} from "../../src/markdown/embeds.js";

describe("embed scan prefilter", () => {
  beforeEach(clearEmbeds);

  it("leaves documents without embeds untouched", () => {
    const text = "# Title\n\n[ref]: https://example.com\n![a](a.png)…";
    assert.equal(collapseDataUris(text), text);
    assert.equal(expandEmbeds(text), text);
    assert.equal(expandEmbeds(""), "");
    assert.deepEqual(findCollapsedEmbeds(text), []);
    assert.deepEqual(collapseDataUrisPreservingSelection(text, 2, 5), {
      text,
      caretStart: 2,
      caretEnd: 5,
    });
  });

  it("still collapses uppercase data URIs in either form", () => {
    const uri = `DATA:image/png;BASE64,${"A".repeat(100)}`;
    for (const text of [`![a](${uri})`, `[a]: ${uri}`]) {
      for (const out of [
        collapseDataUris(text),
        collapseDataUrisPreservingSelection(text, 0, 0).text,
      ]) {
        assert.equal(findCollapsedEmbeds(out).length, 1);
        assert.equal(expandEmbeds(out), text);
      }
    }
  });
});
