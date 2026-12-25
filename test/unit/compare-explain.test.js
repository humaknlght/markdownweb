import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  buildCompareExplainPrompt,
  compareExplainAnswerIsGrounded,
  compareExplainAnswerSwapsVersions,
  compareExplainContext,
  compareExplainLabels,
  describeCompareChanges,
  formatCompareChanges,
  normalizeCompareExplainAnswer,
  truncateCompareExplainText,
} from "../../src/lib/compare-explain.js";

describe("compare explain helpers", () => {
  it("formatCompareChanges lists left-only and right-only hunks", () => {
    const text = formatCompareChanges(
      "# Title\n\nFirst version.\n",
      "# Title\n\nSecond version.\n",
    );
    assert.match(text, /Only on the left:/);
    assert.match(text, /First/);
    assert.match(text, /Only on the right:/);
    assert.match(text, /Second/);
  });

  it("formatCompareChanges is empty when the documents match", () => {
    assert.equal(formatCompareChanges("same\n", "same\n"), "");
  });

  it("buildCompareExplainPrompt marks identical documents", () => {
    const built = buildCompareExplainPrompt({
      leftText: "hello",
      rightText: "hello",
    });
    assert.equal(built.identical, true);
    assert.equal(built.prompt, "");
  });

  it("buildCompareExplainPrompt asks for a TLDR and written paragraphs", () => {
    const built = buildCompareExplainPrompt({
      leftText: "alpha",
      rightText: "beta",
      leftLabel: "Current document",
      rightLabel: "Compared version",
    });
    assert.equal(built.identical, false);
    assert.match(built.prompt, /TLDR/i);
    assert.match(built.prompt, /paragraphs/i);
    assert.match(built.prompt, /current document/i);
    assert.match(built.prompt, /compared version/i);
    assert.match(built.prompt, /previous version/i);
    assert.match(built.prompt, /latest version/i);
    assert.match(built.prompt, /do not swap previous and latest/i);
    assert.match(built.prompt, /alpha/);
    assert.match(built.prompt, /beta/);
    assert.ok(built.prompt.indexOf("beta") < built.prompt.indexOf("alpha"));
    assert.match(built.explanation, /^TLDR:/);
    assert.doesNotMatch(built.explanation, /These are the differences/);
    assert.doesNotMatch(built.prompt, /current document has "alpha"/);
  });

  it("describeCompareChanges writes a TLDR instead of a word-diff list", () => {
    const described = describeCompareChanges({
      leftText:
        "Intro.\n\nEric Perret is a software architect.\n\n2Release line\n\nEric 2\n",
      rightText: "Intro.\n\nRelease line\n",
      leftLabel: "Current document",
      rightLabel: "Compared version",
    });
    assert.equal(described.identical, false);
    assert.match(described.text, /^TLDR:/);
    assert.match(described.text, /Eric Perret is a software architect/);
    assert.match(described.text, /2Release line/);
    assert.match(described.text, /Eric 2/);
    assert.doesNotMatch(described.text, /These are the differences/);
    assert.equal(
      compareExplainAnswerIsGrounded(
        'The second document simply contains the word "Release". The first document provides a detailed biography of Eric Perret.',
        {
          leftText:
            "Intro.\n\nEric Perret is a software architect.\n\n2Release line\n\nEric 2\n",
          rightText: "Intro.\n\nRelease line\n",
        },
      ),
      true,
    );
    assert.equal(
      compareExplainAnswerIsGrounded(
        'These are the differences between the current document and the compared version:\n- The current document has "alpha"; the compared version has "beta".\n- The current document has "gamma"; the compared version has "delta".\n- The current document adds "epsilon".\n- The current document adds "zeta".',
        {
          leftText: "alpha",
          rightText: "beta",
        },
      ),
      false,
    );
  });

  it("describeCompareChanges summarizes the sample rewrite as prose", () => {
    const leftText = readFileSync(
      "skills/review-markdown/test/current.txt",
      "utf8",
    );
    const rightText = readFileSync(
      "skills/review-markdown/test/prev.txt",
      "utf8",
    );
    const described = describeCompareChanges({
      leftText,
      rightText,
      leftLabel: "Current document",
      rightLabel: "Compared version",
    });
    assert.equal(described.identical, false);
    assert.match(described.text, /^TLDR:/);
    assert.match(described.text, /rewrites \d+ passages/);
    assert.match(described.text, /crow|Maya|storm/i);
    assert.doesNotMatch(described.text, /These are the differences/);
    assert.doesNotMatch(described.text, /current document has "/);
    const built = buildCompareExplainPrompt({
      leftText,
      rightText,
      ...compareExplainContext("history"),
    });
    assert.match(built.prompt, /crow|Maya|seagull/i);
    assert.match(built.prompt, /previous version is the Compared version/i);
    assert.match(built.prompt, /latest version is the Current document/i);
    assert.doesNotMatch(built.prompt, /\[Diff truncated\]/);
    assert.ok(built.prompt.indexOf("seagull") < built.prompt.indexOf("crow"));
    assert.equal(
      compareExplainAnswerSwapsVersions(
        'TLDR: The revised version of the text shifts the tone from slightly whimsical and observational to more grounded and subtly melancholic.\n\nThe original uses more evocative language ("dramatic energy," "moody violet"). The revised version opts for a more muted and realistic tone ("faint, metallic scent," "bruised shade of violet"). Content-wise, some specific details are subtly altered, such as the crow being replaced by a seagull.',
        {
          leftText,
          rightText,
          ...compareExplainContext("history"),
        },
      ),
      true,
    );
    assert.equal(
      compareExplainAnswerIsGrounded(
        'TLDR: The revised version of the text shifts the tone from slightly whimsical and observational to more grounded and subtly melancholic.\n\nThe original uses more evocative language ("dramatic energy," "moody violet"). The revised version opts for a more muted and realistic tone ("faint, metallic scent," "bruised shade of violet"). Content-wise, some specific details are subtly altered, such as the crow being replaced by a seagull.',
        {
          leftText,
          rightText,
          ...compareExplainContext("history"),
        },
      ),
      false,
    );
    assert.equal(
      compareExplainAnswerIsGrounded(
        "TLDR: The latest current document rewrites the previous pier scene as a comic episode.\n\nThe previous version has a seagull and a metallic scent of rain. The current document replaces that with a smug crow and dramatic storm energy.",
        {
          leftText,
          rightText,
          ...compareExplainContext("history"),
        },
      ),
      true,
    );
  });

  it("normalizeCompareExplainAnswer adds a missing TLDR line", () => {
    assert.equal(
      normalizeCompareExplainAnswer(
        "The current document is a comic rewrite of the pier scene.",
        "TLDR: The current document rewrites 6 passages.\n\nMore detail.",
      ),
      "TLDR: The current document rewrites 6 passages.\n\nThe current document is a comic rewrite of the pier scene.",
    );
  });

  it("truncateCompareExplainText keeps short input and clips long input", () => {
    assert.deepEqual(truncateCompareExplainText("short", 200), {
      text: "short",
      truncated: false,
    });
    const clipped = truncateCompareExplainText("word ".repeat(80), 200);
    assert.equal(clipped.truncated, true);
    assert.match(clipped.text, /\[Diff truncated\]$/);
    assert.ok(clipped.text.length < 240);
  });

  it("compareExplainLabels covers history and proofread panes", () => {
    assert.deepEqual(compareExplainLabels("history"), {
      leftLabel: "Current document",
      rightLabel: "Compared version",
    });
    assert.deepEqual(compareExplainLabels("proofread"), {
      leftLabel: "Original",
      rightLabel: "Suggested corrections",
    });
    assert.equal(compareExplainContext("history").earlierSide, "right");
    assert.equal(compareExplainContext("proofread").earlierSide, "left");
  });

  it("buildCompareExplainPrompt keeps proofread original on the earlier side", () => {
    const built = buildCompareExplainPrompt({
      leftText: "Fix teh typo here.",
      rightText: "Fix the typo here.",
      ...compareExplainContext("proofread"),
    });
    assert.match(
      built.prompt,
      /earlier text is the Original on the left pane/i,
    );
    assert.match(
      built.prompt,
      /later text is the Suggested corrections on the right pane/i,
    );
    assert.ok(built.prompt.indexOf("teh") < built.prompt.indexOf("the typo"));
  });
});
