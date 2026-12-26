import { setRootVars } from "../lib/dynamic-style.js";
import { writeTrustedHtml } from "../lib/trusted-html.js";
import {
  buildPreviewFrameCsp,
  PREVIEW_FRAME_CSP,
  PREVIEW_FRAME_SANDBOX,
} from "./constants.js";
import { loadedFilesHost } from "./files-load.js";
import { hooks } from "./hooks.js";
import { loadedMermaidHost, loadMermaidHost } from "./mermaid-load.js";
import { measurePreviewFrameContentHeight } from "./preview-frame-height.js";
import { adoptPreviewFrameReset } from "./preview-frame-reset.js";
import {
  preview,
  previewFrame,
  previewPane,
  setPreviewElement,
  state,
} from "./state.js";
import {
  isPreviewScrollKey,
  markPreviewUserScroll,
  resyncAfterPreviewLayout,
} from "./sync-scroll.js";
import { isSameDocumentHref, openSafeExternalUrl } from "./vendor-deps.js";

export {
  buildPreviewFrameCsp,
  measurePreviewFrameContentHeight,
  PREVIEW_FRAME_CSP,
  PREVIEW_FRAME_SANDBOX,
};

/** @type {number} */
let heightRaf = 0;
/** @type {ResizeObserver | null} */
let previewResizeObserver = null;

/**
 * Prefer the parent document's already-rewritten stylesheet URL so production
 * hashed names (e.g. `styles.abc123.css`) work; fall back for plain src serving.
 * @returns {string}
 */
export function resolvePreviewStylesheetHref() {
  const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
  const main = links.find((link) => {
    if (link.id === "zen-theme-css") return false;
    if (link.media === "print") return false;
    const href = link.getAttribute("href") || "";
    if (/print/i.test(href)) return false;
    return Boolean(link.href);
  });
  if (main?.href) return main.href;
  return new URL("styles/styles.css", document.baseURI).href;
}

/**
 * Mirror the lazy Zen stylesheet into the sandboxed preview document.
 * Theme tokens for `data-theme="zen"` live only in zen.css.
 */
function syncPreviewFrameZenCss() {
  const doc = previewFrame?.contentDocument;
  if (!doc?.head) return;
  const parentZen = document.getElementById("zen-theme-css");
  let frameZen = doc.getElementById("zen-theme-css");
  if (parentZen?.href) {
    if (!frameZen) {
      frameZen = doc.createElement("link");
      frameZen.id = "zen-theme-css";
      frameZen.rel = "stylesheet";
      doc.head.appendChild(frameZen);
      frameZen.addEventListener("load", () => schedulePreviewFrameHeight());
      frameZen.addEventListener("error", () => schedulePreviewFrameHeight());
    }
    if (frameZen.href !== parentZen.href) {
      frameZen.href = parentZen.href;
    }
  } else if (frameZen) {
    frameZen.remove();
  }
}

/**
 * Mirror the parent print stylesheet into the preview frame.
 * Parent print.css cannot style iframe content across the frame boundary.
 */
function syncPreviewFramePrintCss() {
  const doc = previewFrame?.contentDocument;
  if (!doc?.head) return;
  const parentPrint = [
    ...document.querySelectorAll('link[rel="stylesheet"]'),
  ].find((link) => {
    if (link.media === "print") return true;
    return /print/i.test(link.getAttribute("href") || "");
  });
  let framePrint = doc.getElementById("print-css");
  if (parentPrint?.href) {
    if (!framePrint) {
      framePrint = doc.createElement("link");
      framePrint.id = "print-css";
      framePrint.rel = "stylesheet";
      framePrint.media = "print";
      doc.head.appendChild(framePrint);
    }
    if (framePrint.href !== parentPrint.href) {
      framePrint.href = parentPrint.href;
    }
    if (framePrint.media !== "print") framePrint.media = "print";
    // Keep print last among stylesheets for cascade against theme overrides.
    if (framePrint.nextSibling) doc.head.appendChild(framePrint);
  } else if (framePrint) {
    framePrint.remove();
  }
}

/**
 * Mirror drawer-open / drawer-dragging onto the preview root so touch-action
 * rules inside the frame match the parent panes (selectors cannot pierce the
 * iframe boundary).
 */
export function syncPreviewFrameDrawerGesture() {
  const dst = previewFrame?.contentDocument?.documentElement;
  if (!dst) return;
  dst.classList.toggle(
    "files-drawer-open",
    document.body.classList.contains("files-drawer-open"),
  );
  dst.classList.toggle(
    "files-drawer-dragging",
    document.body.classList.contains("files-drawer-dragging"),
  );
}

/**
 * Copy parent chrome attrs that preview CSS selectors depend on.
 */
export function syncPreviewFrameChrome() {
  const doc = previewFrame?.contentDocument;
  if (!doc?.documentElement) return;
  const src = document.documentElement;
  const dst = doc.documentElement;
  dst.classList.add("md-preview-frame");
  for (const key of ["theme", "view", "mermaidLook", "lineWrap"]) {
    const value = src.dataset[key];
    if (value == null || value === "") delete dst.dataset[key];
    else dst.dataset[key] = value;
  }
  syncPreviewFrameDrawerGesture();
  syncPreviewFrameZenCss();
  // Print must come after zen.css so equal-specificity print rules win in
  // @media print (zen tokens are not print-wrapped).
  syncPreviewFramePrintCss();
  // Transparency is in the adopted reset sheet. This about:blank frame
  // inherits style-src 'self', so element.style is blocked and would only
  // log a CSP violation.
}

/**
 * Size the iframe to its content so #preview-pane remains the scroll container.
 */
export function syncPreviewFrameHeight() {
  const frame = previewFrame;
  const doc = frame?.contentDocument;
  if (!frame || !doc?.documentElement) return;
  const height = measurePreviewFrameContentHeight(doc);
  const prevWidth = Number(frame.dataset.mdFrameWidth || 0);
  const nextWidth = frame.getBoundingClientRect().width;
  const nextHeight = `${height}px`;
  if (frame.dataset.mdFrameHeight !== nextHeight) {
    frame.dataset.mdFrameHeight = nextHeight;
    setRootVars({ "--preview-frame-height": nextHeight });
  }
  frame.dataset.mdFrameWidth = String(nextWidth);
  // Width recovery (narrow → readable) must retry Mermaid hosts left pending.
  if (
    Math.abs(nextWidth - prevWidth) >= 8 &&
    preview?.querySelector?.(".mermaid[data-pending]")
  ) {
    loadedMermaidHost()?.schedulePendingMermaidRender();
  }
}

/**
 * After iframe content height changes (images decode, Mermaid SVG layout),
 * re-run caret reveal so editor-driven sync is not stuck on pre-settle
 * offsets. Skip while the preview pane is the active sync driver.
 */
function maybeRevealPreviewAfterHeightSettle() {
  if (!state.syncScrollEnabled) return;
  // Echo of an editor-from-preview map; a preview the user leads still needs
  // its anchor restored and the editor re-mapped with settled geometry.
  if (
    state.syncScrollDriver === "preview" &&
    state.syncScrollLeader !== "preview"
  ) {
    return;
  }
  // Reveal now with settled height. Cancel any caret RAF queued before layout
  // finished (image decode / Mermaid) so it cannot run against stale offsets.
  if (state.caretRevealRaf) {
    cancelAnimationFrame(state.caretRevealRaf);
    state.caretRevealRaf = 0;
  }
  // Bypass same-line skip so settle still re-reveals after geometry changes.
  state.lastCaretRevealLine = 0;
  // Drops anchors measured before the image/Mermaid height change. When the
  // editor leads, it refreshes the editor driver lock (image decode can outlast
  // the 80ms unlock) and re-aligns to the editor viewport before caret reveal,
  // so an EOF caret is not pinned to the bottom.
  resyncAfterPreviewLayout();
}

export function schedulePreviewFrameHeight() {
  if (heightRaf) cancelAnimationFrame(heightRaf);
  heightRaf = requestAnimationFrame(() => {
    heightRaf = 0;
    syncPreviewFrameHeight();
    // Stylesheets / Mermaid SVGs often settle one frame later.
    requestAnimationFrame(() => {
      syncPreviewFrameHeight();
      maybeRevealPreviewAfterHeightSettle();
    });
  });
}

/**
 * New images (src changed, or a rebuilt block) still decode asynchronously.
 * Bind load/error/decode so height (and caret reveal) re-settle after the
 * large base64 image (and any others) finish decoding.
 */
export function bindPreviewMediaHeightSettle(root) {
  if (!root) return;
  for (const img of root.querySelectorAll("img")) {
    if (img.dataset.mdHeightBound === "1") continue;
    img.dataset.mdHeightBound = "1";
    const kick = () => schedulePreviewFrameHeight();
    if (img.complete) {
      if (typeof img.decode === "function") {
        img.decode().then(kick, kick);
      } else {
        kick();
      }
      continue;
    }
    img.addEventListener("load", kick, { once: true });
    img.addEventListener("error", kick, { once: true });
  }
}

/**
 * Create the sandboxed preview document and bind `preview` to the inner article.
 * Must run before any code that reads or writes `preview`.
 */
export function initPreviewFrame() {
  const frame = previewFrame;
  if (!frame) {
    throw new Error("Missing #preview-frame");
  }

  frame.setAttribute("sandbox", PREVIEW_FRAME_SANDBOX);
  frame.setAttribute(
    "title",
    frame.getAttribute("title") || "Rendered preview",
  );

  const doc = frame.contentDocument;
  if (!doc) {
    throw new Error("Preview frame document unavailable");
  }

  const cssHref = resolvePreviewStylesheetHref()
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
  // Include location.origin: Firefox treats this srcless frame as about:blank,
  // so style-src 'self' alone does not allow https://…/styles.*.css.
  const frameCsp = buildPreviewFrameCsp();

  doc.open();
  writeTrustedHtml(
    doc,
    `<!DOCTYPE html>
<html lang="en" class="md-preview-frame">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${frameCsp}">
  <link rel="stylesheet" href="${cssHref}">
</head>
<body>
  <article class="preview" id="preview"></article>
</body>
</html>`,
  );
  doc.close();
  // open() can replace the document. Parent style-src 'self' blocks a written
  // <style> and element.style here; the constructable reset sheet does not.
  const live = frame.contentDocument;
  if (!live) {
    throw new Error("Preview frame document unavailable");
  }
  adoptPreviewFrameReset(live);

  const article = live.getElementById("preview");
  if (!article) {
    throw new Error("Preview article missing inside frame");
  }
  setPreviewElement(article);
  syncPreviewFrameChrome();

  if (previewResizeObserver) {
    previewResizeObserver.disconnect();
    previewResizeObserver = null;
  }
  if (typeof ResizeObserver === "function") {
    previewResizeObserver = new ResizeObserver(() => {
      schedulePreviewFrameHeight();
      // Frame width changes (e.g. narrow-host tests / splitter) must retry
      // deferred Mermaid hosts that were skipped while too narrow.
      void loadMermaidHost().then((mermaid) => mermaid.scheduleMermaidScale());
    });
    previewResizeObserver.observe(article);
    if (live.body) previewResizeObserver.observe(live.body);
    previewResizeObserver.observe(frame);
  }

  const link = live.querySelector('link[rel="stylesheet"]:not(#zen-theme-css)');
  if (link) {
    link.addEventListener("load", () => schedulePreviewFrameHeight());
    link.addEventListener("error", () => schedulePreviewFrameHeight());
  }

  bindPreviewFrameInputBridge(doc);
  schedulePreviewFrameHeight();

  // Chrome DevTools instruments every frame; the no-scripts sandbox blocks that
  // and logs "Blocked script execution … allow-scripts". Visible only with the
  // console open — not an app failure. We cannot suppress Chrome's own line.
  console.info(
    '[md-editor] Preview/zoom iframes omit allow-scripts on purpose. Chrome DevTools may log a single "Blocked script execution" for each of those frames; that is DevTools-only and safe to ignore.',
  );
}

/**
 * Open leaving preview links from the parent window.
 * Hash / empty hrefs stay in-frame; only allowlisted schemes are opened.
 * Cancels click and auxclick so middle-click cannot navigate the frame.
 * @param {MouseEvent} e
 */
function handlePreviewLinkClick(e) {
  if (e.defaultPrevented) return;
  const rawTarget = /** @type {Element | null} */ (e.target);
  const anchor = rawTarget?.closest?.("a[href]");
  if (!anchor) return;
  const href = anchor.getAttribute("href");
  if (isSameDocumentHref(href)) return;
  // Cancel the frame navigation/popup attempt; open from the embedder instead.
  e.preventDefault();
  openSafeExternalUrl(href, window.location.href);
}

/**
 * Re-dispatch a pointer event onto #preview-pane so parent listeners (present
 * swipe on the pane, drawer dismiss on #panes via bubble) see iframe gestures.
 *
 * Security: copies pointer geometry only (no DOM, HTML, or URLs). Listeners are
 * registered by the parent on this scriptless frame (`script-src 'none'`, sandbox
 * without `allow-scripts`), so rendered Markdown cannot forge or hook these.
 * @param {PointerEvent} e
 * @param {string} type
 */
function forwardPreviewPointer(e, type) {
  if (!previewPane) return;
  previewPane.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      clientX: e.clientX,
      clientY: e.clientY,
      button: e.button,
      buttons: e.buttons,
      isPrimary: e.isPrimary,
    }),
  );
}

/**
 * Parent listeners on #preview-pane do not see events inside the iframe.
 * Forward wheel so the pane still scrolls, re-fire present swipe pointers and
 * stacked drawer-dismiss moves, dismiss chrome menus on click (parent document
 * click never fires here), route keyboard shortcuts (Cmd/Ctrl+O, etc.) through
 * the parent handler, and bind file-drop so the drop overlay still appears over
 * the preview.
 * @param {Document} doc
 */
function bindPreviewFrameInputBridge(doc) {
  if (doc.documentElement.dataset.mdInputBridge === "1") return;
  doc.documentElement.dataset.mdInputBridge = "1";

  // Keys stay in this browsing context while the frame is focused; without this
  // bridge, Cmd/Ctrl+O and other app shortcuts appear to fail "most of the time"
  // after clicking the preview.
  doc.addEventListener("keydown", (e) => {
    if (isPreviewScrollKey(e)) markPreviewUserScroll();
    hooks.handleAppKeydown?.(e);
  });

  // File drags over this frame never reach window listeners on the parent.
  loadedFilesHost()?.bindFileDropTarget(doc);

  // Toolbar/format dropdowns listen for outside clicks on the parent document;
  // clicks in this frame never reach that listener, so menus would stick open.
  // External anchors also need the parent: sandbox omits allow-popups, so
  // target=_blank cannot open from inside the frame.
  doc.addEventListener("click", (e) => {
    hooks.closeOverflowMenu?.();
    loadedFilesHost()?.closeFilesContextMenu();
    handlePreviewLinkClick(e);
  });
  doc.addEventListener("auxclick", (e) => {
    handlePreviewLinkClick(e);
  });

  doc.addEventListener(
    "wheel",
    (e) => {
      if (!previewPane || e.ctrlKey || e.metaKey) return;
      markPreviewUserScroll();
      // Auto-height frame does not scroll itself; keep #preview-pane as scroller.
      previewPane.scrollTop += e.deltaY;
      previewPane.scrollLeft += e.deltaX;
      e.preventDefault();
    },
    { passive: false },
  );

  // Present-mode swipe + drawer dismiss start/end on parent panes via bubble.
  for (const type of /** @type {const} */ ([
    "pointerdown",
    "pointerup",
    "pointercancel",
  ])) {
    doc.addEventListener(
      type,
      (e) => {
        forwardPreviewPointer(e, type);
      },
      { passive: true },
    );
  }

  // Drawer dismiss also needs moves; parent setPointerCapture cannot retarget
  // pointers that started inside this frame, so keep forwarding and lock scroll
  // once the gesture is claimed.
  doc.addEventListener(
    "pointermove",
    (e) => {
      forwardPreviewPointer(e, "pointermove");
      if (state.drawerCloseDrag?.active) e.preventDefault();
    },
    { passive: false },
  );
}

hooks.initPreviewFrame = initPreviewFrame;
hooks.syncPreviewFrameChrome = syncPreviewFrameChrome;
hooks.syncPreviewFrameDrawerGesture = syncPreviewFrameDrawerGesture;
hooks.measurePreviewFrameContentHeight = measurePreviewFrameContentHeight;
hooks.syncPreviewFrameHeight = syncPreviewFrameHeight;
hooks.schedulePreviewFrameHeight = schedulePreviewFrameHeight;
hooks.bindPreviewMediaHeightSettle = bindPreviewMediaHeightSettle;
