import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import {
  alignSpeechWordTimes,
  chunkSpeechText,
  chunkSpeechTextWithHeadings,
  isEnglishVoice,
  isFileExtensionPeriod,
  isHighQualityVoice,
  listVoices,
  originalSpeechOffset,
  SPEECH_CHUNK_MAX,
  speakableSpeechText,
  speechEnergyBounds,
  speechOnsetTimes,
  speechSentenceStart,
  speechWordAt,
  speechWordAtTime,
  speechWordRanges,
  voiceQualityScore,
  wordEndOffset,
} from "../../src/lib/speech-text.js";
import {
  clearEmbeds,
  collapseDataUris,
  collapseDataUrisPreservingSelection,
  collapsedEmbedUriTouched,
  expandEmbeds,
  findCollapsedEmbeds,
  formatEmbedMarkdown,
  rememberEmbed,
} from "../../src/markdown/embeds.js";
import hljsMermaid from "../../src/markdown/hljs-mermaid.js";
import {
  canonicalHljsLang,
  clampSplit,
  collectEditorLanguages,
  collectFenceLanguages,
  escapeHtml,
  formatRelativeTime,
  highlightEditorMarkdown,
  highlightFrontmatterYaml,
  joinFsPath,
  parentPathOf,
  parseDraftMirror,
  rehighlightEditorMarkdownFences,
  SPLIT_MAX,
  SPLIT_MIN,
  titleFromMarkdown,
  wrapHighlightedLines,
} from "../../src/markdown/markdown-utils.js";

/** Recover plaintext from highlight.js HTML for overlay alignment asserts. */
function plaintextFromHighlight(html) {
  const { document } = new JSDOM("<!DOCTYPE html><body></body>").window;
  document.body.innerHTML = html;
  return document.body.textContent;
}

describe("speech-text", () => {
  it("chunks long text at sentence boundaries under the max", () => {
    const text = `${"A".repeat(50)}. ${"B".repeat(50)}! ${"C".repeat(200)}`;
    const chunks = chunkSpeechText(text);
    assert.ok(chunks.length >= 2);
    for (const chunk of chunks) {
      assert.ok(chunk.text.length <= SPEECH_CHUNK_MAX);
      assert.equal(
        text.slice(chunk.start, chunk.start + chunk.text.length),
        chunk.text,
      );
    }
  });

  it("returns [] for empty input", () => {
    assert.deepEqual(chunkSpeechText("   "), []);
  });

  it("does not treat filename dots as sentence ends when chunking", () => {
    const text = `${"A".repeat(100)} see src/app/speech/phonon.js ${"B".repeat(100)}`;
    const chunks = chunkSpeechText(text);
    assert.equal(
      chunks.some((c) => /phonon\.$/.test(c.text) || /^js\b/.test(c.text)),
      false,
    );
    assert.ok(chunks.some((c) => c.text.includes("phonon.js")));
    assert.equal(isFileExtensionPeriod("phonon.js", 6), true);
    assert.equal(isFileExtensionPeriod("Done. Next", 4), false);
    assert.equal(isFileExtensionPeriod("pi is 3.14 here", 8), false);
  });

  it("rewrites filename dots for TTS without changing real sentences", () => {
    assert.equal(
      speakableSpeechText("Open phonon.js now."),
      "Open phonon dot js now.",
    );
    assert.equal(
      speakableSpeechText("See foo.min.js and Done. Next"),
      "See foo dot min dot js and Done. Next",
    );
    assert.equal(
      speakableSpeechText("Value is 3.14 exactly."),
      "Value is 3.14 exactly.",
    );
    assert.equal(
      speakableSpeechText("Phonon test", { endSentence: true }),
      "Phonon test.",
    );
    assert.equal(
      speakableSpeechText("Already done.", { endSentence: true }),
      "Already done.",
    );
    assert.equal(
      speakableSpeechText("phonon.js", { endSentence: true }),
      "phonon dot js.",
    );
  });

  it("maps rewritten TTS indexes back onto the original preview text", () => {
    assert.equal(originalSpeechOffset("Hello world", 6), 6);
    assert.equal(
      originalSpeechOffset("Phonon test", 0, { endSentence: true }),
      0,
    );
    assert.equal(
      originalSpeechOffset("Phonon test", 7, { endSentence: true }),
      7,
    );
    const spoken = speakableSpeechText("Open phonon.js now.");
    const jsAt = spoken.indexOf("js");
    assert.equal(originalSpeechOffset("Open phonon.js now.", jsAt), 12);
    assert.equal("Open phonon.js now."[12], "j");
    const compound = "See foo.min.js now";
    const compoundSpoken = speakableSpeechText(compound);
    assert.equal(
      originalSpeechOffset(compound, compoundSpoken.indexOf("js")),
      compound.indexOf("js"),
    );
  });

  it("finds spoken word ranges for engines without boundary events", () => {
    assert.deepEqual(speechWordRanges("Hello from Phonon."), [
      { start: 0, end: 5 },
      { start: 6, end: 10 },
      { start: 11, end: 18 },
    ]);
    assert.deepEqual(speechWordAt("Hello from Phonon.", 7), {
      start: 6,
      end: 10,
    });
    assert.deepEqual(speechWordAt("Hello from Phonon.", 5), {
      start: 6,
      end: 10,
    });
  });

  it("aligns word times to voiced audio and ignores trailing silence", () => {
    const sampleRate = 1000;
    const pcm = new Float32Array(1600);
    // 140ms silence, two 200ms tones, then trailing silence.
    for (let i = 140; i < 340; i += 1) pcm[i] = 0.4;
    for (let i = 400; i < 600; i += 1) pcm[i] = 0.4;
    const bounds = speechEnergyBounds(pcm, sampleRate);
    assert.ok(bounds.start >= 0.12 && bounds.start <= 0.16);
    assert.ok(bounds.end >= 0.58 && bounds.end <= 0.64);
    const words = speechWordRanges("Timing check");
    const timings = alignSpeechWordTimes(words, pcm, sampleRate);
    assert.equal(timings.length, 2);
    assert.ok(timings[0].startTime < 0.2);
    assert.ok(timings[1].startTime >= 0.3 && timings[1].startTime < 0.55);
    assert.ok(timings[1].endTime < 0.8);
    assert.equal(speechWordAtTime(timings, 0.2)?.start, words[0].start);
    assert.equal(speechWordAtTime(timings, 0.5)?.start, words[1].start);
    assert.ok(speechOnsetTimes(pcm, sampleRate).length >= 2);
  });

  it("holds the current word through an internal pause", () => {
    const sampleRate = 1000;
    const pcm = new Float32Array(1600);
    for (let i = 200; i < 500; i += 1) pcm[i] = 0.4;
    for (let i = 900; i < 1200; i += 1) pcm[i] = 0.4;
    const words = speechWordRanges("Hello there");
    const timings = alignSpeechWordTimes(words, pcm, sampleRate);
    assert.equal(timings.length, 2);
    assert.ok(timings[1].startTime >= 0.85);
    assert.equal(speechWordAtTime(timings, 0.7)?.start, words[0].start);
    assert.equal(speechWordAtTime(timings, 1.0)?.start, words[1].start);
  });

  it("starts the next GUIDE clause after the matching pause", () => {
    const sampleRate = 1000;
    const pcm = new Float32Array(2200);
    for (let i = 100; i < 700; i += 1) pcm[i] = 0.4;
    for (let i = 1100; i < 1800; i += 1) pcm[i] = 0.4;
    const text = "Hello there. Next clause.";
    const words = speechWordRanges(text);
    const timings = alignSpeechWordTimes(words, pcm, sampleRate, text);
    assert.equal(timings.length, 4);
    assert.ok(timings[1].endTime <= 0.75);
    assert.ok(timings[2].startTime >= 1.05);
    assert.equal(speechWordAtTime(timings, 0.9)?.start, words[1].start);
    assert.equal(speechWordAtTime(timings, 1.2)?.start, words[2].start);
  });

  it("holds GUIDE words through a parenthetical pause", () => {
    const sampleRate = 1000;
    const pcm = new Float32Array(3600);
    for (let i = 50; i < 1700; i += 1) pcm[i] = 0.4;
    for (let i = 2030; i < 3500; i += 1) pcm[i] = 0.4;
    const text =
      "Open the app in your browser (or install it as a Progressive Web App).";
    const words = speechWordRanges(text);
    const timings = alignSpeechWordTimes(words, pcm, sampleRate, text);
    const install = words.find(
      (word) => text.slice(word.start, word.end) === "install",
    );
    const before = words.find(
      (word) => text.slice(word.start, word.end) === "(or",
    );
    assert.ok(install && before);
    const installTiming = timings.find(
      (timing) => timing.start === install.start,
    );
    assert.ok(installTiming.startTime >= 2.0);
    assert.equal(speechWordAtTime(timings, 1.86)?.start, before.start);
    assert.equal(speechWordAtTime(timings, 2.1)?.start, install.start);
  });

  it("gives dates and symbols the time they take to say", () => {
    const sampleRate = 1000;
    const pcm = new Float32Array(4000).fill(0.4);
    const text = "Starts 2026-10-26 today";
    const words = speechWordRanges(text);
    const timings = alignSpeechWordTimes(words, pcm, sampleRate, text);
    // By character count the date would be over by 3s; spoken, it is not.
    assert.equal(speechWordAtTime(timings, 3.3)?.start, words[1].start);
    assert.equal(speechWordAtTime(timings, 3.8)?.start, words[2].start);
  });

  it("finds the start of the sentence or line being read", () => {
    const text = "Open phonon.js now. Then (read it.) Done\nNext line";
    assert.equal(speechSentenceStart(text, -1), 0);
    assert.equal(speechSentenceStart(text, text.indexOf("now")), 0);
    assert.equal(
      speechSentenceStart(text, text.indexOf("read")),
      text.indexOf("Then"),
    );
    assert.equal(
      speechSentenceStart(text, text.indexOf("line")),
      text.indexOf("Next"),
    );
  });

  it("keeps headings as their own chunks so TTS can pause after them", () => {
    const text = "Phonon test\nHello from Phonon. Next sentence.";
    const headingEnd = "Phonon test".length;
    const chunks = chunkSpeechTextWithHeadings(text, [
      { start: 0, end: headingEnd },
    ]);
    assert.equal(chunks[0].text, "Phonon test");
    assert.equal(chunks[0].endSentence, true);
    assert.ok(chunks[1].text.startsWith("Hello from Phonon"));
    assert.equal(chunks[1].endSentence, undefined);
  });

  it("scores Siri/Google high and novelty voices low", () => {
    assert.ok(
      voiceQualityScore({ name: "Phonon 31M", localService: true }) >= 110,
    );
    assert.ok(
      voiceQualityScore({ name: "Samantha (Siri)", localService: true }) >= 100,
    );
    assert.ok(
      voiceQualityScore({ name: "Google US English", localService: false }) >=
        60,
    );
    assert.ok(voiceQualityScore({ name: "Fred", localService: true }) < 0);
    assert.equal(isEnglishVoice({ lang: "en-US" }), true);
    assert.equal(isEnglishVoice({ lang: "fr-FR" }), false);
    assert.equal(
      isHighQualityVoice({ name: "Zarvox", lang: "en-US", localService: true }),
      false,
    );
  });

  it("dedupes voices preferring local copies", () => {
    const voices = listVoices([
      {
        name: "Samantha",
        lang: "en-US",
        localService: false,
        voiceURI: "cloud",
      },
      {
        name: "Samantha",
        lang: "en-US",
        localService: true,
        voiceURI: "local",
      },
      { name: "Fred", lang: "en-US", localService: true, voiceURI: "fred" },
    ]);
    assert.equal(voices.length, 1);
    assert.equal(voices[0].voiceURI, "local");
  });

  it("lists local voices ahead of higher-scored cloud voices", () => {
    const voices = listVoices([
      {
        name: "Google US English",
        lang: "en-US",
        localService: false,
        voiceURI: "google",
      },
      {
        name: "Samantha",
        lang: "en-US",
        localService: true,
        voiceURI: "samantha",
      },
    ]);
    assert.equal(voices.length, 2);
    assert.equal(voices[0].voiceURI, "samantha");
    assert.equal(voices[1].voiceURI, "google");
  });

  it("computes word end offsets", () => {
    assert.equal(wordEndOffset("hello world", 0, 5), 5);
    assert.equal(wordEndOffset("hello world", 6, 0), 11);
  });
});

describe("markdown-utils", () => {
  it("escapes HTML", () => {
    assert.equal(escapeHtml(`<a & "'>`), "&lt;a &amp; &quot;&#39;&gt;");
  });

  it("normalizes highlight.js language names", () => {
    assert.equal(canonicalHljsLang("js"), "javascript");
    assert.equal(canonicalHljsLang("c++"), "cpp");
    assert.equal(canonicalHljsLang("C#"), "csharp");
    assert.equal(canonicalHljsLang("html"), "xml");
    assert.equal(canonicalHljsLang("plaintext"), "");
    assert.equal(canonicalHljsLang("../evil"), "");
  });

  it("collects fence languages and skips mermaid by default", () => {
    const langs = collectFenceLanguages(
      "```js\nx\n```\n\n```mermaid\ngraph\n```\n\n~~~python\ny\n~~~",
    );
    assert.deepEqual(langs, ["js", "python"]);
    assert.deepEqual(
      collectFenceLanguages("```js\nx\n```\n\n```mermaid\ngraph\n```", {
        includeMermaid: true,
      }),
      ["js", "mermaid"],
    );
  });

  it("does not fetch a yaml grammar just for front matter", () => {
    assert.deepEqual(
      collectEditorLanguages("---\ntitle: Hi\n---\n\n# Body"),
      [],
    );
    assert.deepEqual(
      collectEditorLanguages("---\nx: 1\n---\n\n```js\n1\n```"),
      ["js"],
    );
    assert.deepEqual(
      collectEditorLanguages("# No front matter\n```py\n1\n```"),
      ["py"],
    );
    assert.deepEqual(
      collectEditorLanguages("```mermaid\nflowchart LR\n  A-->B\n```"),
      ["mermaid"],
    );
  });

  it("highlights front matter YAML with whole-value string tokens", () => {
    const html = highlightFrontmatterYaml(
      "title: My First Post\nname_name: Jane Doe\ndraft: false\ndate: 2026-10-05\n",
    );
    assert.match(html, /class="hljs-attr">title</);
    assert.match(html, /class="hljs-string">My First Post</);
    assert.match(html, /class="hljs-attr">name_name</);
    assert.match(html, /class="hljs-string">Jane Doe</);
    assert.match(html, /class="hljs-literal">false</);
    assert.match(html, /class="hljs-number">2026-10-05</);
    assert.doesNotMatch(html, /hljs-emphasis/);
    assert.doesNotMatch(html, /class="hljs-string">My</);
  });

  it("highlights YAML front matter separately from the markdown body", () => {
    const langs = new Set(["markdown"]);
    const hljs = {
      getLanguage: (name) => langs.has(name),
      highlight(text, { language }) {
        return {
          value: `<span class="lang-${language}">${escapeHtml(text)}</span>`,
        };
      },
    };
    const source = [
      "---",
      "title: My First Post",
      "tags:",
      "  - markdown",
      "author:",
      "  name_name: Jane Doe",
      "---",
      "",
      "# My First Post",
      "This is the actual content of the file.",
      "",
    ].join("\n");
    const html = highlightEditorMarkdown(source, hljs);
    assert.match(html, /class="hljs-meta"/);
    assert.match(html, /class="md-frontmatter"/);
    assert.match(html, /class="hljs-string">My First Post</);
    assert.match(html, /class="hljs-attr">name_name</);
    assert.match(html, /lang-markdown/);
    // YAML must not be fed to the markdown grammar (lists / emphasis).
    assert.doesNotMatch(html, /hljs-emphasis/);
    assert.doesNotMatch(html, /lang-markdown">[^<]*name_name/);
    assert.equal(plaintextFromHighlight(html), source);
  });

  it("highlights mermaid fences with a registered grammar", () => {
    const langs = new Set(["markdown", "mermaid"]);
    const hljs = {
      getLanguage: (name) => langs.has(name),
      highlight(text, { language }) {
        return {
          value: `<span class="lang-${language}">${escapeHtml(text)}</span>`,
        };
      },
    };
    const source = "# Hi\n\n```mermaid\nflowchart LR\n  A-->B\n```\n\nDone.";
    const html = highlightEditorMarkdown(source, hljs);
    assert.match(html, /lang-markdown/);
    assert.match(html, /lang-mermaid/);
    assert.match(html, /flowchart LR/);
    assert.match(html, /class="hljs-code"/);
    // Overlay text must stay aligned with the textarea source.
    assert.equal(plaintextFromHighlight(html), source);
  });

  it("rehighlights only fences whose grammar just loaded", () => {
    const langs = new Set(["markdown"]);
    const hljs = {
      getLanguage: (name) => langs.has(name),
      highlight(text, { language }) {
        return {
          value: `<span class="lang-${language}">${escapeHtml(text)}</span>`,
        };
      },
    };
    const source = "# Hi\n\n```javascript\nconst x = 1;\n```\n\nDone.";
    const first = highlightEditorMarkdown(source, hljs);
    assert.match(first, /hljs-code/);
    assert.doesNotMatch(first, /lang-javascript/);
    langs.add("javascript");
    const patched = rehighlightEditorMarkdownFences(source, hljs, [
      "javascript",
    ]);
    assert.match(patched, /lang-javascript/);
    assert.match(patched, /lang-markdown/);
    assert.equal(plaintextFromHighlight(patched), source);
  });

  it("falls back to plain code spans for unknown fence languages", () => {
    const hljs = {
      getLanguage: (name) => name === "markdown",
      highlight(text, { language }) {
        return {
          value: `<span class="lang-${language}">${escapeHtml(text)}</span>`,
        };
      },
    };
    const html = highlightEditorMarkdown("```nosuchlang\nx\n```", hljs);
    assert.match(html, /hljs-code/);
    assert.doesNotMatch(html, /lang-nosuchlang/);
  });

  it("exports a mermaid highlight.js grammar", () => {
    const grammar = hljsMermaid({
      COMMENT: (begin, end) => ({ className: "comment", begin, end }),
    });
    assert.equal(grammar.name, "Mermaid");
    assert.deepEqual(grammar.aliases, ["mermaid"]);
    assert.ok(grammar.contains.length > 0);
  });

  it("wraps highlighted lines and reopens spans", () => {
    const html = wrapHighlightedLines('<span class="k">a\nb</span>');
    assert.match(html, /code-line/);
    assert.match(html, /line-src/);
  });

  it("derives titles from front matter then headings", () => {
    assert.equal(
      titleFromMarkdown("---\ntitle: From FM\n---\n\n# Heading"),
      "From FM",
    );
    assert.equal(titleFromMarkdown("# Heading only"), "Heading only");
    assert.equal(titleFromMarkdown("plain line"), "plain line");
    assert.equal(titleFromMarkdown("   "), "Untitled");
  });

  it("formats relative times with an injectable now", () => {
    const now = 1_000_000;
    assert.equal(formatRelativeTime(now - 10_000, now), "just now");
    assert.equal(formatRelativeTime(now - 120_000, now), "2m ago");
    assert.equal(formatRelativeTime(now - 3_600_000 * 3, now), "3h ago");
  });

  it("clamps split percentages", () => {
    assert.equal(clampSplit(0), SPLIT_MIN);
    assert.equal(clampSplit(100), SPLIT_MAX);
    assert.equal(clampSplit(40), 40);
  });

  it("joins and parents fs paths", () => {
    assert.equal(joinFsPath("", "a.md"), "a.md");
    assert.equal(joinFsPath("docs", "a.md"), "docs/a.md");
    assert.equal(parentPathOf("docs/a.md"), "docs");
    assert.equal(parentPathOf("a.md"), "");
  });

  it("parses draft mirrors including legacy plain strings", () => {
    assert.equal(parseDraftMirror(null), null);
    assert.deepEqual(parseDraftMirror("legacy"), {
      v: 1,
      docKey: "untitled",
      content: "legacy",
    });
    assert.deepEqual(
      parseDraftMirror(
        JSON.stringify({ v: 1, docKey: "path:x", content: "c" }),
      ),
      { v: 1, docKey: "path:x", content: "c" },
    );
  });
});

describe("embeds", () => {
  beforeEach(() => {
    clearEmbeds();
  });

  it("collapses and expands long data URIs exactly", () => {
    const dataUrl = `data:image/png;base64,${"A".repeat(80)}`;
    const md = `![alt](${dataUrl})`;
    const collapsed = collapseDataUris(md);
    assert.match(collapsed, /…#\d+/);
    assert.equal(expandEmbeds(collapsed), md);
  });

  it("reuses ids for the same data URL", () => {
    const dataUrl = `data:image/png;base64,${"B".repeat(80)}`;
    const a = rememberEmbed(dataUrl);
    const b = rememberEmbed(dataUrl);
    assert.equal(a, b);
  });

  it("preserves carets when collapsing", () => {
    const dataUrl = `data:image/png;base64,${"C".repeat(80)}`;
    const before = `prefix ![x](${dataUrl}) suffix`;
    const { text, caretStart, caretEnd } = collapseDataUrisPreservingSelection(
      before,
      before.length,
      before.length,
    );
    assert.equal(caretStart, text.length);
    assert.equal(caretEnd, text.length);
    assert.equal(expandEmbeds(text), before);
  });

  it("finds collapsed embeds and detects URI touches", () => {
    const dataUrl = `data:image/png;base64,${"D".repeat(80)}`;
    const collapsed = formatEmbedMarkdown("pic", dataUrl);
    const embeds = findCollapsedEmbeds(collapsed);
    assert.equal(embeds.length, 1);
    const emb = embeds[0];
    assert.equal(
      collapsedEmbedUriTouched(
        emb,
        emb.uriStart + 1,
        emb.uriStart + 1,
        "insertText",
      ),
      true,
    );
    assert.equal(
      collapsedEmbedUriTouched(
        emb,
        emb.uriEnd,
        emb.uriEnd,
        "deleteContentBackward",
      ),
      true,
    );
    assert.equal(collapsedEmbedUriTouched(emb, 0, 0, "insertText"), false);
  });

  it("collapses and expands reference-style data URI definitions", () => {
    const dataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const md = [
      "This paragraph references a transparent pixel right here: ![Pixel][transparent-pixel].",
      "",
      `[transparent-pixel]: ${dataUrl}`,
      "",
    ].join("\n");
    const collapsed = collapseDataUris(md);
    assert.match(
      collapsed,
      /\[transparent-pixel\]: data:image\/png;base64,iVBORw0KGgoA…#\d+/,
    );
    assert.doesNotMatch(collapsed, /AAAAASUVORK5CYII=/);
    assert.equal(expandEmbeds(collapsed), md);

    const embeds = findCollapsedEmbeds(collapsed);
    assert.equal(embeds.length, 1);
    const def = collapsed.match(
      /\[transparent-pixel\]: data:image\/png;base64,[^\n]+/,
    )?.[0];
    assert.equal(collapsed.slice(embeds[0].fullStart, embeds[0].fullEnd), def);
  });

  it("preserves carets when collapsing reference definitions", () => {
    const dataUrl = `data:image/png;base64,${"E".repeat(80)}`;
    const before = `![x][ref]\n\n[ref]: ${dataUrl}\n`;
    const { text, caretStart, caretEnd } = collapseDataUrisPreservingSelection(
      before,
      before.length,
      before.length,
    );
    assert.equal(caretStart, text.length);
    assert.equal(caretEnd, text.length);
    assert.equal(expandEmbeds(text), before);
  });
});
