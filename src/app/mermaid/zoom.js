import { patchElementDecls } from "../../lib/doc-style.js";
import {
  isSameDocumentHref,
  openSafeExternalUrl,
} from "../../lib/link-targets.js";
import { trustedStaticHtml, writeTrustedHtml } from "../../lib/trusted-html.js";
import {
  buildPreviewFrameCsp,
  MERMAID_ZOOM_BTN_SVG,
  MERMAID_ZOOM_FRAME_SANDBOX,
  MERMAID_ZOOM_STEP,
} from "../constants.js";
import { hooks } from "../hooks.js";
import {
  mermaidSources,
  mermaidZoomCloseBtn,
  mermaidZoomDialog,
  mermaidZoomInBtn,
  mermaidZoomLevel,
  mermaidZoomOutBtn,
  mermaidZoomResetBtn,
  mermaidZoomStage,
  preview,
  state,
} from "../state.js";
import {
  adoptZoomStageCss,
  clampMermaidZoom,
  mermaidZoomDialogHeightPx,
  mermaidZoomStageFitWidth,
  mermaidZoomViewBox,
  zoomStageCssText,
  zoomStageVariableDeclarations,
} from "./zoom-utils.js";

export {
  clampMermaidZoom,
  mermaidZoomDialogHeightPx,
  mermaidZoomStageFitWidth,
  mermaidZoomViewBox,
};

/** Mermaid source for the open diagram, used to re-layout at the stage width. */
let zoomSource = "";
/** Bumps on close / new open so a stale sandbox render cannot remount. */
let zoomRelayoutGen = 0;
/** Last stage width used for a successful zoom re-layout. */
let zoomRenderedW = 0;
/** @type {ReturnType<typeof setTimeout> | 0} */
let zoomResizeTimer = 0;

/** @returns {Document | null} */
function zoomStageDocument() {
  const frame = mermaidZoomStage;
  if (frame?.tagName !== "IFRAME") return null;
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
}

/** @returns {SVGSVGElement | null} */
function zoomStageSvg() {
  const svg = zoomStageDocument()?.querySelector(".mermaid-zoom-scaler > svg");
  if (svg?.namespaceURI !== "http://www.w3.org/2000/svg") return null;
  return /** @type {SVGSVGElement} */ (svg);
}

/**
 * Reset the no-script zoom iframe and return its document for writing.
 * Theme CSS is adopted, not written as `<style>`: this frame inherits the
 * parent `style-src 'self'` policy, which blocks inline styles.
 * @returns {Document | null}
 */
function prepareZoomStageDocument() {
  const frame = mermaidZoomStage;
  if (frame?.tagName !== "IFRAME") return null;
  if (frame.getAttribute("sandbox") !== MERMAID_ZOOM_FRAME_SANDBOX) {
    frame.setAttribute("sandbox", MERMAID_ZOOM_FRAME_SANDBOX);
  }
  const doc = frame.contentDocument;
  if (!doc) return null;
  const csp = buildPreviewFrameCsp(window.location.origin).replaceAll(
    '"',
    "&quot;",
  );
  doc.open();
  writeTrustedHtml(
    doc,
    '<!DOCTYPE html><html lang="en"><head>' +
      '<meta charset="UTF-8" />' +
      '<meta http-equiv="Content-Security-Policy" content="' +
      csp +
      '" />' +
      "</head><body></body></html>",
  );
  doc.close();
  // open() can replace the document object; style the one now in the frame.
  const live = frame.contentDocument;
  if (!live?.body) return null;
  const css = zoomStageCssText(
    zoomStageVariableDeclarations(getComputedStyle(document.documentElement)),
  );
  if (!adoptZoomStageCss(live, css)) {
    const style = live.createElement("style");
    style.textContent = css;
    live.head?.appendChild(style);
  }
  bindZoomStageLeavingLinks(live);
  return live;
}

/**
 * Cancel leaving zoom-stage links and open them from the parent allowlist.
 * @param {MouseEvent} e
 */
function handleZoomStageLinkClick(e) {
  if (e.defaultPrevented) return;
  const rawTarget = /** @type {Element | null} */ (e.target);
  const anchor = rawTarget?.closest?.("a[href]");
  if (!anchor) return;
  const href = anchor.getAttribute("href");
  if (isSameDocumentHref(href)) return;
  e.preventDefault();
  openSafeExternalUrl(href, window.location.href);
}

/**
 * @param {Document} doc
 */
function bindZoomStageLeavingLinks(doc) {
  if (
    !doc?.documentElement ||
    doc.documentElement.dataset.mdLinkBridge === "1"
  ) {
    return;
  }
  doc.documentElement.dataset.mdLinkBridge = "1";
  doc.addEventListener("click", handleZoomStageLinkClick);
  doc.addEventListener("auxclick", handleZoomStageLinkClick);
}

export function ensureMermaidZoomControls(host) {
  if (!host.querySelector(":scope > svg")) {
    host.querySelector(".mermaid-zoom-btn")?.remove();
    return;
  }
  if (host.querySelector(":scope > .mermaid-zoom-btn")) return;
  const doc = host.ownerDocument;
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "mermaid-zoom-btn";
  btn.title = "Zoom diagram";
  btn.setAttribute("aria-label", "Zoom diagram");
  btn.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedStaticHtml(MERMAID_ZOOM_BTN_SVG, doc)
  );
  host.appendChild(btn);
}

/**
 * Size the dialog to min(toolbar + diagram, 95vh). Large monitors used to cap
 * at 52rem, which clipped tall diagrams; short diagrams should not leave a
 * huge empty frame.
 */
export function syncMermaidZoomDialogHeight() {
  if (!mermaidZoomDialog?.open) return;
  const toolbar = mermaidZoomDialog.querySelector(".mermaid-zoom-toolbar");
  const toolbarH = toolbar?.getBoundingClientRect().height || 0;
  const stageDoc = zoomStageDocument();
  const contentH =
    stageDoc?.body?.scrollHeight ||
    zoomStageSvg()?.getBoundingClientRect().height ||
    0;
  const h = mermaidZoomDialogHeightPx({
    toolbarH,
    contentH,
    viewportH: window.innerHeight,
    maxVh: 0.95,
  });
  if (!(h > 0)) return;
  patchElementDecls(mermaidZoomDialog, { height: `${h}px` });
}

/**
 * Stage content width used as 100% zoom. Independent of the preview pane.
 * @returns {number}
 */
export function measureMermaidZoomFitWidth() {
  const stageW = mermaidZoomStage?.clientWidth || 0;
  const doc = zoomStageDocument();
  let padX = 0;
  if (doc?.body && doc.defaultView) {
    const cs = doc.defaultView.getComputedStyle(doc.body);
    padX =
      (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  }
  return mermaidZoomStageFitWidth(stageW, padX);
}

/** Point 100% zoom at the current stage width. */
export function syncMermaidZoomBaseToStage() {
  const fitW = measureMermaidZoomFitWidth();
  if (fitW > 0) state.mermaidZoomBaseW = fitW;
  return state.mermaidZoomBaseW;
}

/**
 * Scale by SVG viewport width (keep viewBox; height:auto). Avoid CSS
 * transform: scale — browsers often rasterize that layer and the diagram
 * looks blurry when zoomed. Use constructable decls: `element.style` is
 * blocked by the inherited `style-src 'self'` policy on this about:blank frame.
 */
export function applyMermaidZoom() {
  const svg = zoomStageSvg();
  if (!svg) return;
  if (!(state.mermaidZoomBaseW > 0)) return;
  state.mermaidZoomFactor = clampMermaidZoom(state.mermaidZoomFactor);
  const w = state.mermaidZoomBaseW * state.mermaidZoomFactor;
  // !important: Mermaid lifts max-width onto `#mermaid-N…` rules that beat a
  // plain class; element.style is a CSP no-op on this about:blank frame.
  patchElementDecls(svg, {
    "max-width": "none !important",
    width: `${w}px !important`,
    height: "auto !important",
  });
  svg.setAttribute("width", String(Math.round(w)));
  svg.removeAttribute("height");
  if (mermaidZoomLevel) {
    mermaidZoomLevel.textContent = `${Math.round(state.mermaidZoomFactor * 100)}%`;
  }
  syncMermaidZoomDialogHeight();
}

/** Reset to 100%: the diagram fills the zoom stage / window width. */
export function fitMermaidZoom() {
  if (!mermaidZoomStage) return;
  syncMermaidZoomBaseToStage();
  if (!(state.mermaidZoomBaseW > 0)) return;
  state.mermaidZoomFactor = 1;
  applyMermaidZoom();
}

/**
 * Install a sanitized SVG into the zoom stage and keep its viewBox.
 * @param {Document} stageDoc
 * @param {SVGSVGElement} svg
 * @param {number} fallbackW
 * @param {number} fallbackH
 */
function mountZoomSvg(stageDoc, svg, fallbackW, fallbackH) {
  svg.setAttribute("viewBox", mermaidZoomViewBox(svg, fallbackW, fallbackH));
  const displayW =
    state.mermaidZoomBaseW > 0 ? state.mermaidZoomBaseW : fallbackW;
  patchElementDecls(svg, {
    "max-width": "none !important",
    width: `${displayW}px !important`,
    height: "auto !important",
  });
  svg.setAttribute("width", String(Math.round(displayW)));
  svg.removeAttribute("height");
  const scaler = stageDoc.createElement("div");
  scaler.className = "mermaid-zoom-scaler";
  scaler.appendChild(svg);
  // Replace only the diagram host so a later re-layout cannot wipe other
  // stage content (dialog-height measurement uses that).
  const prev = stageDoc.body.querySelector(":scope > .mermaid-zoom-scaler");
  if (prev) prev.replaceWith(scaler);
  else stageDoc.body.replaceChildren(scaler);
}

/**
 * Re-render the open diagram at the zoom stage width so gantt (etc.) layout
 * matches the full-width view instead of the preview pane.
 */
export async function relayoutMermaidZoomDiagram() {
  if (!mermaidZoomDialog?.open || !zoomSource) return;
  const width = Math.round(syncMermaidZoomBaseToStage());
  if (!(width > 0)) return;
  if (zoomRenderedW > 0 && Math.abs(width - zoomRenderedW) < 8) return;
  const gen = ++zoomRelayoutGen;
  try {
    const rendered = await hooks.renderMermaidInSandbox(
      [{ source: zoomSource, width }],
      { sketch: Boolean(hooks.mermaidNeedsSketch?.()) },
    );
    if (gen !== zoomRelayoutGen || !mermaidZoomDialog?.open) return;
    const stageDoc = zoomStageDocument();
    if (!stageDoc?.body) return;
    const result = rendered?.[0];
    const svg = hooks.adoptSandboxMermaidSvg?.(result, stageDoc);
    if (!svg) return;
    mountZoomSvg(stageDoc, svg, width, 0);
    const live = zoomStageSvg();
    if (!live) return;
    if (result?.sourceSize) {
      hooks.finishSketchedMermaidSvg?.(live, result.sourceSize);
    }
    hooks.fitMermaidDiagramTitle?.(live);
    hooks.adoptMermaidSvgStyles?.(live);
    hooks.linkMermaidSvgClicks?.(live, zoomSource);
    zoomRenderedW = width;
    applyMermaidZoom();
  } catch {
    /* keep the cloned preview SVG */
  }
}

function scheduleMermaidZoomRelayout() {
  window.clearTimeout(zoomResizeTimer);
  zoomResizeTimer = window.setTimeout(() => {
    zoomResizeTimer = 0;
    void relayoutMermaidZoomDiagram();
  }, 220);
}

function onMermaidZoomViewportResize() {
  if (!mermaidZoomDialog?.open) return;
  syncMermaidZoomBaseToStage();
  applyMermaidZoom();
  scheduleMermaidZoomRelayout();
}

/**
 * Open the zoom dialog for a Mermaid host. Scales only that diagram so text
 * stays readable without changing the rest of the preview.
 * @param {HTMLElement} host
 */
export function openMermaidZoom(host) {
  if (!mermaidZoomDialog || !mermaidZoomStage) return;
  const srcSvg = host.querySelector(":scope > svg");
  if (!srcSvg) return;

  const pre = srcSvg.getBoundingClientRect();
  const fallbackW = pre.width > 0 ? pre.width : 400;
  state.mermaidZoomBaseW = fallbackW;
  state.mermaidZoomBaseH = Math.max(pre.height, 0);
  state.mermaidZoomFactor = 1;
  zoomSource = mermaidSources.get(host) ?? "";
  zoomRenderedW = 0;
  zoomRelayoutGen += 1;

  const stageDoc = prepareZoomStageDocument();
  if (!stageDoc?.body) return;

  // Re-sanitize into the zoom iframe document — never import preview nodes
  // directly into a scriptable browsing context.
  const clone =
    hooks.resanitizeMermaidSvgForZoom?.(srcSvg, stageDoc) ||
    /** @type {SVGSVGElement | null} */ (null);
  if (!clone) return;

  // Keep (or synthesize) viewBox; zoom changes display width/height so the
  // browser re-rasters vectors + foreignObject labels crisply together.
  mountZoomSvg(stageDoc, clone, fallbackW, state.mermaidZoomBaseH);

  // Label margins: ZOOM_STAGE_LAYOUT_CSS sets these via the adopted sheet
  // (`element.style` is a CSP no-op on this frame).

  mermaidZoomDialog.showModal();
  // showModal is required before the stage has a width. 100% is that width,
  // not the preview pane size.
  fitMermaidZoom();
  // showModal is required before sync (it no-ops while closed). Shrink off the
  // CSS 95vh fallback ASAP; rAF below re-measures after layout/fit.
  syncMermaidZoomDialogHeight();

  // Keys/wheel over the SVG stay inside the iframe — listen there.
  // Focus is moved to the stage after open, so Escape would not reach the
  // dialog's native cancel path without this.
  stageDoc.addEventListener(
    "wheel",
    (e) => {
      if (!mermaidZoomDialog?.open) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      stepMermaidZoom(e.deltaY < 0 ? MERMAID_ZOOM_STEP : -MERMAID_ZOOM_STEP);
    },
    { passive: false },
  );
  stageDoc.addEventListener("keydown", (e) => {
    if (!mermaidZoomDialog?.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeMermaidZoom();
      return;
    }
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      stepMermaidZoom(MERMAID_ZOOM_STEP);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      stepMermaidZoom(-MERMAID_ZOOM_STEP);
    } else if (e.key === "0" && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      fitMermaidZoom();
    }
  });

  // After layout, lock 100% to the stage width and re-render at that width
  // so fluid diagrams are not a stretched preview-pane layout.
  requestAnimationFrame(() => {
    if (!mermaidZoomDialog?.open) return;
    const laidOut = zoomStageSvg()?.getBoundingClientRect().height;
    if (laidOut && laidOut > 0) state.mermaidZoomBaseH = laidOut;
    fitMermaidZoom();
    syncMermaidZoomDialogHeight();
    mermaidZoomStage.focus({ preventScroll: true });
    void relayoutMermaidZoomDiagram();
  });
}

export function closeMermaidZoom() {
  if (!mermaidZoomDialog?.open) return;
  mermaidZoomDialog.close();
}

export function onMermaidZoomDialogClose() {
  zoomRelayoutGen += 1;
  zoomSource = "";
  zoomRenderedW = 0;
  window.clearTimeout(zoomResizeTimer);
  zoomResizeTimer = 0;
  const doc = zoomStageDocument();
  doc?.body?.replaceChildren();
  state.mermaidZoomBaseW = 0;
  state.mermaidZoomBaseH = 0;
  state.mermaidZoomFactor = 1;
  if (mermaidZoomDialog) {
    patchElementDecls(mermaidZoomDialog, { height: "" });
  }
}

export function stepMermaidZoom(delta) {
  state.mermaidZoomFactor = clampMermaidZoom(state.mermaidZoomFactor + delta);
  applyMermaidZoom();
}

export function setupMermaidZoom() {
  preview?.addEventListener("click", (e) => {
    const btn = e.target.closest(".mermaid-zoom-btn");
    if (!btn || !preview.contains(btn)) return;
    e.preventDefault();
    e.stopPropagation();
    const host = btn.closest(".mermaid");
    if (host) openMermaidZoom(host);
  });

  mermaidZoomInBtn?.addEventListener("click", () =>
    stepMermaidZoom(MERMAID_ZOOM_STEP),
  );
  mermaidZoomOutBtn?.addEventListener("click", () =>
    stepMermaidZoom(-MERMAID_ZOOM_STEP),
  );
  mermaidZoomResetBtn?.addEventListener("click", () => fitMermaidZoom());
  mermaidZoomCloseBtn?.addEventListener("click", () => closeMermaidZoom());
  mermaidZoomDialog?.addEventListener("close", onMermaidZoomDialogClose);
  window.addEventListener("resize", onMermaidZoomViewportResize);
  mermaidZoomDialog?.addEventListener("click", (e) => {
    // Click on the dialog frame (not toolbar/stage) closes — same as backdrop intent
    // when the dialog is sized under the viewport.
    if (e.target === mermaidZoomDialog) closeMermaidZoom();
  });
  mermaidZoomDialog?.addEventListener("keydown", (e) => {
    if (!mermaidZoomDialog.open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeMermaidZoom();
      return;
    }
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      stepMermaidZoom(MERMAID_ZOOM_STEP);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      stepMermaidZoom(-MERMAID_ZOOM_STEP);
    } else if (e.key === "0" && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      fitMermaidZoom();
    }
  });
}

hooks.ensureMermaidZoomControls = ensureMermaidZoomControls;
hooks.clampMermaidZoom = clampMermaidZoom;
hooks.mermaidZoomDialogHeightPx = mermaidZoomDialogHeightPx;
hooks.mermaidZoomViewBox = mermaidZoomViewBox;
hooks.syncMermaidZoomDialogHeight = syncMermaidZoomDialogHeight;
hooks.applyMermaidZoom = applyMermaidZoom;
hooks.fitMermaidZoom = fitMermaidZoom;
hooks.openMermaidZoom = openMermaidZoom;
hooks.closeMermaidZoom = closeMermaidZoom;
hooks.onMermaidZoomDialogClose = onMermaidZoomDialogClose;
hooks.stepMermaidZoom = stepMermaidZoom;
hooks.setupMermaidZoom = setupMermaidZoom;
