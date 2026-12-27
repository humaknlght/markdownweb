import createDOMPurify from "dompurify";
import { PREVIEW_FRAME_CSP, PRINT_FRAME_SANDBOX } from "../app/constants.js";
import { matchFrontmatterBounds } from "../markdown/frontmatter-bounds.js";
import { collectExportBlocks } from "./export-blocks.js";
import { installMarkdownLinkHooks } from "./link-targets.js";
import { sanitizeKeepingForeignObjects } from "./mermaid-svg.js";
import { installSafeMediaHooks } from "./safe-media-uri.js";
import {
  configureDomPurifyTrustedTypes,
  trustedSanitizedHtml,
  writeTrustedHtml,
} from "./trusted-html.js";

export { rasterizeMermaidDiagrams } from "./diagram-png.js";

/** @typedef {import("./export-blocks.js").DiagramImage} DiagramImage */
/** @typedef {import("./export-blocks.js").ExportBlock} ExportBlock */

/** Generator / provenance stamped into every export. */
export const GENERATOR_URL = "https://markdown.ericperret.org/";

/** @type {WeakSet<object>} */
const purifyMediaHooksInstalled = new WeakSet();

/**
 * Re-sanitize preview HTML before embedding in standalone exports.
 * @param {string} html
 * @returns {string}
 */
function sanitizeExportHtml(html) {
  const root = typeof window !== "undefined" ? window : globalThis;
  const purify = createDOMPurify(/** @type {Window} */ (root));
  if (!purifyMediaHooksInstalled.has(purify)) {
    configureDomPurifyTrustedTypes(purify, root);
    installMarkdownLinkHooks(purify);
    installSafeMediaHooks(purify);
    purifyMediaHooksInstalled.add(purify);
  }
  return sanitizeKeepingForeignObjects(html, purify, undefined, root.document);
}

/**
 * @param {string} title
 * @returns {string}
 */
export function exportBasename(title) {
  const base = String(title || "Untitled")
    .replace(/[^\p{L}\p{N}\s._-]+/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60);
  return base || "markdown";
}

/**
 * @param {Blob|string} data
 * @param {string} filename
 * @param {string} [mime]
 */
export function downloadBlob(data, filename, mime) {
  const blob =
    data instanceof Blob
      ? data
      : new Blob([data], { type: mime || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
}

/**
 * @param {HTMLElement} previewEl
 * @returns {string}
 */
export function cleanPreviewHtml(previewEl) {
  return sanitizeExportHtml(preparePreviewClone(previewEl).innerHTML);
}

/**
 * Prefer this for PDF: clone keeps Mermaid SVG structure and inlines computed
 * paints so diagrams survive outside the app stylesheet.
 * @param {HTMLElement} previewEl
 * @returns {string}
 */
export function cleanPreviewHtmlForPrint(previewEl) {
  const clone = preparePreviewClone(previewEl);
  // Only top-level diagram SVGs — nested marker/icon <svg>s shift indices
  // and would bake the wrong computed paints onto the wrong tree.
  const liveSvgs = previewEl.querySelectorAll(".mermaid > svg");
  const cloneSvgs = clone.querySelectorAll(".mermaid > svg");
  const count = Math.min(liveSvgs.length, cloneSvgs.length);
  for (let i = 0; i < count; i++) {
    inlineSvgComputedStyles(liveSvgs[i], cloneSvgs[i]);
  }
  return sanitizeExportHtml(clone.innerHTML);
}

/**
 * Clone the live preview and strip UI-only chrome so exports match the full
 * document (all slides, no fold toggles / collapsed-only visibility).
 * @param {HTMLElement} previewEl
 * @returns {HTMLElement}
 */
function preparePreviewClone(previewEl) {
  const clone = /** @type {HTMLElement} */ (previewEl.cloneNode(true));
  cleanupClone(clone);
  return clone;
}

/**
 * Fluid Mermaid charts (gantt, etc.) are laid out for the live preview host
 * width. Standalone HTML cannot re-run Mermaid, so unlock the captured px
 * width and let the SVG fill the article — otherwise fullscreen export keeps
 * empty side margins from `margin: 0 auto` + a stale max-width.
 * @param {SVGElement} svg
 */
function prepareFluidMermaidSvgForExport(svg) {
  const fluid =
    svg.dataset.mermaidFluid === "1" ||
    svg.getAttribute("aria-roledescription") === "gantt";
  if (!fluid) return;
  svg.setAttribute("data-export-fluid", "");
  svg.style.removeProperty("max-width");
  svg.style.width = "100%";
  svg.style.height = "auto";
  svg.style.margin = "0";
  svg.setAttribute("width", "100%");
  if (svg.getAttribute("viewBox")) {
    svg.removeAttribute("height");
  }
}

/** @param {HTMLElement} clone */
function cleanupClone(clone) {
  for (const el of clone.querySelectorAll(
    "[data-source-line], [data-source-line-end]",
  )) {
    el.removeAttribute("data-source-line");
    el.removeAttribute("data-source-line-end");
  }
  for (const mark of clone.querySelectorAll("mark.speech-word")) {
    mark.replaceWith(...mark.childNodes);
  }
  for (const el of clone.querySelectorAll("[data-pending]")) {
    el.removeAttribute("data-pending");
  }

  // Adapt fluid charts before stripping the fluid/natural markers.
  for (const svg of clone.querySelectorAll(".mermaid > svg")) {
    prepareFluidMermaidSvgForExport(/** @type {SVGElement} */ (svg));
  }

  for (const el of clone.querySelectorAll(
    "[data-processed], [data-mermaid-natural], [data-mermaid-fluid]",
  )) {
    el.removeAttribute("data-processed");
    el.removeAttribute("data-mermaid-natural");
    el.removeAttribute("data-mermaid-fluid");
  }

  // Section fold chrome (▼ buttons) must not appear in exports.
  for (const el of clone.querySelectorAll(".md-section-toggle")) {
    el.remove();
  }

  // Mermaid zoom controls are screen-only chrome.
  for (const el of clone.querySelectorAll(".mermaid-zoom-btn")) {
    el.remove();
  }

  // Unwrap temporary fold animation wrappers (deepest first).
  const anims = [...clone.querySelectorAll(".md-section-anim")].reverse();
  for (const wrap of anims) {
    const parent = wrap.parentNode;
    if (!parent) continue;
    const inner = wrap.querySelector(":scope > .md-section-anim-inner") || wrap;
    while (inner.firstChild) parent.insertBefore(inner.firstChild, wrap);
    wrap.remove();
  }

  for (const el of clone.querySelectorAll(".md-section-folded")) {
    el.classList.remove("md-section-folded");
  }
  for (const el of clone.querySelectorAll(".is-collapsed, .is-expanded")) {
    el.classList.remove("is-collapsed", "is-expanded");
  }

  // Reveal every slide / section, including those hidden in slides/present.
  for (const el of clone.querySelectorAll("[hidden]")) {
    el.removeAttribute("hidden");
  }
}

/**
 * @param {string} markdown
 * @param {string} title
 * @returns {string}
 */
export function buildMarkdownFile(markdown, title) {
  const source = String(markdown ?? "").replace(/^\uFEFF/, "");
  if (matchFrontmatterBounds(source)) {
    return source;
  }
  const safeTitle = yamlEscape(title || "Untitled");
  return (
    `---\n` +
    `title: ${safeTitle}\n` +
    `generator: ${GENERATOR_URL}\n` +
    `---\n\n` +
    source
  );
}

/** CSS custom properties mirrored from the live preview theme into HTML/PDF exports. */
const EXPORT_STYLE_VARS = [
  "--color-scheme",
  "--preview-bg",
  "--preview-fg",
  "--preview-muted",
  "--preview-link",
  "--preview-link-hover",
  "--preview-rule",
  "--preview-code-bg",
  "--preview-pre-bg",
  "--preview-pre-border",
  "--preview-quote",
  "--preview-font",
  "--preview-size",
  "--heading-color",
  "--font-mono",
  "--syntax-comment",
  "--syntax-keyword",
  "--syntax-string",
  "--syntax-number",
  "--syntax-literal",
  "--syntax-built-in",
  "--syntax-type",
  "--syntax-attr",
  "--syntax-title",
  "--syntax-meta",
  "--syntax-deletion",
  "--syntax-addition",
  "--mermaid-bg",
  "--mermaid-fg",
  "--mermaid-font",
  "--mermaid-node-bg",
  "--mermaid-node-border",
  "--mermaid-cluster-bg",
  "--mermaid-cluster-border",
  "--mermaid-line",
  "--mermaid-label-bg",
  "--mermaid-note-bg",
  "--mermaid-note-fg",
  "--mermaid-series-1",
  "--mermaid-series-2",
  "--mermaid-series-3",
  "--mermaid-series-4",
  "--mermaid-series-fg",
  "--mermaid-active-on-node-fg",
  "--mermaid-active-on-cluster-fg",
  "--mermaid-active-on-line-fg",
  "--mermaid-exclude",
  "--mermaid-gantt-0",
  "--mermaid-gantt-1",
  "--mermaid-gantt-2",
  "--mermaid-gantt-3",
  "--mermaid-gantt-section-opacity",
  "--mermaid-pie-1",
  "--mermaid-pie-2",
  "--mermaid-pie-3",
  "--mermaid-pie-4",
  "--mermaid-pie-5",
  "--mermaid-pie-6",
  "--mermaid-pie-7",
  "--mermaid-pie-8",
  "--mermaid-pie-9",
  "--mermaid-pie-10",
  "--mermaid-pie-11",
  "--mermaid-pie-12",
];

/** Defaults match github-light / readable so unit tests stay stable offline. */
const DEFAULT_EXPORT_STYLE_VARS = {
  "--color-scheme": "light",
  "--preview-bg": "#ffffff",
  "--preview-fg": "#1f2328",
  "--preview-muted": "#656d76",
  "--preview-link": "#0969da",
  "--preview-link-hover": "#0550ae",
  "--preview-rule": "#d1d9e0",
  "--preview-code-bg": "#f6f8fa",
  "--preview-pre-bg": "#f6f8fa",
  "--preview-pre-border": "#d1d9e0",
  "--preview-quote": "#d1d9e0",
  "--preview-font":
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
  "--preview-size": "1rem",
  "--heading-color": "inherit",
  "--font-mono": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  "--syntax-comment": "#6a737d",
  "--syntax-keyword": "#cc3745",
  "--syntax-string": "#032f62",
  "--syntax-number": "#005cc5",
  "--syntax-literal": "#005cc5",
  "--syntax-built-in": "#bb5107",
  "--syntax-type": "#6f42c1",
  "--syntax-attr": "#005cc5",
  "--syntax-title": "#6f42c1",
  "--syntax-meta": "#6a737d",
  "--syntax-deletion": "#b31d28",
  "--syntax-addition": "#207f37",
  "--mermaid-bg": "#ffffff",
  "--mermaid-fg": "#333333",
  "--mermaid-font":
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
  "--mermaid-node-bg": "#ececff",
  "--mermaid-node-border": "#9370db",
  "--mermaid-cluster-bg": "#ffffde",
  "--mermaid-cluster-border": "#6b6b22",
  "--mermaid-line": "#333333",
  "--mermaid-label-bg": "#e8e8e8",
  "--mermaid-note-bg": "#fff5ad",
  "--mermaid-note-fg": "#333333",
  "--mermaid-series-1": "var(--mermaid-node-bg)",
  "--mermaid-series-2": "var(--mermaid-cluster-bg)",
  "--mermaid-series-3": "var(--mermaid-label-bg)",
  "--mermaid-series-4": "var(--mermaid-node-bg)",
  "--mermaid-series-fg": "var(--mermaid-fg)",
  "--mermaid-active-on-node-fg": "#000000",
  "--mermaid-active-on-cluster-fg": "#ffffff",
  "--mermaid-active-on-line-fg": "#ffffff",
  "--mermaid-exclude": "#eeeeee",
  "--mermaid-gantt-0": "#c5b8f0",
  "--mermaid-gantt-1": "#e8d878",
  "--mermaid-gantt-2": "#e8a0b4",
  "--mermaid-gantt-3": "#7ebfa8",
  "--mermaid-gantt-section-opacity": "0.4",
  "--mermaid-pie-1": "#c5b8f0",
  "--mermaid-pie-2": "#f5d76e",
  "--mermaid-pie-3": "#7af4de",
  "--mermaid-pie-4": "#93ca9e",
  "--mermaid-pie-5": "#cbf9a8",
  "--mermaid-pie-6": "#efb569",
  "--mermaid-pie-7": "#ecd7bf",
  "--mermaid-pie-8": "#90d6d8",
  "--mermaid-pie-9": "#f9b1b9",
  "--mermaid-pie-10": "#f1e1fc",
  "--mermaid-pie-11": "#bed6f9",
  "--mermaid-pie-12": "#c6d797",
};

/**
 * Snapshot live preview settings (width, line wrap, theme tokens) for exports.
 * @param {HTMLElement} previewEl
 * @returns {{
 *   width: "readable" | "full",
 *   lineWrap: boolean,
 *   theme: string,
 *   vars: Record<string, string>
 * }}
 */
export function exportStyleOptionsFromPreview(previewEl) {
  const doc =
    previewEl?.ownerDocument ||
    (typeof document !== "undefined" ? document : null);
  const root = doc?.documentElement;
  /** @type {Record<string, string>} */
  const vars = {};
  if (root && typeof getComputedStyle === "function") {
    const cs = getComputedStyle(root);
    for (const name of EXPORT_STYLE_VARS) {
      const value = sanitizeCssValue(cs.getPropertyValue(name));
      if (value) vars[name] = value;
    }
  }
  const width = previewEl?.dataset?.width === "full" ? "full" : "readable";
  const lineWrap = root?.dataset?.lineWrap !== "off";
  const theme =
    sanitizeCssValue(root?.dataset?.theme || "github-light") || "github-light";
  return { width, lineWrap, theme, vars };
}

/**
 * Theme-specific preview rules that are not expressible as shared CSS variables.
 * Keep these aligned with styles.css / zen.css `.preview` overrides.
 * @param {string} theme
 * @returns {string}
 */
function themeExportCss(theme) {
  if (theme === "salesforce") {
    return `
    body {
      background: #f4f4f4;
      padding: 1rem;
    }
    article {
      background: #ffffff;
      border-radius: 1rem;
      padding: 1.5rem 1.75rem 2.5rem;
      box-shadow: 0 2px 8px rgba(8, 7, 7, 0.08), 0 8px 24px rgba(1, 118, 211, 0.12);
    }
    h1, h2 { border-bottom-color: #90d0fe; }
    a { font-weight: 600; }
    code:not(pre code) {
      color: #014486;
      border-radius: 0.5rem;
    }
    blockquote {
      background: #eaf5fe;
      border-left-width: 4px;
      border-radius: 0 0.75rem 0.75rem 0;
      padding: 0.65rem 1rem;
      color: #032d60;
    }
    pre, pre code { color: #eaf5fe; }
    pre { border-radius: 1rem; }
`;
  }
  if (theme === "fancy") {
    return `
    body { background: #062436; }
    h1, h2 { border-bottom-color: rgba(255, 255, 255, 0.2); }
    blockquote {
      background: rgba(255, 255, 255, 0.08);
      border-radius: 0 10px 10px 0;
      padding: 0.55rem 0.9rem;
    }
    pre { border-radius: 10px; }
    .mermaid, .mermaid svg { background: transparent; }
    .line-num {
      background: transparent;
      border-right-color: rgba(255, 255, 255, 0.14);
      color: rgba(244, 248, 251, 0.5);
    }
`;
  }
  if (theme === "zen") {
    return `
    body { background: #0b1c24; }
    h1, h2 { border-bottom-color: rgba(140, 200, 210, 0.22); }
    blockquote {
      background: rgba(255, 255, 255, 0.08);
      border-radius: 0 10px 10px 0;
      padding: 0.55rem 0.9rem;
    }
    pre { border-radius: 10px; }
    .mermaid, .mermaid svg { background: transparent; }
    .line-num {
      background: transparent;
      border-right-color: rgba(140, 200, 210, 0.16);
      color: rgba(232, 244, 246, 0.5);
    }
`;
  }
  return "";
}

/**
 * @param {string} value
 * @returns {string}
 */
function sanitizeCssValue(value) {
  // Drop anything that could break out of a CSS declaration or </style>.
  // Quotes are stripped for untrusted overrides; trusted DEFAULT_EXPORT_STYLE_VARS
  // keep quoted font stacks because they are not re-sanitized.
  return String(value ?? "")
    .replace(/[;{}<>"'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Values interpolated into double-quoted HTML attributes.
 * Must strip quotes (and other HTML meta-characters); CSS-only sanitization
 * is not enough for attribute context (CWE-79 / CodeQL js/incomplete-html-attribute-sanitization).
 * @param {string} value
 * @returns {string}
 */
function sanitizeHtmlAttrValue(value) {
  return String(value ?? "")
    .replace(/[<>&"'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * @param {Record<string, string>} vars
 * @returns {string}
 */
function formatExportRootVars(vars) {
  /** @type {Record<string, string>} */
  const merged = { ...DEFAULT_EXPORT_STYLE_VARS };
  for (const [name, raw] of Object.entries(vars || {})) {
    if (!Object.hasOwn(DEFAULT_EXPORT_STYLE_VARS, name)) continue;
    const cleaned = sanitizeCssValue(raw);
    if (cleaned) merged[name] = cleaned;
  }
  return Object.entries(merged)
    .map(([name, value]) => `      ${name}: ${value};`)
    .join("\n");
}

/**
 * @typedef {object} HtmlExportOptions
 * @property {"readable"|"full"} [width]
 * @property {boolean} [lineWrap]
 * @property {string} [theme]
 * @property {Record<string, string>} [vars]
 */

/**
 * @param {string} bodyHtml
 * @param {string} title
 * @param {HtmlExportOptions} [options]
 * @returns {string}
 */
export function buildHtmlDocument(bodyHtml, title, options = {}) {
  const safeTitle = escapeHtml(title || "Untitled");
  const width = options.width === "full" ? "full" : "readable";
  const lineWrap = options.lineWrap !== false;
  // Attribute-safe: sanitizeHtmlAttrValue strips quotes; escapeHtml is defense in depth.
  const theme =
    escapeHtml(sanitizeHtmlAttrValue(options.theme || "github-light")) ||
    "github-light";
  const maxWidth = width === "full" ? "none" : "52rem";
  const rootVars = formatExportRootVars(options.vars || {});
  const colorScheme =
    escapeHtml(
      sanitizeHtmlAttrValue(
        options.vars?.["--color-scheme"] ||
          DEFAULT_EXPORT_STYLE_VARS["--color-scheme"],
      ),
    ) || "light";
  const themeCss = themeExportCss(theme);
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}" data-width="${width}" data-line-wrap="${lineWrap ? "on" : "off"}">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${PREVIEW_FRAME_CSP}" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="generator" content="${GENERATOR_URL}" />
  <meta name="color-scheme" content="${colorScheme}" />
  <link rel="canonical" href="${GENERATOR_URL}" />
  <title>${safeTitle}</title>
  <style>
    :root {
${rootVars}
    }
    @page { margin: 0.75in; }
    body {
      margin: 0;
      padding: 0;
      font: var(--preview-size)/1.65 var(--preview-font);
      color: var(--preview-fg);
      background: var(--preview-bg);
      color-scheme: var(--color-scheme);
    }
    article {
      max-width: ${maxWidth};
      width: 100%;
      margin: 0 auto;
      padding: 1.25rem 1.5rem 2.5rem;
      box-sizing: border-box;
      overflow-wrap: anywhere;
    }
    h1, h2, h3, h4, h5, h6 {
      line-height: 1.25;
      margin: 1.4em 0 0.55em;
      font-weight: 650;
      color: var(--heading-color);
    }
    h1 { font-size: 1.85em; border-bottom: 1px solid var(--preview-rule); padding-bottom: 0.3em; }
    h2 { font-size: 1.45em; border-bottom: 1px solid var(--preview-rule); padding-bottom: 0.25em; }
    h3 { font-size: 1.2em; }
    p, ul, ol, pre, blockquote, table { margin: 0 0 1em; }
    a { color: var(--preview-link); }
    a:hover { color: var(--preview-link-hover); }
    code {
      font-family: var(--font-mono);
      font-size: 0.875em;
      background: var(--preview-code-bg);
      padding: 0.15em 0.35em;
      border-radius: 3px;
    }
    pre {
      background: var(--preview-pre-bg);
      border: 1px solid var(--preview-pre-border);
      border-radius: 6px;
      padding: 0.85rem 0;
      overflow: auto;
    }
    pre code {
      background: transparent;
      padding: 0;
      font-size: 0.85em;
      line-height: 1.5;
      color: inherit;
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      min-width: 100%;
    }
    html[data-line-wrap="off"] pre code {
      grid-template-columns: max-content minmax(min-content, 1fr);
    }
    .code-line { display: contents; }
    .line-num {
      position: sticky;
      left: 0;
      z-index: 1;
      box-sizing: border-box;
      padding: 0 1rem 0 0.75rem;
      border-right: 1px solid var(--preview-pre-border);
      color: var(--syntax-comment);
      text-align: right;
      white-space: nowrap;
      user-select: none;
      background: var(--preview-pre-bg);
    }
    .line-src {
      min-width: 0;
      min-height: 1.5em;
      padding: 0 1rem;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    html[data-line-wrap="off"] .line-src {
      min-width: min-content;
      white-space: pre;
      overflow-wrap: normal;
      word-break: normal;
    }
    blockquote {
      margin-left: 0;
      padding: 0 1em;
      color: var(--preview-muted);
      border-left: 0.25em solid var(--preview-quote);
    }
    blockquote > :first-child { margin-top: 0; }
    blockquote > :last-child { margin-bottom: 0; }
    table {
      border-collapse: collapse;
      width: 100%;
      display: block;
      overflow: auto;
    }
    th, td { border: 1px solid var(--preview-rule); padding: 0.4em 0.7em; }
    th { background: var(--preview-code-bg); font-weight: 600; }
    img { max-width: 100%; height: auto; }
    hr { border: 0; border-top: 1px solid var(--preview-rule); margin: 1.5em 0; }
    .hljs-comment, .hljs-quote { color: var(--syntax-comment); font-style: italic; }
    .hljs-keyword, .hljs-selector-tag, .hljs-doctag { color: var(--syntax-keyword); }
    .hljs-string, .hljs-regexp, .hljs-attribute { color: var(--syntax-string); }
    .hljs-number, .hljs-literal, .hljs-variable, .hljs-template-variable { color: var(--syntax-number); }
    .hljs-built_in, .hljs-builtin-name, .hljs-symbol { color: var(--syntax-built-in); }
    .hljs-type, .hljs-title.class_ { color: var(--syntax-type); }
    .hljs-attr, .hljs-selector-attr, .hljs-selector-class, .hljs-selector-id, .hljs-name { color: var(--syntax-attr); }
    .hljs-title, .hljs-section { color: var(--syntax-title); }
    .hljs-meta, .hljs-meta .hljs-keyword, .hljs-meta .hljs-string { color: var(--syntax-meta); }
    .hljs-deletion { color: var(--syntax-deletion); }
    .hljs-addition { color: var(--syntax-addition); }
    .hljs-emphasis { font-style: italic; }
    .hljs-strong { font-weight: 700; }
    .mermaid {
      overflow: visible;
      margin: 1rem 0;
      background: var(--mermaid-bg);
      font-family: var(--mermaid-font);
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .mermaid svg {
      max-width: 100%;
      height: auto;
      display: block;
      margin: 0 auto;
      background: var(--mermaid-bg);
    }
    /* Fluid charts (gantt): fill the article instead of centering a frozen px width. */
    .mermaid svg[data-export-fluid],
    .mermaid svg[aria-roledescription="gantt"] {
      width: 100%;
      max-width: 100%;
      margin: 0;
    }
    /* Gantt weekend/exclude bands — never inherit a stroke from parent <g>/<svg>. */
    .mermaid .exclude-range {
      fill: var(--mermaid-exclude) !important;
      stroke: none !important;
      stroke-width: 0 !important;
    }
    .mermaid rect.section {
      opacity: var(--mermaid-gantt-section-opacity) !important;
    }
    .mermaid .section0 { fill: var(--mermaid-gantt-0) !important; }
    .mermaid .section1 { fill: var(--mermaid-gantt-1) !important; }
    .mermaid .section2 { fill: var(--mermaid-gantt-2) !important; }
    .mermaid .section3 { fill: var(--mermaid-gantt-3) !important; }
    .export-generator {
      margin-top: 2.5rem;
      padding-top: 0.75rem;
      border-top: 1px solid var(--preview-rule);
      font-size: 0.75rem;
      color: var(--preview-muted);
    }
${themeCss}  </style>
</head>
<body>
  <article data-width="${width}">
${bodyHtml}
    <p class="export-generator">Generated by ${GENERATOR_URL}</p>
  </article>
</body>
</html>
`;
}

/**
 * PDF export via the browser print engine so Mermaid SVGs render correctly
 * and export stays fast (no html2canvas). User chooses "Save as PDF".
 * @param {HTMLElement} previewEl
 * @param {string} title
 * @param {HtmlExportOptions} [options]
 * @returns {Promise<void>}
 */
export async function printPreviewAsPdf(previewEl, title, options) {
  const style = options || exportStyleOptionsFromPreview(previewEl);
  const html = buildHtmlDocument(
    cleanPreviewHtmlForPrint(previewEl),
    title,
    style,
  );
  await printHtmlDocument(html);
}

/**
 * @param {string} html
 * @returns {Promise<void>}
 */
function printHtmlDocument(html) {
  return new Promise((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.title = "Export PDF";
    iframe.setAttribute("aria-hidden", "true");
    // Match the preview frame sandbox; allow-modals is required for win.print().
    iframe.setAttribute("sandbox", PRINT_FRAME_SANDBOX);
    iframe.className = "print-export-frame";
    document.body.appendChild(iframe);

    const win = iframe.contentWindow;
    const doc = iframe.contentDocument;
    if (!win || !doc) {
      iframe.remove();
      reject(new Error("Print frame unavailable"));
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      win.removeEventListener("afterprint", finish);
      iframe.remove();
      resolve();
    };

    win.addEventListener("afterprint", finish);

    doc.open();
    writeTrustedHtml(doc, html);
    doc.close();

    const triggerPrint = async () => {
      try {
        await waitForImages(doc);
        // Let SVG layout settle before the print snapshot.
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
        win.focus();
        win.print();
        // Some browsers never fire afterprint when the dialog is dismissed oddly.
        window.setTimeout(finish, 60_000);
      } catch (err) {
        finish();
        reject(err);
      }
    };

    if (doc.readyState === "complete") {
      void triggerPrint();
    } else {
      iframe.addEventListener("load", () => void triggerPrint(), {
        once: true,
      });
    }
  });
}

/**
 * @param {HTMLElement} previewEl
 * @param {string} title
 * @param {(DiagramImage | null)[]} [diagrams] From `rasterizeMermaidDiagrams()`.
 *   Diagrams without an image export as their label text.
 * @returns {Blob}
 */
export function buildDocxBlob(previewEl, title, diagrams = []) {
  const { body, images } = blocksToDocx(
    collectExportBlocks(sanitizedPreviewRoot(previewEl), diagrams),
  );
  const imageRels = images
    .map(
      (_, i) =>
        `\n  <Relationship Id="rIdImage${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.png"/>`,
    )
    .join("");
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  /** @type {Record<string, string | Uint8Array>} */
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  <Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>
</Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/>
</Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${imageRels}
</Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
${body}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>`,
    "docProps/core.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/"
  xmlns:dcterms="http://purl.org/dc/terms/"
  xmlns:dcmitype="http://purl.org/dc/dcmitype/"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(title || "Untitled")}</dc:title>
  <dc:creator>${GENERATOR_URL}</dc:creator>
  <dc:description>Generated by ${GENERATOR_URL}</dc:description>
  <cp:keywords>${GENERATOR_URL}</cp:keywords>
  <cp:lastModifiedBy>${GENERATOR_URL}</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`,
    "docProps/app.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"
  xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>${GENERATOR_URL}</Application>
  <Company>${GENERATOR_URL}</Company>
</Properties>`,
    "docProps/custom.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"
  xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Generator">
    <vt:lpwstr>${GENERATOR_URL}</vt:lpwstr>
  </property>
</Properties>`,
  };
  images.forEach((image, i) => {
    files[`word/media/image${i + 1}.png`] = image.png;
  });
  return new Blob([createZip(files)], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

/**
 * Clone + sanitize into a walkable DOM fragment for text exporters.
 * @param {HTMLElement} previewEl
 * @returns {HTMLElement}
 */
function sanitizedPreviewRoot(previewEl) {
  const clone = preparePreviewClone(previewEl);
  // Match each diagram to its image even if sanitizing drops an element.
  clone.querySelectorAll(".mermaid").forEach((el, i) => {
    el.setAttribute("data-export-diagram", String(i));
  });
  const html = sanitizeExportHtml(clone.innerHTML);
  const doc = previewEl.ownerDocument;
  const wrap = doc.createElement("div");
  wrap.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedSanitizedHtml(html, doc)
  );
  // Preview code lines are spans with a line number and no newline between
  // them. Rebuild the plain source so the text exporters can split on "\n".
  // They strip one trailing newline, so add it to keep a blank last line.
  for (const code of wrap.querySelectorAll("pre > code")) {
    const lines = code.querySelectorAll(":scope > .code-line > .line-src");
    if (!lines.length) continue;
    code.textContent = `${Array.from(lines, (l) => l.textContent ?? "").join("\n")}\n`;
  }
  return wrap;
}

/**
 * @param {HTMLElement} previewEl
 * @param {string} title
 * @param {(DiagramImage | null)[]} [diagrams] From `rasterizeMermaidDiagrams()`.
 *   Diagrams without an image export as their label text.
 * @returns {string}
 */
export function buildRtfDocument(previewEl, title, diagrams = []) {
  const body = blocksToRtf(
    collectExportBlocks(sanitizedPreviewRoot(previewEl), diagrams),
  );
  return (
    `{\\rtf1\\ansi\\deff0\\uc1\n` +
    `{\\fonttbl{\\f0\\froman\\fcharset0 Times New Roman;}{\\f1\\fmodern\\fcharset0 Courier New;}}\n` +
    `{\\info\n` +
    `{\\title ${rtfEscape(title || "Untitled")}}\n` +
    `{\\author ${GENERATOR_URL}}\n` +
    `{\\operator ${GENERATOR_URL}}\n` +
    `{\\doccomm Generated by ${GENERATOR_URL}}\n` +
    `{\\company ${GENERATOR_URL}}\n` +
    `}\n` +
    `\\fs24\n` +
    body +
    `\n}`
  );
}

function yamlEscape(value) {
  const s = String(value);
  if (/[:#{}[\],&*?|>!%@`]/.test(s) || /^\s|\s$/.test(s) || s === "") {
    return JSON.stringify(s);
  }
  return s;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeXml(value) {
  return escapeHtml(value).replace(/'/g, "&apos;");
}

/**
 * @param {Element} sourceRoot
 * @param {Element} cloneRoot
 */
function inlineSvgComputedStyles(sourceRoot, cloneRoot) {
  const props = [
    "fill",
    "stroke",
    "stroke-width",
    "stroke-dasharray",
    "stroke-linecap",
    "stroke-linejoin",
    "opacity",
    "fill-opacity",
    "stroke-opacity",
    "font-size",
    "font-family",
    "font-weight",
    "font-style",
    "color",
    "display",
    "visibility",
    "stop-color",
    "stop-opacity",
  ];
  // Structural containers: baking stroke/fill here inherits onto gantt
  // weekend bands (exclude-range) and draws an extra border in HTML export.
  const containerTags = new Set([
    "svg",
    "g",
    "defs",
    "clipPath",
    "mask",
    "marker",
    "symbol",
  ]);

  const walk = (src, dst) => {
    if (src.nodeType !== 1 || dst.nodeType !== 1) return;
    const tag = src.tagName.toLowerCase();
    const isContainer = containerTags.has(tag);
    const cs = getComputedStyle(src);

    if (!isContainer) {
      for (const prop of props) {
        const value = cs.getPropertyValue(prop);
        if (!value) continue;
        dst.style.setProperty(prop, value);
      }
      const fill = cs.fill;
      if (fill && fill !== "none")
        dst.setAttribute("fill", rgbToSvgColor(fill));
      const stroke = cs.stroke;
      if (stroke && stroke !== "none")
        dst.setAttribute("stroke", rgbToSvgColor(stroke));
      else if (cs.getPropertyValue("stroke") === "none")
        dst.setAttribute("stroke", "none");
    }

    // Gantt weekends: force no stroke + resolved exclude fill (DOMPurify may
    // drop style="", but presentation attributes survive).
    if (dst.classList?.contains("exclude-range")) {
      dst.setAttribute("stroke", "none");
      dst.style.setProperty("stroke", "none");
      dst.style.setProperty("stroke-width", "0");
      const fill = cs.fill;
      if (fill && fill !== "none") {
        const hex = rgbToSvgColor(fill);
        dst.setAttribute("fill", hex);
        dst.style.setProperty("fill", hex);
      }
    }

    const srcChildren = [...src.children];
    const dstChildren = [...dst.children];
    const len = Math.min(srcChildren.length, dstChildren.length);
    for (let i = 0; i < len; i++) walk(srcChildren[i], dstChildren[i]);
  };

  walk(sourceRoot, cloneRoot);
}

/** @param {string} color */
function rgbToSvgColor(color) {
  const m = String(color).match(
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i,
  );
  if (!m) return color;
  const r = Math.round(Number(m[1]));
  const g = Math.round(Number(m[2]));
  const b = Math.round(Number(m[3]));
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

/** @param {ParentNode} root */
async function waitForImages(root) {
  const images = [...root.querySelectorAll("img")];
  await Promise.all(
    images.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise((resolve) => {
            img.onload = () => resolve();
            img.onerror = () => resolve();
          }),
    ),
  );
}

/** Text width of a Letter page with 1in margins, in twips (1/1440 in). */
const PAGE_TEXT_WIDTH = 9360;
/** Tallest image that still leaves room on that page, in CSS pixels. */
const MAX_IMAGE_HEIGHT = 816;
const TWIPS_PER_PX = 15;
const EMU_PER_PX = 9525;

/** @param {number} level */
function indentTwips(level) {
  // Cap deep nesting so there is always room left for the content.
  return Math.min(level, 10) * 360;
}

/**
 * Image size in CSS pixels, shrunk to fit the page.
 * @param {DiagramImage} image
 * @param {number} indent
 */
function fitImage(image, indent) {
  const maxWidth = (PAGE_TEXT_WIDTH - indentTwips(indent)) / TWIPS_PER_PX;
  const scale = Math.min(
    1,
    maxWidth / image.width,
    MAX_IMAGE_HEIGHT / image.height,
  );
  return { width: image.width * scale, height: image.height * scale };
}

/**
 * @param {ExportBlock[]} blocks
 * @returns {{ body: string, images: DiagramImage[] }}
 */
function blocksToDocx(blocks) {
  /** @type {DiagramImage[]} */
  const images = [];

  const paragraph = (run, { heading = 0, indent = 0, align = "left" } = {}) => {
    const pPr =
      (heading
        ? `<w:pStyle w:val="Heading${heading}"/><w:spacing w:before="240" w:after="120"/>`
        : `<w:spacing w:after="120"/>`) +
      (indent ? `<w:ind w:left="${indentTwips(indent)}"/>` : "") +
      (align === "left" ? "" : `<w:jc w:val="${align}"/>`);
    return `    <w:p><w:pPr>${pPr}</w:pPr><w:r>${run}</w:r></w:p>`;
  };

  const para = (
    text,
    {
      bold = false,
      code = false,
      heading = 0,
      indent = 0,
      align = "left",
    } = {},
  ) => {
    let rPr = "";
    if (heading)
      rPr += `<w:b/><w:sz w:val="${Math.max(24, 48 - heading * 4)}"/>`;
    else if (bold) rPr += `<w:b/>`;
    if (code)
      rPr += `<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="18"/>`;
    const rPrXml = rPr ? `<w:rPr>${rPr}</w:rPr>` : "";
    return paragraph(
      `${rPrXml}<w:t xml:space="preserve">${escapeXml(text)}</w:t>`,
      { heading, indent, align },
    );
  };

  const picture = ({ image, alt, indent }) => {
    images.push(image);
    const id = images.length;
    const size = fitImage(image, indent);
    const cx = Math.round(size.width * EMU_PER_PX);
    const cy = Math.round(size.height * EMU_PER_PX);
    return paragraph(
      `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
        `<wp:docPr id="${id}" name="Diagram ${id}" descr="${escapeXml(alt)}"/>` +
        `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>` +
        `<pic:nvPicPr><pic:cNvPr id="${id}" name="image${id}.png"/><pic:cNvPicPr/></pic:nvPicPr>` +
        `<pic:blipFill><a:blip r:embed="rIdImage${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
        `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
        `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`,
      { indent },
    );
  };

  const table = ({ rows, indent }) => {
    const left = indentTwips(indent);
    const columns = rows[0].length;
    const width = Math.floor((PAGE_TEXT_WIDTH - left) / columns);
    const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
      .map(
        (side) =>
          `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`,
      )
      .join("");
    const body = rows.map((row) => {
      const header = row.every((cell) => cell.header);
      const cells = row.map((cell) => {
        const lines = cell.lines.length ? cell.lines : [""];
        const text = lines
          .map((line) => para(line, { bold: cell.header, align: cell.align }))
          .join("\n");
        return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>\n${text}\n    </w:tc>`;
      });
      return `    <w:tr>${header ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${cells.join("")}</w:tr>`;
    });
    return [
      `    <w:tbl><w:tblPr><w:tblW w:w="${width * columns}" w:type="dxa"/>` +
        (left ? `<w:tblInd w:w="${left}" w:type="dxa"/>` : "") +
        `<w:tblBorders>${borders}</w:tblBorders></w:tblPr>` +
        `<w:tblGrid>${`<w:gridCol w:w="${width}"/>`.repeat(columns)}</w:tblGrid>`,
      ...body,
      "    </w:tbl>",
      // Word joins tables that touch, and wants a paragraph after the last one.
      `    <w:p/>`,
    ].join("\n");
  };

  const body = blocks.map((block) => {
    const { indent } = block;
    switch (block.kind) {
      case "heading":
        return para(block.text, { heading: block.level, indent });
      case "code":
        return para(block.text, { code: true, indent });
      case "rule":
        return para("―".repeat(20), { indent });
      case "table":
        return table(block);
      case "image":
        return picture(block);
      default:
        return para(block.text, { indent });
    }
  });
  return { body: body.join("\n") || para(""), images };
}

/**
 * @param {ExportBlock[]} blocks
 * @returns {string}
 */
function blocksToRtf(blocks) {
  const line = (
    text,
    { bold = false, size = 24, mono = false, indent = 0 } = {},
  ) => {
    const left = indent ? `\\li${indentTwips(indent)}` : "";
    const font = mono ? "\\f1 " : "\\f0 ";
    const weight = bold ? "\\b " : "";
    return `{${left}${font}${weight}\\fs${size} ${rtfUnicode(text)}\\par}\n`;
  };

  const picture = ({ image, indent }) => {
    const size = fitImage(image, indent);
    const left = indent ? `\\li${indentTwips(indent)}` : "";
    const hex = Array.from(image.png, (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return (
      `{${left}{\\pict\\pngblip\\picw${image.pixelWidth}\\pich${image.pixelHeight}` +
      `\\picwgoal${Math.round(size.width * TWIPS_PER_PX)}\\pichgoal${Math.round(size.height * TWIPS_PER_PX)}\n` +
      `${hex.replace(/.{128}/g, "$&\n")}}\\par}\n`
    );
  };

  const table = ({ rows, indent }) => {
    const left = indentTwips(indent);
    const columns = rows[0].length;
    const width = Math.floor((PAGE_TEXT_WIDTH - left) / columns);
    const borders = ["t", "l", "b", "r"]
      .map((side) => `\\clbrdr${side}\\brdrs\\brdrw10`)
      .join("");
    const edges = rows[0]
      .map((_, i) => `${borders}\\cellx${left + width * (i + 1)}`)
      .join("");
    const body = rows.map((row) => {
      const header = row.every((cell) => cell.header) ? "\\trhdr" : "";
      const cells = row.map((cell) => {
        const align = { left: "\\ql", center: "\\qc", right: "\\qr" }[
          cell.align
        ];
        const text = cell.lines.map(rtfUnicode).join("\\line ");
        return `\\pard\\intbl${align}{\\f0 ${cell.header ? "\\b " : ""}\\fs24 ${text}}\\cell\n`;
      });
      return `\\trowd\\trgaph108\\trleft${left}${header}${edges}\n${cells.join("")}\\row\n`;
    });
    // \pard leaves the table; the blank line keeps the next one separate.
    return `${body.join("")}\\pard\\par\n`;
  };

  const body = blocks.map((block) => {
    const { indent } = block;
    switch (block.kind) {
      case "heading":
        return line(block.text, {
          bold: true,
          size: Math.max(24, 36 - block.level * 2),
          indent,
        });
      case "code":
        return line(block.text, { mono: true, size: 18, indent });
      case "rule":
        return line("-".repeat(40), { indent });
      case "table":
        return table(block);
      case "image":
        return picture(block);
      default:
        return line(block.text, { indent });
    }
  });
  return body.join("") || "\\par\n";
}

function rtfEscape(text) {
  return rtfUnicode(text);
}

function rtfUnicode(text) {
  let out = "";
  for (const ch of String(text)) {
    const code = ch.codePointAt(0) || 0;
    if (ch === "\\" || ch === "{" || ch === "}") {
      out += `\\${ch}`;
    } else if (code === 10 || code === 13) {
      out += "\\par ";
    } else if (code < 128) {
      out += ch;
    } else if (code <= 0xffff) {
      const signed = code > 32767 ? code - 65536 : code;
      out += `\\u${signed}?`;
    } else {
      out += "?";
    }
  }
  return out;
}

/* ---- Minimal ZIP (STORE) writer for DOCX ---- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * @param {Record<string, string | Uint8Array>} files
 * @returns {Uint8Array}
 */
function createZip(files) {
  const encoder = new TextEncoder();
  /** @type {{ name: string, data: Uint8Array, crc: number, offset: number }[]} */
  const entries = [];
  /** @type {Uint8Array[]} */
  const chunks = [];
  let offset = 0;

  const u16 = (n) => {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, n, true);
    return b;
  };
  const u32 = (n) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    return b;
  };

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data =
      typeof content === "string" ? encoder.encode(content) : content;
    const crc = crc32(data);
    const local = [
      u32(0x04034b50),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(crc),
      u32(data.length),
      u32(data.length),
      u16(nameBytes.length),
      u16(0),
      nameBytes,
      data,
    ];
    entries.push({ name, data, crc, offset });
    for (const part of local) {
      chunks.push(part);
      offset += part.length;
    }
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const central = [
      u32(0x02014b50),
      u16(20),
      u16(20),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(entry.crc),
      u32(entry.data.length),
      u32(entry.data.length),
      u16(nameBytes.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(0),
      u32(entry.offset),
      nameBytes,
    ];
    for (const part of central) {
      chunks.push(part);
      centralSize += part.length;
      offset += part.length;
    }
  }

  const end = [
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(centralSize),
    u32(centralOffset),
    u16(0),
  ];
  for (const part of end) chunks.push(part);

  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
