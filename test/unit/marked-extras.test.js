import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { marked } from "marked";
import {
  ensureMarkedExtrasForSource,
  lazyEmojiExtension,
  lazyFrontmatterExtension,
  sourceNeedsEmoji,
  sourceNeedsFrontmatter,
} from "../../src/app/marked-extras.js";

marked.setOptions({ gfm: true, breaks: false });
marked.use(lazyFrontmatterExtension());
marked.use(lazyEmojiExtension());

describe("marked extras probes", () => {
  it("detects leading front matter and emoji candidates", () => {
    assert.equal(sourceNeedsFrontmatter("---\ntitle: x\n---\n\n# Hi"), true);
    assert.equal(sourceNeedsFrontmatter("# Hi\n\n---\n"), false);
    assert.equal(sourceNeedsEmoji("Hello :wink:"), true);
    assert.equal(sourceNeedsEmoji("Hi :-) there"), true);
    assert.equal(sourceNeedsEmoji("# Plain heading"), false);
  });
});

describe("lazy marked extras", () => {
  it("leaves emoji and front matter inert until the libraries load", () => {
    const beforeEmoji = marked.parse("Hello :wink:", { async: false });
    assert.match(beforeEmoji, /:wink:/);
    assert.doesNotMatch(beforeEmoji, /😉/);

    const beforeFm = marked.parse("---\ntitle: Docs\n---\n\n# Hi", {
      async: false,
    });
    assert.doesNotMatch(beforeFm, /markdown-frontmatter/);
  });

  it("renders emoji and front matter after the lazy load", async () => {
    await ensureMarkedExtrasForSource("---\ntitle: Docs\n---\n\nHello :wink:");
    const emojiHtml = marked.parse("Hello :wink:", { async: false });
    assert.match(emojiHtml, /😉/);

    const fmHtml = marked.parse("---\ntitle: Docs\n---\n\n# Hi", {
      async: false,
    });
    assert.match(fmHtml, /markdown-frontmatter/);
    assert.match(fmHtml, /<th>title<\/th>/);
    assert.match(fmHtml, /<h1[^>]*>Hi<\/h1>/);
  });
});
