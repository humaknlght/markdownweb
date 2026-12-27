/**
 * Draw rendered Mermaid diagrams as PNGs for formats that cannot hold the
 * preview's SVG (DOCX, RTF).
 */

/** Bitmap pixels per CSS pixel, before the size limits below. */
const SCALE = 2;
const MAX_SIDE = 8192;
/** Safari refuses canvases above about 16.7 million pixels. */
const MAX_AREA = 16_000_000;

/**
 * An SVG loaded as an image cannot see the page's stylesheets, so every
 * property the diagram styles rely on is copied onto the elements.
 */
const COPIED_PROPS = [
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-opacity",
  "opacity",
  "rx",
  "ry",
  "stop-color",
  "stop-opacity",
  "color",
  "display",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
  "alignment-baseline",
  "mix-blend-mode",
];

/** Extra properties for the HTML labels inside `<foreignObject>`. */
const COPIED_HTML_PROPS = [
  "background-color",
  "border-radius",
  "box-sizing",
  "line-height",
  "margin",
  "max-width",
  "overflow-wrap",
  "padding",
  "text-align",
  "text-decoration",
  "vertical-align",
  "white-space",
];

const SVG_NS = "http://www.w3.org/2000/svg";

/** Hand-drawn label font. Same file as the `@font-face` in fonts-reset.css. */
const HAND_FONT = {
  family: "Excalifont",
  url: "https://cdn.jsdelivr.net/npm/excalifont@1.0.0/fonts/Excalifont-Regular.woff2",
  integrity:
    "sha384-Ux1zUAnbyWiAvOrZ3iebtkqpsB9gcSUdnrJNqzDhPb1V2eMjOl25Q/cOGX9zGaEG",
};
const FONT_TIMEOUT_MS = 5000;

/** @type {Promise<string> | null} */
let handFontCss = null;

/**
 * `@font-face` rule with the hand-drawn font inlined, or "" when it cannot be
 * fetched (offline). Labels then use the next font in the stack.
 * @returns {Promise<string>}
 */
function loadHandFontCss() {
  handFontCss ??= (async () => {
    const res = await fetch(HAND_FONT.url, {
      integrity: HAND_FONT.integrity,
      signal: AbortSignal.timeout(FONT_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Font request failed: ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const binary = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
    return `@font-face{font-family:"${HAND_FONT.family}";src:url(data:font/woff2;base64,${btoa(binary)}) format("woff2")}`;
  })().catch(() => {
    handFontCss = null; // Try again on the next export.
    return "";
  });
  return handFontCss;
}

/**
 * @param {SVGSVGElement} svg
 * @returns {SVGSVGElement}
 */
function cloneWithStyles(svg) {
  const clone = /** @type {SVGSVGElement} */ (svg.cloneNode(true));
  const sources = [svg, ...svg.querySelectorAll("*")];
  const targets = [clone, ...clone.querySelectorAll("*")];
  sources.forEach((source, i) => {
    const target = /** @type {SVGElement | HTMLElement} */ (targets[i]);
    const cs = getComputedStyle(source);
    const isHtml = source.namespaceURI !== SVG_NS;
    for (const prop of isHtml
      ? [...COPIED_PROPS, ...COPIED_HTML_PROPS]
      : COPIED_PROPS) {
      const value = cs.getPropertyValue(prop);
      if (value) target.style.setProperty(prop, value);
    }
    // Wrapped labels are fixed-width tables; other boxes size themselves.
    if (isHtml && cs.display === "table") {
      target.style.setProperty("width", cs.width);
    }
    if (source.localName === "foreignObject") {
      target.style.setProperty("overflow", "visible");
    }
  });
  return clone;
}

/** Solid page color under themes whose preview background is see-through. */
const THEME_BASE = { fancy: "#062436", zen: "#0b1c24" };

/**
 * Colors to paint behind the diagram, bottom first, so light text from a dark
 * theme stays readable on a white page.
 * @param {Element} host
 * @returns {string[]}
 */
function backgroundsBehind(host) {
  const root = host.ownerDocument.documentElement;
  const vars = getComputedStyle(root);
  const dark = vars.getPropertyValue("--color-scheme").trim() === "dark";
  const base =
    THEME_BASE[document.documentElement.dataset.theme || ""] ||
    (dark ? "#000000" : "#ffffff");
  const layers = [vars.getPropertyValue("--preview-bg").trim()];
  layers.push(getComputedStyle(host).backgroundColor);
  return [base, ...layers.filter(Boolean)];
}

/**
 * @param {Element} host `.mermaid` element
 * @returns {Promise<import("./export-blocks.js").DiagramImage | null>}
 */
async function rasterizeDiagram(host) {
  const svg = /** @type {SVGSVGElement | null} */ (
    host.querySelector(":scope > svg")
  );
  if (!svg) return null;
  const box = svg.viewBox?.baseVal;
  const rect = svg.getBoundingClientRect();
  const width = box?.width || rect.width;
  const height = box?.height || rect.height;
  if (!(width > 0 && height > 0)) return null;

  const scale = Math.min(
    SCALE,
    MAX_SIDE / width,
    MAX_SIDE / height,
    Math.sqrt(MAX_AREA / (width * height)),
  );
  const pixelWidth = Math.max(1, Math.floor(width * scale));
  const pixelHeight = Math.max(1, Math.floor(height * scale));

  const clone = cloneWithStyles(svg);
  clone.style.removeProperty("max-width");
  clone.setAttribute("width", String(pixelWidth));
  clone.setAttribute("height", String(pixelHeight));
  clone.setAttribute("preserveAspectRatio", "none");
  if (!box?.width) clone.setAttribute("viewBox", `0 0 ${width} ${height}`);
  // Web fonts loaded by the page are not available inside an SVG image.
  if (getComputedStyle(svg).fontFamily.includes(HAND_FONT.family)) {
    const style = document.createElementNS(SVG_NS, "style");
    style.textContent = await loadHandFontCss();
    clone.prepend(style);
  }

  const image = new Image();
  // A data: URL, because Chrome blocks reading back a canvas that drew a
  // blob: SVG containing <foreignObject>.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    new XMLSerializer().serializeToString(clone),
  )}`;
  await image.decode();

  const canvas = document.createElement("canvas");
  canvas.width = pixelWidth;
  canvas.height = pixelHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  for (const color of backgroundsBehind(host)) {
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, pixelWidth, pixelHeight);
  }
  ctx.drawImage(image, 0, 0, pixelWidth, pixelHeight);
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) return null;
  const png = new Uint8Array(await blob.arrayBuffer());
  return { png, width, height, pixelWidth, pixelHeight };
}

/**
 * One entry per `.mermaid` element, in document order. Diagrams that are not
 * rendered or cannot be drawn are `null`, and export as text instead.
 * @param {Element} previewEl
 * @returns {Promise<(import("./export-blocks.js").DiagramImage | null)[]>}
 */
export async function rasterizeMermaidDiagrams(previewEl) {
  const images = [];
  // One at a time: each canvas can take tens of megabytes.
  for (const host of previewEl.querySelectorAll(".mermaid")) {
    images.push(await rasterizeDiagram(host).catch(() => null));
  }
  return images;
}
