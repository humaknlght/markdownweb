import { patchElementDecls } from "../../lib/doc-style.js";
import { hooks } from "../hooks.js";
import { capturePreviewScrollAnchor } from "../preview-layout.js";
import {
  mermaidHeightCache,
  mermaidSources,
  preview,
  state,
} from "../state.js";

/** @type {{ gen: number, promise: Promise<void>, rerun: Promise<void> | null } | null} */
let mermaidPass = null;

/** Adopt this many sandbox SVGs before yielding so open stays interactive. */
const MERMAID_ADOPT_BATCH = 3;

function markPerf(name) {
  try {
    performance.mark(name);
  } catch {
    /* User Timing can be unavailable or buffer-full */
  }
}

function measurePerf(name, startMark, endMark) {
  try {
    performance.measure(name, startMark, endMark);
  } catch {
    /* missing marks or User Timing unavailable */
  }
}

/** Yield to the event loop so a large adopt pass does not freeze paint. */
function yieldToPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

/**
 * Ensure the diagram SVG is a direct child of the Mermaid host.
 * Mermaid's iframe-hosted `run()` can leave an empty sibling SVG next to the
 * real diagram — keep the richest SVG, not the first match.
 * @param {HTMLElement} el
 * @returns {SVGElement | null}
 */
export function hoistMermaidDiagramSvg(el) {
  const svgs = [...el.querySelectorAll("svg")].filter(
    (node) => !node.closest(".mermaid-zoom-btn"),
  );
  if (!svgs.length) return null;
  const svg = svgs.reduce((best, cur) =>
    cur.querySelectorAll("*").length > best.querySelectorAll("*").length
      ? cur
      : best,
  );
  if (svg.parentElement !== el) {
    // Preserve zoom controls if they were already mounted.
    const zoomBtn = el.querySelector(":scope > .mermaid-zoom-btn");
    el.replaceChildren(svg);
    if (zoomBtn) el.appendChild(zoomBtn);
  }
  return /** @type {SVGElement} */ (svg);
}

export function syncMermaidSvgSizes() {
  let needsRelayout = false;
  let hasDeferredPending = false;
  for (const host of preview.querySelectorAll(".mermaid")) {
    // Do not hoist here — ResizeObserver can run mid-mermaid.run and would
    // discard Mermaid's in-progress wrapper + SVG. Hoist only after run().
    const svg =
      host.querySelector(":scope > svg") ||
      [...host.querySelectorAll("svg")].find(
        (node) => !node.closest(".mermaid-zoom-btn"),
      );
    if (!svg) {
      hooks.ensureMermaidZoomControls(host);
      if (
        host.hasAttribute("data-pending") &&
        hooks.mermaidNodeIsVisible(host) &&
        hooks.mermaidHostWideEnough(host)
      ) {
        hasDeferredPending = true;
      }
      continue;
    }
    hooks.ensureMermaidZoomControls(host);
    const hostW = host.clientWidth;
    if (hostW < 1) continue;

    let natural = Number(svg.dataset.mermaidNatural);
    if (!Number.isFinite(natural) || natural <= 0) {
      const rawMax = String(svg.dataset.mermaidMax || "").trim();
      // parseFloat("100%") === 100 — never treat percentages as px naturals.
      const fromStyle = /%$/.test(rawMax) ? NaN : parseFloat(rawMax);
      natural =
        Number.isFinite(fromStyle) && fromStyle > 0
          ? fromStyle
          : svg.getBoundingClientRect().width;
      if (!(natural > 0)) continue;
      svg.dataset.mermaidNatural = String(natural);
      if (svg.dataset.mermaidFluid !== "1") {
        svg.dataset.mermaidFluid = Math.abs(natural - hostW) < 8 ? "1" : "0";
      }
    }

    if (svg.dataset.mermaidFluid === "1") {
      // Do not scale the SVG up — that zooms fonts/bars. Keep the natural
      // size until a debounced Mermaid re-run lays out at the new width.
      // Never tear down a good gantt SVG just to re-run into a too-narrow host.
      if (Math.abs(hostW - natural) >= 16) {
        const next = Math.min(natural, hostW);
        svg.dataset.mermaidMax = String(next);
        patchElementDecls(svg, { "max-width": `${next}px` });
        if (hooks.mermaidHostWideEnough(host)) needsRelayout = true;
      } else {
        svg.dataset.mermaidMax = String(hostW);
        patchElementDecls(svg, { "max-width": `${hostW}px` });
      }
    } else {
      const next = Math.min(natural, hostW);
      svg.dataset.mermaidMax = String(next);
      patchElementDecls(svg, { "max-width": `${next}px` });
    }
  }
  if (needsRelayout) scheduleMermaidRelayout();
  else if (hasDeferredPending) schedulePendingMermaidRender();
}

export function scheduleMermaidScale() {
  if (state.mermaidScaleRaf) return;
  state.mermaidScaleRaf = requestAnimationFrame(() => {
    state.mermaidScaleRaf = 0;
    syncMermaidSvgSizes();
  });
}

/**
 * Retry Mermaid hosts left pending because the preview was too narrow.
 * Debounced with the fluid relayout timer so splitter drags coalesce.
 */
export function schedulePendingMermaidRender() {
  window.clearTimeout(state.mermaidPendingTimer);
  state.mermaidPendingTimer = window.setTimeout(() => {
    state.mermaidPendingTimer = 0;
    void renderMermaidDiagrams().finally(() => {
      // Layout can settle a few frames after stylesheet / splitter changes.
      // Keep retrying while hosts remain pending and under the retry budget.
      if (!preview?.querySelector(".mermaid[data-pending]")) {
        state.mermaidPendingRetries = 0;
        return;
      }
      state.mermaidPendingRetries = (state.mermaidPendingRetries || 0) + 1;
      if (state.mermaidPendingRetries < 12) schedulePendingMermaidRender();
      else state.mermaidPendingRetries = 0;
    });
  }, 220);
}

/**
 * Re-run Mermaid for fluid diagrams whose host width drifted, so gantt (etc.)
 * get a real wider/narrower layout instead of a CSS zoom. Debounced so splitter
 * drags do not flash on every frame.
 */
export function scheduleMermaidRelayout() {
  window.clearTimeout(state.mermaidRelayoutTimer);
  // Hand-drawn sketching (svg2roughjs) often exceeds the classic 220ms debounce.
  // Bumping mermaidGen mid-sketch cancels the pass and leaves classic SVGs
  // without data-mermaid-sketched / var(--mermaid-*) paints (flaky e2e on CI).
  const delay = state.mermaidLook === "handDrawn" ? 900 : 220;
  state.mermaidRelayoutTimer = window.setTimeout(() => {
    state.mermaidRelayoutTimer = 0;
    relayoutFluidMermaidDiagrams();
  }, delay);
}

export function relayoutFluidMermaidDiagrams() {
  /** @type {HTMLElement[]} */
  const targets = [];
  for (const el of preview.querySelectorAll(".mermaid")) {
    const svg = el.querySelector(":scope > svg");
    if (svg?.dataset.mermaidFluid !== "1") continue;
    if (!mermaidSources.has(el)) continue;
    // Keep the last good SVG while the pane is too narrow for a safe re-run.
    if (!hooks.mermaidHostWideEnough(el)) continue;
    const natural = Number(svg.dataset.mermaidNatural);
    if (!Number.isFinite(natural)) continue;
    if (Math.abs(el.clientWidth - natural) < 16) continue;
    targets.push(el);
  }
  if (!targets.length) {
    // Width may have grown enough for first-time deferred hosts.
    void renderMermaidDiagrams();
    return;
  }

  state.mermaidGen += 1;
  for (const el of targets) {
    const prevH = el.clientHeight;
    if (prevH > 0) patchElementDecls(el, { "min-height": `${prevH}px` });
    el.removeAttribute("data-processed");
    el.textContent = mermaidSources.get(el) ?? "";
    // Source was just written back; keep the WeakMap entry for the next pass.
    el.setAttribute("data-pending", "");
  }
  void renderMermaidDiagrams().finally(() => {
    for (const el of targets) {
      if (preview.contains(el)) patchElementDecls(el, { "min-height": "" });
    }
  });
}

/**
 * Render Mermaid diagrams that still need it. Skips nodes that are not laid out
 * (`[hidden]` / `.md-section-folded`) unless `force` is set — those get a wrong
 * viewBox if measured while display:none. Call again when a slide/section is shown.
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<void>}
 */
export function renderMermaidDiagrams({ force = false } = {}) {
  // Paint, section toggles and frame-height settles all ask for a pass in the
  // same frame. Join the running pass, then run one follow-up for hosts that
  // became pending or visible meanwhile.
  if (!force && mermaidPass && mermaidPass.gen === state.mermaidGen) {
    mermaidPass.rerun ??= mermaidPass.promise.then(() =>
      renderMermaidDiagrams(),
    );
    return mermaidPass.rerun;
  }
  /** @type {{ gen: number, promise: Promise<void>, rerun: Promise<void> | null }} */
  const pass = {
    gen: state.mermaidGen,
    promise: Promise.resolve(),
    rerun: null,
  };
  mermaidPass = pass;
  pass.promise = runMermaidPass({ force }).finally(() => {
    if (mermaidPass === pass) mermaidPass = null;
  });
  return pass.promise;
}

/** @param {{ force?: boolean }} opts */
async function runMermaidPass({ force }) {
  const all = [...preview.querySelectorAll(".mermaid")];
  if (!all.length) return;

  const gen = state.mermaidGen;
  for (const el of all) {
    // Don't blank diagrams that already rendered (re-entry from slide change).
    const existing =
      el.querySelector(":scope > svg") ||
      [...el.querySelectorAll("svg")].find(
        (node) => !node.closest(".mermaid-zoom-btn"),
      );
    // Empty SVGs (cross-document Mermaid failures) must be retried.
    const hasDiagram =
      existing &&
      existing.querySelectorAll(
        "path, rect, polygon, circle, line, polyline, text, foreignObject",
      ).length > 0;
    if (!hasDiagram) {
      hooks.rememberMermaidSource(el);
      el.setAttribute("data-pending", "");
    }
  }

  /** @type {Array<() => void>} */
  const restore = [];
  if (force) {
    for (const el of preview.querySelectorAll("[hidden]")) {
      el.removeAttribute("hidden");
      restore.push(() => el.setAttribute("hidden", ""));
    }
    for (const el of preview.querySelectorAll(".md-section-folded")) {
      el.classList.remove("md-section-folded");
      restore.push(() => el.classList.add("md-section-folded"));
    }
    // Flush layout so Mermaid measures real boxes.
    void preview.offsetWidth;
  }

  const candidates = [
    ...preview.querySelectorAll(".mermaid[data-pending]"),
  ].filter((el) => force || hooks.mermaidNodeIsVisible(el));
  // Defer narrow hosts (esp. gantt) — leave data-pending for resize retry.
  const nodes = candidates.filter((el) => hooks.mermaidHostWideEnough(el));

  try {
    if (nodes.length) {
      if (state.mermaidLook === "handDrawn")
        await hooks.ensureExcalifontLoaded();
      if (gen !== state.mermaidGen) return;
      // Mermaid + svg2roughjs run in the opaque-origin sandbox frame; only
      // sanitized SVG markup comes back into the preview.
      const items = nodes.map((el) => {
        hooks.rememberMermaidSource(el);
        return {
          source: mermaidSources.get(el) ?? "",
          width: Math.max(el.clientWidth, 1),
        };
      });
      let anchored = false;
      let adopted = 0;
      markPerf("mermaid-adopt-start");
      /** @param {number} index @param {{ svg: string | null, scopeId: string, sourceSize: object | null }} result */
      const adoptOne = (index, result) => {
        if (gen !== state.mermaidGen) return;
        const el = nodes[index];
        // Skip hosts already painted by an earlier progress event.
        if (!el?.hasAttribute("data-pending")) return;
        if (!anchored) {
          capturePreviewScrollAnchor();
          anchored = true;
        }
        const svg = hooks.adoptSandboxMermaidSvg(result, el.ownerDocument);
        if (svg) {
          el.replaceChildren(svg);
          // Finish before returning so a paint never shows SVG under the
          // "Loading diagram…" label without a zoom control.
          finishAdoptedMermaidHost(el, result);
        } else {
          el.removeAttribute("data-pending");
          patchElementDecls(el, { "min-height": "" });
        }
        adopted += 1;
        if (adopted % MERMAID_ADOPT_BATCH === 0) {
          markPerf(`mermaid-adopt-batch-${adopted}`);
        }
      };
      // Sandbox streams each diagram via `progress` so the first SVG paints
      // without waiting for the full ~N-diagram batch (the old main-thread gap).
      const rendered = await hooks.renderMermaidInSandbox(items, {
        sketch: hooks.mermaidNeedsSketch(),
        onProgress: adoptOne,
      });
      if (gen !== state.mermaidGen) return;
      // Fill any hosts that missed progress (older sandbox / joiners).
      for (let i = 0; i < nodes.length; i++) {
        if (!nodes[i].hasAttribute("data-pending")) continue;
        adoptOne(i, rendered[i]);
        if (adopted % MERMAID_ADOPT_BATCH === 0) await yieldToPaint();
        if (gen !== state.mermaidGen) return;
      }
      markPerf("mermaid-adopt-end");
      measurePerf("mermaid-adopt", "mermaid-adopt-start", "mermaid-adopt-end");
    }
  } catch {
    /* renderer load / timeout failures leave the diagram source visible */
  } finally {
    for (const undo of restore.reverse()) undo();
  }

  if (gen !== state.mermaidGen) return;
  // Hosts that never got an SVG still drop pending so source text is readable.
  for (const el of nodes) {
    if (!el.hasAttribute("data-pending")) continue;
    el.removeAttribute("data-pending");
    patchElementDecls(el, { "min-height": "" });
  }
  syncMermaidSvgSizes();
}

/**
 * Apply post-sandbox finish for one host and clear pending so a yield cannot
 * paint the diagram under the loading label.
 * @param {HTMLElement} el
 * @param {{ svg: string | null, scopeId: string, sourceSize: object | null }} result
 */
function finishAdoptedMermaidHost(el, result) {
  const svg = el.querySelector(":scope > svg");
  if (svg) {
    const sourceSize = result?.sourceSize;
    if (sourceSize) hooks.finishSketchedMermaidSvg(svg, sourceSize);
    // Sketched SVGs already recorded natural size from the classic CSS box —
    // don't wipe it or syncMermaidSvgSizes will treat width=host as "fluid"
    // and stretch them again.
    if (svg.dataset.mermaidSketched !== "1") {
      delete svg.dataset.mermaidNatural;
      delete svg.dataset.mermaidFluid;
    }
    // Long gantt titles overflow the fluid viewBox; constrain after insert so
    // getBBox reflects the live SVG (must be connected).
    hooks.fitMermaidDiagramTitle?.(svg);
    // Re-apply constructable CSS if SVG <style> CSSOM is blocked (black gantt).
    hooks.adoptMermaidSvgStyles?.(svg);
    // Mermaid bindFunctions attach JS listeners that never cross the sandbox
    // boundary. Re-apply click hrefs as real SVG <a> links.
    const srcForLinks = mermaidSources.get(el) ?? "";
    if (srcForLinks) hooks.linkMermaidSvgClicks?.(svg, srcForLinks);
    hooks.ensureMermaidZoomControls?.(el);
  }
  el.removeAttribute("data-pending");
  // Release the paint reservation now that the real SVG owns layout.
  patchElementDecls(el, { "min-height": "" });
  const src = mermaidSources.get(el);
  const h = el.offsetHeight;
  if (src && h > 0) mermaidHeightCache.set(hooks.mermaidReuseKey(src), h);
}

/**
 * Re-run every Mermaid host with the current look (classic / handDrawn).
 * Used when the Diagrams toolbar preference changes.
 */
export function rerenderAllMermaidDiagrams() {
  const hosts = [...preview.querySelectorAll(".mermaid")];
  if (!hosts.length) return Promise.resolve();

  state.mermaidGen += 1;
  for (const el of hosts) {
    hooks.rememberMermaidSource(el);
    const prevH = el.clientHeight;
    if (prevH > 0) patchElementDecls(el, { "min-height": `${prevH}px` });
    el.removeAttribute("data-processed");
    el.textContent = mermaidSources.get(el) ?? "";
    el.setAttribute("data-pending", "");
  }
  return renderMermaidDiagrams().finally(() => {
    for (const el of hosts) {
      if (preview.contains(el)) patchElementDecls(el, { "min-height": "" });
    }
  });
}

hooks.hoistMermaidDiagramSvg = hoistMermaidDiagramSvg;
hooks.syncMermaidSvgSizes = syncMermaidSvgSizes;
hooks.scheduleMermaidScale = scheduleMermaidScale;
hooks.schedulePendingMermaidRender = schedulePendingMermaidRender;
hooks.scheduleMermaidRelayout = scheduleMermaidRelayout;
hooks.relayoutFluidMermaidDiagrams = relayoutFluidMermaidDiagrams;
hooks.renderMermaidDiagrams = renderMermaidDiagrams;
hooks.rerenderAllMermaidDiagrams = rerenderAllMermaidDiagrams;
