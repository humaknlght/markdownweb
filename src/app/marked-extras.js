/** @type {{ start: Function, tokenizer: Function, renderer: Function } | null} */
let frontmatterExt = null;
/** @type {{ start: Function, tokenizer: Function, renderer: Function } | null} */
let emojiShortcodeExt = null;
/** @type {{ start: Function, tokenizer: Function, renderer: Function } | null} */
let emojiEmoticonExt = null;

/** @type {Promise<void> | null} */
let frontmatterLoad = null;
/** @type {Promise<void> | null} */
let emojiLoad = null;

const FRONTMATTER_START_RE = /^---[ \t]*\r?\n/;
const SHORTCODE_PROBE_RE = /:[a-z0-9_+-]+:/;
const EMOTICON_PROBE_RE = /[:;=]|<3|<\/3/;

/**
 * @param {string} source
 * @returns {boolean}
 */
export function sourceNeedsFrontmatter(source) {
  return /^\uFEFF?---[ \t]*\r?\n/.test(String(source ?? ""));
}

/**
 * @param {string} source
 * @returns {boolean}
 */
export function sourceNeedsEmoji(source) {
  const text = String(source ?? "");
  return SHORTCODE_PROBE_RE.test(text) || EMOTICON_PROBE_RE.test(text);
}

/** Block extension registered at boot; YAML parser loads on demand. */
export function lazyFrontmatterExtension() {
  return {
    extensions: [
      {
        name: "frontmatter",
        level: "block",
        start(src) {
          if (frontmatterExt) return frontmatterExt.start(src);
          return src.match(FRONTMATTER_START_RE)?.index ?? -1;
        },
        tokenizer(src, tokens) {
          return frontmatterExt?.tokenizer.call(this, src, tokens);
        },
        renderer(token) {
          return frontmatterExt ? frontmatterExt.renderer(token) : "";
        },
      },
    ],
  };
}

/** Inline extensions registered at boot; gemoji loads on demand. */
export function lazyEmojiExtension() {
  return {
    extensions: [
      {
        name: "emojiShortcode",
        level: "inline",
        start(src) {
          return emojiShortcodeExt ? emojiShortcodeExt.start(src) : undefined;
        },
        tokenizer(src) {
          return emojiShortcodeExt?.tokenizer.call(this, src);
        },
        renderer(token) {
          return emojiShortcodeExt
            ? emojiShortcodeExt.renderer(token)
            : token.raw;
        },
      },
      {
        name: "emojiEmoticon",
        level: "inline",
        start(src) {
          return emojiEmoticonExt ? emojiEmoticonExt.start(src) : undefined;
        },
        tokenizer(src) {
          return emojiEmoticonExt?.tokenizer.call(this, src);
        },
        renderer(token) {
          return emojiEmoticonExt
            ? emojiEmoticonExt.renderer(token)
            : token.raw;
        },
      },
    ],
  };
}

export function loadFrontmatterExtension() {
  frontmatterLoad ??= import("../markdown/frontmatter.js").then((mod) => {
    frontmatterExt = mod.frontmatterExtension().extensions[0];
  });
  return frontmatterLoad;
}

export function loadEmojiExtension() {
  emojiLoad ??= import("../markdown/emoji.js").then((mod) => {
    const extensions = mod.emojiExtension().extensions;
    emojiShortcodeExt = extensions[0];
    emojiEmoticonExt = extensions[1];
  });
  return emojiLoad;
}

/**
 * Load gemoji / yaml only when this source can use them, then install the
 * real marked tokenizers before the sync parse.
 * @param {string} source
 * @returns {Promise<void>}
 */
export async function ensureMarkedExtrasForSource(source) {
  const tasks = [];
  if (sourceNeedsFrontmatter(source)) tasks.push(loadFrontmatterExtension());
  if (sourceNeedsEmoji(source)) tasks.push(loadEmojiExtension());
  if (tasks.length) await Promise.all(tasks);
}
