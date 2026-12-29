import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";
import {
  forgetPreviewSections,
  paintPreviewSections,
} from "../../src/app/preview-sections.js";
import { createIncrementalRenderer } from "../../src/markdown/incremental.js";
import { marked, parseMarkdown, window } from "../helpers/render.js";

parseMarkdown("");

const make = (sectionSize = 400) =>
  createIncrementalRenderer({ marked, sanitize: (h) => h, sectionSize });
const html = (p) =>
  p.inner
    ? p.html.replace("<ol>\n", `<ol>\n${p.inner.map(html).join("")}`)
    : p.html;
const join = (r) => [...r.sections, ...r.footer].map(html).join("");

const chapter = (i) =>
  [
    `## Chapter ${i} {#c${i}}`,
    `Some *text* about HTML in chapter ${i} with a [shared link][ref] and a note[^n${i}].[^all] MARK${i} :tada:`,
    `- item ${i}\n- [x] done ${i}\n\n  second paragraph`,
    i % 3 ? "> quoted\n> lines" : "> [!NOTE]\n> alert body",
    `| a | \`b|c\` |\n| --- | --- |\n| ${i} | two |`,
    i % 4 ? "```js\nconst x = 1;\n\nconst y = 2;\n```" : "---",
    `Term ${i}\n: Definition ${i}[^all]`,
    `Press <kbd>K</kbd><br>now ==mark== H~2~O`,
    `[^n${i}]: Note body ${i}.`,
  ].join("\n\n");
const body = Array.from({ length: 24 }, (_, i) => chapter(i)).join("\n\n");
const DOC = `---\ntitle: Doc\n---\n\n# Title\n\n*[HTML]: Hyper Text\n\n${body}\n\n[ref]: https://example.com\n\n[^all]: Shared note.\n`;

/** Apply an edit, check it matches a whole parse, and report if it was partial. */
function edit(renderer, source, next) {
  const result = renderer.render(next);
  assert.ok(result, "document can be split");
  assert.equal(join(result), parseMarkdown(next));
  assert.notEqual(source, next);
  return !result.full;
}

describe("incremental rendering", () => {
  let r;
  beforeEach(() => {
    r = make();
    assert.equal(join(r.render(DOC)), parseMarkdown(DOC));
  });

  it("re-renders only nearby sections for local edits", () => {
    const before = r.render(DOC).sections;
    assert.ok(before.length > 8);
    const after = r.render(DOC.replace("MARK12", "changed")).sections;
    const fresh = after.filter((s) => !before.includes(s));
    assert.ok(fresh.length > 0 && fresh.length <= 4);
    let line = 0;
    for (const s of after) {
      assert.equal(s.base, line);
      line += s.lines;
    }
  });

  it("keeps footnotes, links, and abbreviations from elsewhere", () => {
    for (const [from, to] of [
      ["MARK0", "first"],
      ["MARK23", "last"],
      ["MARK7", "[ref] HTML\n\n## New\n\nmore"],
      ["Note body 10.", "Edited body."],
      ["Shared note.", "Edited shared note."],
      ["\n\n---\n\n", "\n\nInserted\n\n---\n\n"],
      ["title: Doc", "title: Other"],
    ]) {
      r.render(DOC);
      assert.ok(DOC.includes(from), from);
      assert.equal(edit(r, DOC, DOC.replace(from, to)), true, from);
    }
  });

  it("redoes only the endnotes that changed", () => {
    const [before] = r.render(DOC).footer;
    const [after] = r.render(DOC.replace("Note body 10.", "Edited.")).footer;
    assert.ok(before.inner.length > 2);
    assert.equal(
      after.inner.filter((c) => !before.inner.includes(c)).length,
      1,
    );
  });

  it("falls back to a whole parse when an edit reaches further", () => {
    for (const [from, to] of [
      ["MARK9", "MARK9[^new]"],
      ["[^n9].[^all]", "[^all]"],
      ["[^n9].[^all]", "[^all][^n9]"],
      ["*[HTML]: Hyper Text", "*[HTML]: Other"],
      ["[ref]: https://example.com", "[ref]: https://example.org"],
      ["[^n9]: Note body 9.", ""],
      ["title: Doc\n---", "title: Doc\n"],
      ["# Title", "```\n# Title"],
    ]) {
      r.render(DOC);
      assert.equal(edit(r, DOC, DOC.replace(from, to)), false, from);
    }
  });

  it("stays partial when marked drops repeated link definitions", () => {
    class DroppingLexer extends marked.Lexer {
      constructor(options) {
        super(options);
        this.tokenizer = Object.create(this.tokenizer);
        this.tokenizer.def = function (src) {
          const token = marked.Tokenizer.prototype.def.call(this, src);
          // Marked 18.1 consumes the source and keeps no token.
          if (token && this.lexer.tokens.links[token.tag]) token.drop = true;
          return token;
        };
        this.tokens.push = (t) =>
          t.drop ? 0 : Array.prototype.push.call(this.tokens, t);
      }
    }
    const old = createIncrementalRenderer({
      marked: Object.assign(Object.create(marked), {
        Lexer: DroppingLexer,
        defaults: marked.defaults,
      }),
      sanitize: (h) => h,
      sectionSize: 400,
    });
    old.render(DOC);
    assert.equal(edit(old, DOC, DOC.replace("MARK23", "[ref]")), true);
  });

  it("keeps source line numbers through repeated edits", () => {
    const real = marked.defaults.hooks;
    const hooks = Object.create(real);
    hooks.processAllTokens = (tokens) => {
      let line = 1;
      for (const t of tokens) {
        t._sourceLine = line;
        line += t.raw.split("\n").length - 1;
      }
      return real.processAllTokens(tokens);
    };
    class NumberedParser extends marked.Parser {
      parse(tokens) {
        return tokens
          .map((t) => {
            const html = super.parse([t]);
            return t._sourceLine && html
              ? html.replace(
                  /^<(\w+)/,
                  `<$1 data-source-line="${t._sourceLine}"`,
                )
              : html;
          })
          .join("");
      }
    }
    const numbered = createIncrementalRenderer({
      marked: Object.assign(Object.create(marked), {
        Parser: NumberedParser,
        defaults: { ...marked.defaults, hooks },
      }),
      sanitize: (h) => h,
      sectionSize: 300,
    });
    const root = window.document.createElement("article");
    forgetPreviewSections();
    let src = DOC;
    for (const [from, to] of [
      ["", ""],
      ["MARK2", "a\n\nb\n\nc"],
      ["MARK15", "d\n\ne"],
      ["MARK9", "f\n\ng"],
      ["MARK20", `h\n\n${"word ".repeat(60)}\n\ni`],
    ]) {
      if (from) src = src.replace(from, to);
      const result = numbered.render(src);
      if (from) assert.equal(result.full, false, from);
      paintPreviewSections(root, result);
      const lines = src.split("\n");
      for (const h of root.querySelectorAll("h2[id]")) {
        const chapterNo = h.id.slice(1);
        assert.equal(
          Number(h.getAttribute("data-source-line")),
          lines.indexOf(`## Chapter ${chapterNo} {#c${chapterNo}}`) + 1,
        );
      }
    }
  });

  it("does not split documents with open raw HTML", () => {
    const open = `${body}\n\n<div>\n\nx\n\n</div>`;
    assert.equal(r.render(open), null);
    assert.equal(r.takeUnsplit(), parseMarkdown(open));
    assert.equal(make().render(body.replaceAll("\n", "\r\n")), null);
    assert.equal(make().render(`a <b><div>x</div></b>\n\n${body}`), null);
  });

  it("matches a whole parse over many random edits", () => {
    const guide = readFileSync(
      new URL("../../GUIDE.md", import.meta.url),
      "utf8",
    );
    const snippets = [
      "x",
      " ",
      "\n",
      "\n\n",
      "```\n",
      "# ",
      "- ",
      "1. ",
      "> ",
      "    ",
      ": d\n",
      "|",
      "`",
      "*",
      "[",
      "]",
      "---\n",
      "[^n3]",
      "[ref]",
      "Term\n: Def\n\n",
    ];
    let seed = 7;
    const rnd = (n) => {
      seed = (seed * 16807) % 2147483647;
      return seed % n;
    };
    for (const start of [DOC, guide]) {
      const renderer = make(300);
      let partials = 0;
      let src = start;
      assert.ok(renderer.render(src));
      for (let k = 0; k < 120; k++) {
        let at = rnd(src.length);
        if (rnd(2)) at = src.indexOf("\n\n", at) + 2;
        const next =
          rnd(4) === 0
            ? src.slice(0, at) + src.slice(at + 1 + rnd(12))
            : src.slice(0, at) + snippets[rnd(snippets.length)] + src.slice(at);
        if (next === src) continue;
        if (!renderer.render(next)) {
          // The edit broke a raw HTML pair; only whole parses apply now.
          assert.equal(renderer.takeUnsplit(), parseMarkdown(next));
          renderer.render(src);
          continue;
        }
        if (edit(renderer, src, next)) {
          partials++;
          src = next;
        } else renderer.render(src);
      }
      assert.ok(partials > 40, `only ${partials} partial renders`);
    }
  });

  it("limits reuse to nearby sources", () => {
    assert.equal(r.canReuse(`${DOC}more`), true);
    assert.equal(r.canReuse("z".repeat(DOC.length)), false);
    r.reset();
    assert.equal(r.canReuse(DOC), false);
  });
});

describe("paintPreviewSections", () => {
  const part = (text, base = 0, lines = 2) => ({
    html: `<p data-source-line="${base + 1}" data-source-line-end="${base + 2}">${text}</p>\n`,
    base,
    lines,
  });
  const paint = (root, sections, footer = []) =>
    paintPreviewSections(root, { sections, footer });
  let root;
  beforeEach(() => {
    root = window.document.createElement("article");
    forgetPreviewSections();
  });
  const seen = () =>
    [...root.children].map(
      (p) => `${p.textContent}@${p.getAttribute("data-source-line")}`,
    );

  it("keeps untouched sections and shifts their source lines", () => {
    const [a, b, c] = [part("a"), part("b", 2), part("c", 4)];
    const foot = { html: "<hr>", base: 0, lines: 0 };
    paint(root, [a, b, c], [foot]);
    assert.deepEqual(seen(), ["a@1", "b@3", "c@5", "@null"]);
    const [pa, , pc, hr] = root.children;

    paint(root, [a, part("B", 2, 4), part("x", 6), c], [foot]);
    assert.deepEqual(seen(), ["a@1", "B@3", "x@7", "c@9", "@null"]);
    assert.equal(root.children[0], pa);
    assert.equal(root.children[3], pc);
    assert.equal(root.children[4], hr);
    assert.equal(pc.getAttribute("data-source-line-end"), "10");
  });

  it("handles empty sections and edits at the end", () => {
    const empty = { html: "", base: 0, lines: 0 };
    const a = part("a");
    paint(root, [a, part("b"), empty]);
    paint(root, [a, part("c"), empty]);
    paint(root, [a, empty]);
    paint(root, [a, empty, part("d")]);
    assert.deepEqual(seen(), ["a@1", "d@3"]);
  });

  it("updates endnotes inside the same list", () => {
    const notes = (texts) =>
      texts.map((t) => ({ html: `<li>${t}</li>\n`, base: 0, lines: 0 }));
    const shell = (inner) => [
      {
        html: "<section>\n<hr>\n<ol>\n\n</ol>\n</section>",
        inner,
        base: 0,
        lines: 0,
      },
    ];
    const [x, y, z] = notes(["x", "y", "z"]);
    const a = part("a");
    paint(root, [a, part("b")], shell([x, y, z]));
    const list = root.querySelector("ol");
    const first = list.firstElementChild;
    paint(root, [part("A"), part("b")], shell([x, ...notes(["Y"]), z]));
    assert.equal(root.querySelector("ol"), list);
    assert.equal(list.firstElementChild, first);
    assert.equal(root.textContent.replace(/\n/g, ""), "AbxYz");
    paint(root, [a], shell([x, z]));
    assert.equal(root.textContent.replace(/\n/g, ""), "axz");
    paint(root, [a]);
    assert.equal(root.textContent.trim(), "a");
  });

  it("rebuilds when something else replaced the content", () => {
    const sections = [part("a"), part("b", 1)];
    paint(root, sections);
    root.innerHTML = "";
    paint(root, sections);
    assert.deepEqual(seen(), ["a@1", "b@3"]);
    root.replaceChildren(
      ...[1, 2, 3, 4].map(() => window.document.createElement("i")),
    );
    paint(root, sections);
    assert.deepEqual(seen(), ["a@1", "b@3"]);
  });
});
