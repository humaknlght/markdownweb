import { trustedSanitizedHtml } from "../lib/trusted-html.js";
import { createIncrementalRenderer } from "../markdown/incremental.js";
import {
  RENDER_DEBOUNCE_MS,
  RENDER_EAGER_LOADING_MIN,
  RENDER_SECTIONS_MIN,
} from "./constants.js";
import { ensureHljsLanguagesForSource } from "./hljs-setup.js";
import { hooks } from "./hooks.js";
import { ensureMarkedExtrasForSource } from "./marked-extras.js";
import { loadMermaidHost, sourceHasMermaid } from "./mermaid-load.js";
import { afterCursorPaint } from "./preview-loading-cursor.js";
import { morphPreviewHtml } from "./preview-morph.js";
import {
  forgetPreviewSections,
  paintPreviewSections,
} from "./preview-sections.js";
import { mermaidSources, preview, state } from "./state.js";
import { resyncAfterPreviewLayout } from "./sync-scroll.js";
import { isRenderLoadingVisible } from "./ui-feedback.js";
import {
  DOMPurify,
  hljs,
  marked,
  wrapHighlightedLines,
} from "./vendor-deps.js";

const sanitizePreview = (raw) =>
  DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true, svg: true },
    ADD_ATTR: ["data-source-line", "data-source-line-end"],
    // Block phishing chrome (fake login forms) in the preview.
    FORBID_TAGS: [
      "form",
      "input",
      "button",
      "select",
      "textarea",
      "option",
      "optgroup",
      "fieldset",
      "legend",
    ],
  });
const sectionRenderer = createIncrementalRenderer({
  marked,
  sanitize: sanitizePreview,
});

/**
 * @param {string} source
 * @param {{ skipLoadingUi?: boolean }} [options]
 *   Quiet re-paint: keep the existing preview visible (no clear / spinner
 *   flash).
 */
export async function renderMarkdown(source, options = {}) {
  if (state.contentIsExternal) {
    hooks.clearUntrustedPreview();
    return;
  }
  // Stop read-aloud only when the document text changed. Same-source re-paints
  // (textarea `change` on blur, quiet re-paints) must not interrupt.
  if (
    state.speechActive &&
    source !== state.lastRenderedMarkdown &&
    !options.skipLoadingUi
  ) {
    hooks.stopSpeaking();
  }

  const skipLoadingUi = options.skipLoadingUi === true;
  const gen = ++state.paintGen;

  if (sourceHasMermaid(source)) {
    void loadMermaidHost().then((mermaid) =>
      mermaid.prewarmMermaidSandboxForSource(source),
    );
  }

  // gemoji / yaml stay off the boot graph; start them as soon as this source
  // needs them so the sync parse below can wait only if they are still in flight.
  const extrasReady = ensureMarkedExtrasForSource(source).catch(() => {});

  // Load missing fence grammars in the background, started before the paint
  // waits so they often land before the parse. Mermaid preview uses its own
  // renderer, so a mermaid-only load only refreshes the editor overlay; other
  // grammars re-highlight the matching preview code blocks in place.
  void ensureHljsLanguagesForSource(source).then((loadedLangs) => {
    if (!loadedLangs.length || state.contentIsExternal) return;
    if (hooks.getMarkdownSource() !== source) return;
    hooks.rehighlightEditorFences(loadedLangs);
    const codeLangs = loadedLangs.filter((lang) => lang !== "mermaid");
    if (!codeLangs.length) return;
    // After any paint already parsed (and waiting on its frame) has landed.
    requestAnimationFrame(() => {
      if (state.contentIsExternal) return;
      if (hooks.getMarkdownSource() !== source) return;
      rehighlightPreviewCode(codeLangs);
    });
  });

  // Editor first: finish highlight and let it paint before any preview spinner.
  if (state.editorHighlightRaf) {
    cancelAnimationFrame(state.editorHighlightRaf);
    state.editorHighlightRaf = 0;
  }
  hooks.refreshEditorHighlight();
  // Arm the eager spinner before the first yield so boot paints it with the
  // editor highlight and does not wait a second pair of frames.
  const largeSource =
    (source?.length ?? 0) >= RENDER_EAGER_LOADING_MIN &&
    !sectionRenderer.canReuse(source);
  if (!skipLoadingUi && (largeSource || preview.childNodes.length === 0)) {
    hooks.beginRenderLoading({ eager: true });
  }
  // A spinner already up now (file open arms it first) is painted by this
  // yield, so the empty-preview path below need not wait another two frames.
  const spinnerPaintedByFirstYield = isRenderLoadingVisible();
  await hooks.yieldToPaint();
  if (gen !== state.paintGen) return;

  // Empty preview (boot / document switch) → show the spinner immediately.
  // In-place edits keep the existing DOM and the 700ms delay so fast morphs
  // never flash. Drawer opens clear the preview first so they take the eager
  // path. Large sources also take the eager path, over the existing DOM,
  // unless only edited sections need parsing, because a long synchronous
  // parse blocks the delay timer.
  // Skip both on quiet language-load re-paints.
  if (!skipLoadingUi) {
    if (largeSource || preview.childNodes.length === 0) {
      hooks.beginRenderLoading({ eager: true });
      if (!spinnerPaintedByFirstYield) {
        await hooks.yieldToPaint();
        if (gen !== state.paintGen) return;
      }
      // Cursor changes do not paint until window load. Wait so a slow default
      // document does not block that paint and then drop the busy cursor.
      await afterCursorPaint();
      if (gen !== state.paintGen) return;
    } else {
      hooks.beginRenderLoading();
    }
  }

  await extrasReady;
  if (gen !== state.paintGen) return;

  try {
    paintMarkdown(source, gen);
  } catch (err) {
    if (gen === state.paintGen) hooks.endRenderLoading();
    throw err;
  }
}

/**
 * Re-highlight preview code blocks for grammars that just loaded, without a
 * full re-parse / morph / Mermaid pass.
 * @param {string[]} langs Canonical highlight.js language ids.
 * @param {ParentNode} [root]
 */
export function rehighlightPreviewCode(langs, root = preview) {
  const wanted = new Set(langs);
  const doc = preview.ownerDocument;
  let changed = false;
  for (const code of root.querySelectorAll("pre > code")) {
    const langClass = [...code.classList].find((c) =>
      c.startsWith("language-"),
    );
    const lang = langClass?.slice("language-".length);
    if (!lang || !wanted.has(lang)) continue;
    const lines = code.querySelectorAll(":scope > .code-line > .line-src");
    const text = `${Array.from(lines, (el) => el.textContent ?? "").join("\n")}\n`;
    const { html } = hooks.highlightCode(text, lang);
    const clean = DOMPurify.sanitize(wrapHighlightedLines(html));
    code.innerHTML = /** @type {string & TrustedHTML} */ (
      trustedSanitizedHtml(String(clean), doc)
    );
    changed = true;
  }
  if (changed && root === preview) hooks.addCodeLineNumbers(preview);
}

/** Grammars available when the cached sections were last built in full. */
let sectionLangs = [];

/** Highlight code in cached sections that predate a grammar's arrival. */
function addLateHighlighting(nodes) {
  if (!nodes.length || hljs.listLanguages().length === sectionLangs.length) {
    return;
  }
  const known = new Set(sectionLangs);
  const late = hljs.listLanguages().filter((lang) => !known.has(lang));
  if (!late.length) return;
  for (const node of nodes) {
    if (node.nodeType !== 1) continue;
    const holder = node.ownerDocument.createElement("div");
    holder.appendChild(node);
    rehighlightPreviewCode(late, holder);
    holder.removeChild(node);
  }
}

/**
 * @param {string} source
 * @param {number} [gen]
 */
export function paintMarkdown(source, gen = state.paintGen) {
  const sectioned =
    (source?.length ?? 0) >= RENDER_SECTIONS_MIN
      ? sectionRenderer.render(source)
      : null;
  if (sectioned?.full) sectionLangs = hljs.listLanguages();
  let clean = "";
  if (!sectioned) {
    clean =
      sectionRenderer.takeUnsplit() ??
      sanitizePreview(marked.parse(source || "", { async: false }));
    sectionRenderer.reset();
  }

  if (gen !== state.paintGen) return;

  if (state.rafId) cancelAnimationFrame(state.rafId);
  state.rafId = requestAnimationFrame(async () => {
    state.rafId = 0;
    if (gen !== state.paintGen) return;
    // Reuse unchanged Mermaid SVGs so typing below diagrams does not wipe and
    // re-paint them (that collapse was hiding newly added preview text).
    const mermaid = sourceHasMermaid(source) ? await loadMermaidHost() : null;
    const mermaidReuse = mermaid ? mermaid.takeMermaidRenderReuse() : new Map();
    state.mermaidGen += 1;
    if (sectioned) {
      hooks.unwrapSectionAnims?.();
      paintPreviewSections(
        preview,
        sectioned,
        sectioned.full ? undefined : addLateHighlighting,
      );
    } else {
      forgetPreviewSections();
      morphPreviewHtml(preview, clean, (el) => mermaidSources.get(el));
    }
    mermaid?.restoreMermaidRenders(mermaidReuse);
    hooks.addCodeLineNumbers(preview);
    hooks.enhanceSectionToggles({ renderMermaid: false });
    hooks.bindPreviewMediaHeightSettle?.(preview);
    // Size the iframe to the laid-out article now so the pane can scroll.
    // The scheduled follow-up still covers image and Mermaid settle.
    hooks.syncPreviewFrameHeight?.();
    hooks.schedulePreviewFrameHeight?.();
    if (hooks.isSlideNavView()) {
      hooks.buildPresentSections();
      hooks.showPresentSection(state.presentIndex);
    }
    hooks.invalidateScrollAnchors();
    if (gen === state.paintGen) state.lastRenderedMarkdown = source;
    // Hold the editor as sync driver through any async Mermaid pass so reverse
    // sync cannot yank the textarea while preview height is still settling.
    hooks.beginSyncDriver("editor");
    if (gen === state.paintGen) hooks.endRenderLoading();
    performance.mark("md-preview-painted");
    // Outline and scroll sync force layout; run them after the preview paint.
    requestAnimationFrame(() => {
      if (gen !== state.paintGen) return;
      hooks.updateDocOutline();
      hooks.syncPreviewFromEditor();
      hooks.revealPreviewForEditorCaret();
    });
    // Without diagrams the re-sync below would only repeat the work above.
    if (!preview.querySelector(".mermaid")) return;
    (mermaid ?? (await loadMermaidHost()))
      .renderMermaidDiagrams()
      .finally(() => {
        if (gen !== state.paintGen) return;
        hooks.enhanceSectionToggles();
        if (hooks.isSlideNavView()) {
          hooks.buildPresentSections();
          hooks.showPresentSection(state.presentIndex);
        }
        hooks.bindPreviewMediaHeightSettle?.(preview);
        hooks.schedulePreviewFrameHeight?.();
        resyncAfterPreviewLayout();
      });
  });
}

export function scheduleRender() {
  window.clearTimeout(state.renderTimer);
  state.renderTimer = window.setTimeout(() => {
    renderMarkdown(hooks.getMarkdownSource());
  }, RENDER_DEBOUNCE_MS);
}

hooks.renderMarkdown = renderMarkdown;
hooks.paintMarkdown = paintMarkdown;
hooks.scheduleRender = scheduleRender;
