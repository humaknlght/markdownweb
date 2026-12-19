import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyBeforeDiffMarksToHighlightHtml,
  applyDiffMarksToHighlightHtml,
  correctedInsertRanges,
  diffWords,
  originalDeleteRanges,
} from "../../src/lib/text-diff.js";

/**
 * @param {string} text
 * @param {Array<{ start: number, end: number }>} ranges
 */
function slices(text, ranges) {
  return ranges.map((r) => text.slice(r.start, r.end));
}

/**
 * @param {string} before
 * @param {string} after
 */
function marks(before, after) {
  return {
    added: slices(after, correctedInsertRanges(before, after)),
    removed: slices(before, originalDeleteRanges(before, after)),
  };
}

describe("text-diff history cases", () => {
  it("marks only the replaced word on a shared line", () => {
    assert.deepEqual(marks("keep alpha keep", "keep beta keep"), {
      added: ["beta"],
      removed: ["alpha"],
    });
  });

  it("marks a punctuation-only change on the same word", () => {
    assert.deepEqual(
      marks(
        "list every date with its label;",
        "list every date with its label.",
      ),
      {
        added: ["label."],
        removed: ["label;"],
      },
    );
  });

  it("marks an inserted phrase without painting the rest of the line", () => {
    assert.deepEqual(
      marks("Release line key: Spring", "Release line key: Spring extra"),
      {
        added: [" extra"],
        removed: [],
      },
    );
  });

  it("marks a deleted phrase without painting the rest of the line", () => {
    assert.deepEqual(marks("keep this extra word", "keep this word"), {
      added: [],
      removed: ["extra "],
    });
  });

  it("marks an inserted line and leaves neighboring lines alone", () => {
    const before = "alpha\nbravo\ncharlie\n";
    const after = "alpha\nbravo\nEric is great\ncharlie\n";
    assert.deepEqual(marks(before, after), {
      added: ["Eric is great\n"],
      removed: [],
    });
  });

  it("marks a deleted line and leaves neighboring lines alone", () => {
    const before = "alpha\nbravo\ncharlie\n";
    const after = "alpha\ncharlie\n";
    assert.deepEqual(marks(before, after), {
      added: [],
      removed: ["bravo\n"],
    });
  });

  it("word-diffs each replaced line in a multi-line hunk", () => {
    const before = "one red fish\ntwo blue fish\n";
    const after = "one red fish\ntwo green fish\nthree blue fish\n";
    const result = marks(before, after);
    assert.deepEqual(result.removed, ["blue"]);
    assert.ok(result.added.includes("green"));
    assert.ok(result.added.some((part) => part.includes("three blue fish")));
    assert.equal(
      result.added.some((part) => part.includes("one red fish")),
      false,
    );
  });

  it("pairs an edited line correctly when a line is inserted above it", () => {
    assert.deepEqual(marks("baz qux\n", "new line\nbaz quux\n"), {
      added: ["new line\n", "quux"],
      removed: ["qux"],
    });
  });

  it("pairs an edited line correctly when a line is deleted above it", () => {
    assert.deepEqual(marks("foo bar\nbaz qux\n", "baz quux\n"), {
      added: ["quux"],
      removed: ["foo bar\n", "qux"],
    });
  });

  it("pairs edited lines around an inserted line in the middle", () => {
    const before = "# Title\n- keep alpha\n- keep bravo\n";
    const after = "# Title\n- keep ALPHA\nbrand new\n- keep BRAVO\n";
    assert.deepEqual(marks(before, after), {
      added: ["ALPHA", "brand new\n", "BRAVO"],
      removed: ["alpha", "bravo"],
    });
  });

  it("marks a fully rewritten line as one span instead of word fragments", () => {
    assert.deepEqual(marks("intro\nold words here\n", "intro\nfresh text\n"), {
      added: ["fresh text"],
      removed: ["old words here"],
    });
  });

  it("keeps unchanged wrapped-paragraph prefixes unmarked", () => {
    const before =
      "Release line key: 266 = Spring '27. Dates share a label, such as SB1. *R1 release; *R2 = Hybrid Feature Freeze.\n";
    const after =
      "Release line key: 266 = Spring '27. Dates share a label, such as SB1. **HFF** = Hybrid Feature Freeze.\n";
    const result = marks(before, after);
    assert.equal(
      result.added.some((part) => part.includes("Release line key")),
      false,
    );
    assert.equal(
      result.removed.some((part) => part.includes("Release line key")),
      false,
    );
    assert.ok(result.added.some((part) => part.includes("HFF")));
    assert.ok(
      result.removed.some(
        (part) => part.includes("R1") || part.includes("*R2"),
      ),
    );
  });

  it("treats identical documents as unmarked", () => {
    assert.deepEqual(marks("same\ntext\n", "same\ntext\n"), {
      added: [],
      removed: [],
    });
  });

  it("marks the whole after text when the before text is empty", () => {
    assert.deepEqual(marks("", "new file\n"), {
      added: ["new file\n"],
      removed: [],
    });
  });

  it("marks the whole before text when the after text is empty", () => {
    assert.deepEqual(marks("old file\n", ""), {
      added: [],
      removed: ["old file\n"],
    });
  });

  it("updates marks after a later edit on the after side", () => {
    const before = "alpha bravo charlie\n";
    const first = marks(before, "alpha BRAVO charlie\n");
    assert.deepEqual(first, { added: ["BRAVO"], removed: ["bravo"] });
    const edited = marks(before, "alpha BRAVO CHARLIE\n");
    assert.deepEqual(edited.removed, ["bravo", "charlie"]);
    assert.deepEqual(edited.added, ["BRAVO", "CHARLIE"]);
  });

  it("clears marks when an edit restores the before text", () => {
    const before = "alpha bravo\n";
    assert.deepEqual(marks(before, "alpha BRAVO\n").added, ["BRAVO"]);
    assert.deepEqual(marks(before, before), { added: [], removed: [] });
  });

  it("recomputes both sides after a later replacement and a restore", () => {
    const before = "keep alpha keep\n";
    const replaced = marks(before, "keep beta keep\n");
    assert.deepEqual(replaced, { added: ["beta"], removed: ["alpha"] });
    const extra = marks(before, "keep beta keep\nextra tip\n");
    assert.deepEqual(extra.removed, ["alpha"]);
    assert.ok(extra.added.includes("beta"));
    assert.ok(extra.added.some((part) => part.includes("extra tip")));
    assert.equal(
      extra.added.some((part) => part.includes("keep")),
      false,
    );
    assert.deepEqual(marks(before, before), { added: [], removed: [] });
  });

  it("does not mark shared words when only one token on the line changed", () => {
    const result = marks(
      "Dates share a label, such as SB1.",
      "Dates share a label, such as SB2.",
    );
    assert.deepEqual(result.removed, ["SB1."]);
    assert.deepEqual(result.added, ["SB2."]);
  });

  it("isolates a one-word edit in a large document", () => {
    const line = (i) => `row ${i} stays the same for this comparison`;
    const before = Array.from({ length: 400 }, (_, i) => line(i)).join("\n");
    const after = before.replace("row 200 stays", "row 200 changed");
    const result = marks(before, after);
    assert.deepEqual(result.removed, ["stays"]);
    assert.deepEqual(result.added, ["changed"]);
  });

  it("applyDiffMarksToHighlightHtml marks only the inserted word", () => {
    const html = applyDiffMarksToHighlightHtml(
      "keep beta keep",
      "keep alpha keep",
      "keep beta keep",
    );
    assert.equal(html, 'keep <mark class="ai-diff">beta</mark> keep');
  });

  it("applyDiffMarksToHighlightHtml leaves an unchanged wrapped prefix alone", () => {
    const before =
      "Release line key: 266 = Spring '27. Dates share a label, such as SB1. *R1 release; *R2 = Hybrid Feature Freeze.";
    const after =
      "Release line key: 266 = Spring '27. Dates share a label, such as SB1. **HFF** = Hybrid Feature Freeze.";
    const html = applyDiffMarksToHighlightHtml(after, before, after);
    assert.match(html, /Release line key/);
    assert.equal(
      html.includes('<mark class="ai-diff">Release line key'),
      false,
    );
    assert.match(html, /<mark class="ai-diff">/);
    assert.match(html, /HFF/);
  });

  it("applyBeforeDiffMarksToHighlightHtml marks only the deleted word", () => {
    const html = applyBeforeDiffMarksToHighlightHtml(
      "keep alpha keep",
      "keep alpha keep",
      "keep beta keep",
    );
    assert.equal(html, 'keep <mark class="ai-diff-del">alpha</mark> keep');
  });

  it("diffWords keeps equal surrounding text around a replacement", () => {
    const ops = diffWords("keep alpha keep", "keep beta keep");
    assert.deepEqual(
      ops.filter((op) => op.type === "equal").map((op) => op.value),
      ["keep", " ", " ", "keep"],
    );
  });
});
