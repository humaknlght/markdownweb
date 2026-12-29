import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseMarkdown, renderMarkdownHtml } from "../helpers/render.js";

describe("arrowExtension", () => {
  it("renders -> as → and <- as ←", () => {
    const html = renderMarkdownHtml("Go -> there and <- back\n");
    assert.match(html, /Go → there and ← back/);
    assert.doesNotMatch(html, /-&gt;/);
    assert.doesNotMatch(html, /&lt;-/);
  });

  it("converts arrows with no surrounding spaces", () => {
    const html = renderMarkdownHtml("x->y and y<-x\n");
    assert.match(html, /x→y and y←x/);
  });

  it("leaves longer ASCII arrows as typed", () => {
    const html = renderMarkdownHtml("A --> B <-- C <-> D\n");
    assert.match(html, /A --&gt; B &lt;-- C &lt;-&gt; D/);
    assert.doesNotMatch(html, /[→←]/);
  });

  it("does not convert arrows in code spans or fences", () => {
    const html = renderMarkdownHtml("`->` and `<-`\n\n```\n-> <-\n```\n");
    assert.match(html, /<code>-&gt;<\/code>/);
    assert.match(html, /<code>&lt;-<\/code>/);
    assert.match(html, /<pre><code>-&gt; &lt;-\n<\/code><\/pre>/);
    assert.doesNotMatch(html, /[→←]/);
  });

  it("does not convert arrows in mermaid fences", () => {
    const html = renderMarkdownHtml("```mermaid\nA --> B\nA -> C\n```\n");
    assert.match(html, /A --&gt; B/);
    assert.match(html, /A -&gt; C/);
    assert.doesNotMatch(html, /[→←]/);
  });

  it("leaves HTML comments and block HTML unchanged", () => {
    const comments = parseMarkdown("text <!-- a -> b --> more\n");
    assert.match(comments, /<!-- a -> b -->/);
    assert.doesNotMatch(comments, /[→←]/);

    const block = parseMarkdown("<div>-> x <-</div>\n");
    assert.match(block, /<div>-> x <-<\/div>/);
    assert.doesNotMatch(renderMarkdownHtml("<div>-> x <-</div>\n"), /[→←]/);
  });

  it("does not convert arrows inside autolinked URLs", () => {
    const html = renderMarkdownHtml("http://example.com/a->b\n");
    assert.match(html, /href="http:\/\/example.com\/a-%3Eb"/);
    assert.match(html, />http:\/\/example.com\/a-&gt;b</);
    assert.doesNotMatch(html, /→/);
  });

  it("still converts emoji hearts next to left arrows", () => {
    const html = renderMarkdownHtml("x <3 y and <- z\n");
    assert.match(html, /❤️|❤/);
    assert.match(html, /← z/);
  });
});
