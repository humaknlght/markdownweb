import {
  matchFrontmatterBounds,
  titleFromFrontmatterYaml,
} from "./frontmatter-bounds.js";

/** Fence aliases → CDN grammar basename (null = skip / plain text). */
export const HLJS_LANG_ALIASES = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  py: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  html: "xml",
  htm: "xml",
  svg: "xml",
  "c++": "cpp",
  cplusplus: "cpp",
  "c#": "csharp",
  cs: "csharp",
  rb: "ruby",
  plaintext: null,
  text: null,
  plain: null,
  txt: null,
};

export const SPLIT_MIN = 15;
export const SPLIT_MAX = 85;

/**
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * @param {string} name
 * @returns {string}
 */
export function canonicalHljsLang(name) {
  const raw = (name || "").trim().split(/\s+/)[0].toLowerCase();
  if (!raw) return "";
  if (Object.hasOwn(HLJS_LANG_ALIASES, raw)) {
    return HLJS_LANG_ALIASES[raw] || "";
  }
  if (!/^[a-z][a-z0-9+-]*$/i.test(raw)) return "";
  return raw;
}

/**
 * Collect fenced-code language tags from markdown source.
 * Mermaid is omitted by default (no CDN grammar); pass `{ includeMermaid: true }`
 * for the editor, which loads a local grammar on demand.
 * @param {string} source
 * @param {{ includeMermaid?: boolean }} [opts]
 * @returns {string[]}
 */
export function collectFenceLanguages(source, { includeMermaid = false } = {}) {
  const langs = [];
  const re = /^ {0,3}(`{3,}|~{3,})([^\n`]*)/gm;
  for (const match of (source || "").matchAll(re)) {
    const info = match[2].trim();
    if (!info) continue;
    const lang = info.split(/\s+/)[0];
    if (!lang) continue;
    if (lang.toLowerCase() === "mermaid" && !includeMermaid) continue;
    langs.push(lang);
  }
  return langs;
}

/**
 * Languages needed for editor highlighting of fenced code blocks.
 * Includes mermaid so the app can lazy-load the local grammar. Front matter
 * uses a local highlighter (no CDN yaml grammar).
 * @param {string} source
 * @returns {string[]}
 */
export function collectEditorLanguages(source) {
  return collectFenceLanguages(source, { includeMermaid: true });
}

const FM_YAML_BOOL = /^(true|false|null|yes|no|on|off)$/i;
const FM_YAML_NUM = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const FM_YAML_DATE = /^\d{4}-\d{2}-\d{2}(?:[Tt ][\d:.+Z-]+)?$/;

/**
 * Highlight a YAML scalar for front matter (whole value, not word-split).
 * @param {string} value
 * @returns {string}
 */
function highlightFrontmatterScalar(value) {
  if (!value) return "";
  const trimmed = value.trimStart();
  const lead = value.slice(0, value.length - trimmed.length);
  if (!trimmed) return escapeHtml(value);

  if (trimmed.startsWith("#")) {
    return (
      escapeHtml(lead) +
      `<span class="hljs-comment">${escapeHtml(trimmed)}</span>`
    );
  }

  if (trimmed[0] === '"' || trimmed[0] === "'") {
    return (
      escapeHtml(lead) +
      `<span class="hljs-string">${escapeHtml(trimmed)}</span>`
    );
  }

  let main = trimmed;
  let comment = "";
  const withComment = trimmed.match(/^(.*?)(\s+#.*)$/);
  if (withComment && withComment[1].length > 0) {
    main = withComment[1];
    comment = withComment[2];
  }

  let body;
  if (FM_YAML_BOOL.test(main)) {
    body = `<span class="hljs-literal">${escapeHtml(main)}</span>`;
  } else if (FM_YAML_NUM.test(main) || FM_YAML_DATE.test(main)) {
    body = `<span class="hljs-number">${escapeHtml(main)}</span>`;
  } else {
    body = `<span class="hljs-string">${escapeHtml(main)}</span>`;
  }
  return (
    escapeHtml(lead) +
    body +
    (comment ? `<span class="hljs-comment">${escapeHtml(comment)}</span>` : "")
  );
}

/**
 * Line-oriented YAML highlighter for document front matter.
 * Keeps textarea alignment; avoids highlight.js YAML word-splitting.
 * @param {string} text
 * @returns {string}
 */
export function highlightFrontmatterYaml(text) {
  if (!text) return "";
  const parts = String(text).split(/(\r?\n)/);
  let out = "";
  for (const part of parts) {
    if (part === "\n" || part === "\r\n") {
      out += part;
      continue;
    }
    if (!part) continue;

    const commentOnly = part.match(/^(\s*)(#.*)$/);
    if (commentOnly) {
      out +=
        escapeHtml(commentOnly[1]) +
        `<span class="hljs-comment">${escapeHtml(commentOnly[2])}</span>`;
      continue;
    }

    const list = part.match(/^(\s*)(-)([ \t]+)(.*)$/);
    if (list) {
      out +=
        escapeHtml(list[1]) +
        `<span class="hljs-bullet">${escapeHtml(list[2])}</span>` +
        escapeHtml(list[3]) +
        highlightFrontmatterScalar(list[4]);
      continue;
    }

    const kv = part.match(/^(\s*)([^:#\n]+?)(:)([ \t]*)(.*)$/);
    if (kv) {
      out +=
        escapeHtml(kv[1]) +
        `<span class="hljs-attr">${escapeHtml(kv[2])}</span>` +
        `<span class="hljs-punctuation">${escapeHtml(kv[3])}</span>` +
        escapeHtml(kv[4]) +
        highlightFrontmatterScalar(kv[5]);
      continue;
    }

    out += escapeHtml(part);
  }
  return out;
}

/**
 * Highlight markdown for the editor overlay. Leading YAML front matter is
 * highlighted locally (`---` delimiters stay `hljs-meta`). Closed fenced blocks
 * use a registered highlight.js language when available (including local
 * mermaid); fence markers stay `hljs-code`. Text content stays aligned with the
 * textarea.
 *
 * @param {string} source
 * @param {{ highlight: Function, getLanguage: Function }} hljs
 * @returns {string}
 */
export function highlightEditorMarkdown(source, hljs) {
  if (!source) {
    editorHighlightCache = null;
    return "";
  }
  const parts = buildEditorHighlightParts(source, hljs);
  editorHighlightCache = { source, parts };
  return joinEditorHighlightParts(parts);
}

/**
 * Re-highlight only fenced bodies whose language just loaded. Markdown regions
 * stay as they were on the last full pass for this source.
 * @param {string} source
 * @param {{ highlight: Function, getLanguage: Function }} hljs
 * @param {string[]} langs Canonical highlight.js language ids.
 * @returns {string}
 */
export function rehighlightEditorMarkdownFences(source, hljs, langs) {
  if (!source) return "";
  const wanted = new Set(
    (langs || []).map((lang) => canonicalHljsLang(lang)).filter(Boolean),
  );
  if (
    !editorHighlightCache ||
    editorHighlightCache.source !== source ||
    !wanted.size
  ) {
    return highlightEditorMarkdown(source, hljs);
  }
  for (const part of editorHighlightCache.parts) {
    if (part.kind !== "fence" || !part.lang || !wanted.has(part.lang)) continue;
    part.html = renderEditorFenceHtml(part, hljs);
  }
  return joinEditorHighlightParts(editorHighlightCache.parts);
}

/**
 * @typedef {{
 *   kind: "html" | "fence",
 *   html: string,
 *   lang?: string,
 *   open?: string,
 *   body?: string,
 *   close?: string,
 * }} EditorHighlightPart
 */

/** @type {{ source: string, parts: EditorHighlightPart[] } | null} */
let editorHighlightCache = null;

/** @param {EditorHighlightPart[]} parts */
function joinEditorHighlightParts(parts) {
  return parts.map((part) => part.html).join("");
}

/**
 * @param {string} text
 * @param {{ highlight: Function, getLanguage: Function }} hljs
 * @param {string} [language]
 */
function highlightEditorChunk(text, hljs, language = "markdown") {
  if (!text) return "";
  try {
    if (language && hljs.getLanguage(language)) {
      return hljs.highlight(text, { language, ignoreIllegals: true }).value;
    }
  } catch {
    /* fall through */
  }
  if (language !== "markdown") {
    try {
      return hljs.highlight(text, {
        language: "markdown",
        ignoreIllegals: true,
      }).value;
    } catch {
      /* fall through */
    }
  }
  return escapeHtml(text);
}

/** @param {string} cls @param {string} text */
function wrapEditorHighlightSpan(cls, text) {
  const nl = text.match(/\r?\n$/)?.[0] ?? "";
  const core = nl ? text.slice(0, -nl.length) : text;
  return `<span class="${cls}">${escapeHtml(core)}</span>${nl}`;
}

/**
 * @param {EditorHighlightPart} part
 * @param {{ highlight: Function, getLanguage: Function }} hljs
 */
function renderEditorFenceHtml(part, hljs) {
  const open = part.open ?? "";
  const body = part.body ?? "";
  const close = part.close ?? "";
  const lang = part.lang || "";
  let html = `<span class="hljs-code">${escapeHtml(open.slice(0, -1))}</span>\n`;
  if (lang && hljs.getLanguage(lang)) {
    html += highlightEditorChunk(body, hljs, lang);
  } else {
    html += `<span class="hljs-code">${escapeHtml(body)}</span>`;
  }
  html += `<span class="hljs-code">${escapeHtml(close)}</span>`;
  return html;
}

/**
 * @param {string} region
 * @param {{ highlight: Function, getLanguage: Function }} hljs
 * @param {EditorHighlightPart[]} parts
 */
function pushMarkdownRegionParts(region, hljs, parts) {
  const fenceRe =
    /^ {0,3}(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)(^ {0,3}\1[ \t]*$)/gm;
  let last = 0;
  for (const match of region.matchAll(fenceRe)) {
    const full = match[0];
    const body = match[3];
    const before = region.slice(last, match.index);
    if (before) {
      parts.push({
        kind: "html",
        html: highlightEditorChunk(before, hljs, "markdown"),
      });
    }

    const openEnd = full.indexOf("\n") + 1;
    const open = full.slice(0, openEnd);
    const close = full.slice(openEnd + body.length);
    const lang = canonicalHljsLang(match[2].trim().split(/\s+/)[0]);
    /** @type {EditorHighlightPart} */
    const fence = { kind: "fence", html: "", lang, open, body, close };
    fence.html = renderEditorFenceHtml(fence, hljs);
    parts.push(fence);
    last = match.index + full.length;
  }

  if (last < region.length) {
    parts.push({
      kind: "html",
      html: highlightEditorChunk(region.slice(last), hljs, "markdown"),
    });
  }
}

/**
 * @param {string} source
 * @param {{ highlight: Function, getLanguage: Function }} hljs
 * @returns {EditorHighlightPart[]}
 */
function buildEditorHighlightParts(source, hljs) {
  /** @type {EditorHighlightPart[]} */
  const parts = [];
  const fm = matchFrontmatterBounds(source);
  if (!fm) {
    pushMarkdownRegionParts(source, hljs, parts);
    return parts;
  }

  const prefix = source.slice(0, source.length - fm.body.length);
  const fmParts = prefix.match(
    /^(\uFEFF?)(---[ \t]*\r?\n)(?:([\s\S]*?\r?\n))?(---[ \t]*(?:\r?\n|$))/,
  );
  if (!fmParts) {
    pushMarkdownRegionParts(source, hljs, parts);
    return parts;
  }

  const [, bom, open, yamlBlock = "", close] = fmParts;
  let html = bom || "";
  html += wrapEditorHighlightSpan("hljs-meta", open);
  html += `<span class="md-frontmatter">${highlightFrontmatterYaml(yamlBlock)}</span>`;
  html += wrapEditorHighlightSpan("hljs-meta", close);
  parts.push({ kind: "html", html });
  pushMarkdownRegionParts(fm.body, hljs, parts);
  return parts;
}

/**
 * Wrap highlight.js HTML so each source line is its own `.code-line` span,
 * re-opening any tags still open across newlines.
 * @param {string} html
 * @returns {string}
 */
export function wrapHighlightedLines(html) {
  const lines = String(html || "")
    .replace(/\n$/, "")
    .split("\n");
  const openTags = [];
  let out = "";

  for (const line of lines) {
    const prefix = openTags.join("");
    const tagRe = /<\/?([a-zA-Z][\w:-]*)\b[^>]*>/g;
    let match = tagRe.exec(line);
    while (match) {
      const [tag, name] = match;
      if (tag.startsWith("</")) {
        openTags.pop();
      } else if (!/\/\s*>$/.test(tag) && name.toLowerCase() !== "br") {
        openTags.push(tag);
      }
      match = tagRe.exec(line);
    }
    const suffix = openTags
      .map((tag) => `</${tag.match(/^<([a-zA-Z][\w:-]*)/)[1]}>`)
      .reverse()
      .join("");
    out += `<span class="code-line"><span class="line-src">${prefix}${line}${suffix}</span></span>`;
  }

  return out || `<span class="code-line"><span class="line-src"></span></span>`;
}

/**
 * @param {string} markdown
 * @returns {string}
 */
export function titleFromMarkdown(markdown) {
  const fm = matchFrontmatterBounds(markdown);
  if (fm) {
    const fromFm = titleFromFrontmatterYaml(fm.rawYaml);
    if (fromFm) return fromFm.slice(0, 80);
  }
  const body = fm ? fm.body : markdown;
  const lines = String(body || "").split(/\r?\n/);
  for (const line of lines) {
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) return heading[1].trim().slice(0, 80);
    const trimmed = line.trim();
    if (trimmed) return trimmed.slice(0, 80);
  }
  return "Untitled";
}

/**
 * @param {number} ts
 * @param {number} [now]
 * @returns {string}
 */
export function formatRelativeTime(ts, now = Date.now()) {
  const diff = now - ts;
  const sec = Math.round(diff / 1000);
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return `${day}d ago`;
}

/**
 * @param {number} value
 * @param {number} [min]
 * @param {number} [max]
 * @returns {number}
 */
export function clampSplit(value, min = SPLIT_MIN, max = SPLIT_MAX) {
  return Math.min(max, Math.max(min, value));
}

/**
 * @param {string} parentPath
 * @param {string} name
 * @returns {string}
 */
export function joinFsPath(parentPath, name) {
  return parentPath ? `${parentPath}/${name}` : name;
}

/**
 * @param {string} path
 * @returns {string}
 */
export function parentPathOf(path) {
  const idx = path.lastIndexOf("/");
  return idx === -1 ? "" : path.slice(0, idx);
}

/**
 * Whether `path` is `ancestor` or nested under it.
 * Root (`""`) contains every path.
 * @param {string} path
 * @param {string} ancestor
 * @returns {boolean}
 */
export function isFsPathWithin(path, ancestor) {
  if (ancestor === "") return true;
  return path === ancestor || path.startsWith(`${ancestor}/`);
}

/**
 * @param {string | null | undefined} raw
 * @returns {{ v: number, docKey: string, content: string } | null}
 */
export function parseDraftMirror(raw) {
  if (raw == null || raw === "") return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.v === 1 &&
      typeof parsed.docKey === "string" &&
      typeof parsed.content === "string"
    ) {
      return parsed;
    }
  } catch {
    /* legacy plain string */
  }
  return { v: 1, docKey: "untitled", content: raw };
}
