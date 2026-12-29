/** Soft max for how many per-doc saved snapshots to keep in localStorage. */
export const SAVED_SNAPSHOT_MAX_KEYS = 30;

export const STORAGE_KEYS = {
  draft: "md-editor:draft",
  theme: "md-editor:theme",
  editorCollapsed: "md-editor:editor-collapsed",
  previewCollapsed: "md-editor:preview-collapsed",
  history: "md-editor:history",
  split: "md-editor:split",
  width: "md-editor:width",
  mermaidLook: "md-editor:mermaidLook",
  voice: "md-editor:voice",
  speechRate: "md-editor:speech-rate",
  syncScroll: "md-editor:sync-scroll",
  lineWrap: "md-editor:line-wrap",
  filesDrawer: "md-editor:filesDrawer",
  fsPermissionToastDismissed: "md-editor:fsPermissionToastDismissed",
  filesSource: "md-editor:filesSource",
  currentFile: "md-editor:currentFile",
  currentFilePath: "md-editor:currentFilePath",
  currentFileRevision: "md-editor:currentFileRevision",
  osRootPaths: "md-editor:osRootPaths",
  savedSnapshot: "md-editor:savedSnapshot",
  /** After first visit, early boot hides `.site-intro` before paint. */
  siteIntroSeen: "md-editor:site-intro-seen",
  /** `"1"` enabled, `"0"` declined; missing means the first-launch prompt is due. */
  aiFeatures: "md-editor:ai-features",
};

export const HISTORY_LIMIT = 20;
/** Legacy localStorage-only history / emergency mirror cap. */
export const HISTORY_MAX_CHARS = 200_000;
/** Soft max for IndexedDB tip / draft bodies. */
export const HISTORY_TIP_MAX = 5 * 1024 * 1024;
/** Sync localStorage mirror for draft when under this size (unload safety). */
export const EMERGENCY_LS_MAX = 100_000;
export const HISTORY_INDEX_VERSION = 3;
export const PATCH_MAX_CHARS = 100_000;
export const STORAGE_CHANNEL = "md-editor-storage";
export const RENDER_DEBOUNCE_MS = 80;
/**
 * CSP source for the embedding page origin, or "" when unavailable.
 * The preview frame is document.written into a srcless about:blank iframe;
 * Firefox resolves CSP `'self'` against about:blank there, so same-origin
 * stylesheets/images need an explicit host source (see Mozilla 2021482).
 * @param {string} [origin]
 * @returns {string}
 */
export function previewFrameOriginSrc(
  origin = globalThis.location?.origin || "",
) {
  if (!origin || origin === "null") return "";
  try {
    const url = new URL(origin);
    // Only exact http(s) origins are valid CSP host sources (no path/query).
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    if (url.origin !== origin) return "";
    return url.origin;
  } catch {
    return "";
  }
}

/**
 * CSP for the sandboxed preview iframe document.
 * Blocks scripts and all remote subresources (phone-home images, etc.).
 * @param {string} [origin] Embedding page origin (`location.origin`).
 */
export function buildPreviewFrameCsp(
  origin = globalThis.location?.origin || "",
) {
  const originSrc = previewFrameOriginSrc(origin);
  const withOrigin = originSrc ? ` ${originSrc}` : "";

  // Explicit denials (even where default-src applies) keep the threat model
  // readable and survive browsers that treat some fetch directives oddly.
  return [
    "default-src 'none'",
    "script-src 'none'",
    `style-src 'self' 'unsafe-inline'${withOrigin}`,
    `img-src 'self' data: blob:${withOrigin}`,
    `media-src 'self' data: blob:${withOrigin}`,
    "font-src https://cdn.jsdelivr.net",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "connect-src 'none'",
    "child-src 'none'",
    "manifest-src 'none'",
  ].join(";");
}

/** Stable CSP string without an embedder origin (unit / string compares). */
export const PREVIEW_FRAME_CSP = buildPreviewFrameCsp("");

/**
 * Preview iframe sandbox tokens. Omits `allow-scripts` so rendered Markdown
 * cannot run JS; `allow-same-origin` lets the parent write/measure the frame.
 * Omits `allow-popups` — leaving links are opened from the parent bridge.
 *
 * Intentional coupling: same-origin without scripts. Enabling `allow-scripts`
 * here would run any sanitizer/CSP miss in the app origin — treat that as a
 * security regression.
 */
export const PREVIEW_FRAME_SANDBOX = "allow-same-origin";

/**
 * Mermaid zoom stage iframe: same-origin so the parent can write/measure the
 * SVG; no `allow-scripts` so a sanitizer miss cannot run JS in the app origin.
 * Same coupling as {@link PREVIEW_FRAME_SANDBOX}: never add `allow-scripts`.
 */
export const MERMAID_ZOOM_FRAME_SANDBOX = "allow-same-origin";

/**
 * PDF print iframe: same as preview, plus `allow-modals` so `window.print()`
 * is not blocked by the sandbox (HTML `allow-modals` covers print dialogs).
 * Never add `allow-scripts` (same app-origin coupling as preview).
 */
export const PRINT_FRAME_SANDBOX = "allow-same-origin allow-modals";

/** Delay before the preview loading spinner becomes visible (in-place edits). */
export const RENDER_LOADING_DELAY_MS = 700;
/**
 * Source length from which in-place renders show the spinner immediately.
 * A blocking parse this large would otherwise starve the reveal timer.
 */
export const RENDER_EAGER_LOADING_MIN = 1_000_000;
/**
 * Source length from which the preview re-parses only edited sections.
 */
export const RENDER_SECTIONS_MIN = 50_000;
/** Soft warn when a share URL may exceed common app/OS paste limits. */
export const SHARE_URL_WARN_CHARS = 16_384;
export const HISTORY_DEBOUNCE_MS = 15_000;
export const EDITOR_HIGHLIGHT_MAX = 100_000;
/** Above this, the gutter is hidden (wrap on) or only draws visible rows. */
export const EDITOR_GUTTER_FULL_MAX = 1_000_000;
export const NARROW_MQ = "(max-width: 800px)";
/** Book posture: two viewport segments side by side, seam vertical. */
export const FOLD_BOOK_MQ = "(horizontal-viewport-segments: 2)";
/** Laptop posture: two viewport segments stacked, seam horizontal. */
export const FOLD_LAPTOP_MQ = "(vertical-viewport-segments: 2)";
export const FOLD_POSTURE_MQ = "(device-posture: folded)";
export const FLAT_POSTURE_MQ = "(device-posture: continuous)";
export const IMAGE_MIME_RE = /^image\/(png|jpe?g|gif|webp|bmp|svg\+xml)$/i;
/** Raw clipboard image size cap before base64 (keeps drafts / history workable). */
export const IMAGE_PASTE_MAX_BYTES = 2 * 1024 * 1024;
export const THEMES = [
  "github-light",
  "github-dark",
  "sepia",
  "terminal",
  "salesforce",
  "fancy",
  "zen",
];

/** Page / PWA chrome color for `<meta name="theme-color">` (WCO titlebar blend). */
export const THEME_COLORS = {
  "github-light": "#f6f7f9",
  "github-dark": "#010409",
  sepia: "#e8dcc4",
  terminal: "#060806",
  salesforce: "#eaf5fe",
  fancy: "#062436",
  zen: "#0b1c24",
};
export const WIDTHS = ["readable", "full"];
/** Mermaid `look` values — handDrawn is the RoughJS / Excalidraw-style sketch. */
export const MERMAID_LOOKS = ["classic", "handDrawn"];
/** Hand-drawn diagram face (cdn.jsdelivr.net/npm/excalifont@1.0.0). */
export const MERMAID_HAND_FONT =
  '"Excalifont","Segoe UI","Helvetica Neue",sans-serif';
export const VIEWS = ["edit", "reader", "present", "slides"];

export const PRESENT_CHROME_IDLE_MS = 5000;
export const PRESENT_SWIPE_MIN_DX = 56;
export const DRAWER_CLOSE_SWIPE_MIN_DX = 56;
export const SPEECH_HIGHLIGHT = "speech-word";

/**
 * Mermaid and svg2roughjs (Excalidraw look) run in this opaque-origin frame,
 * never in the app document. Pinned CDN URLs live in mermaid-sandbox/runtime.js.
 */
export const MERMAID_SANDBOX_PATH = "./mermaid-sandbox/";
/**
 * Opaque origin comes from the sandbox document's CSP (`sandbox allow-scripts`),
 * not from an iframe `sandbox` attribute. The attribute would make the
 * navigation a unique-origin request, which Chromium fails while offline
 * before the service worker can respond. This value is the policy that CSP
 * must keep: scripts, and never `allow-same-origin`.
 */
export const MERMAID_SANDBOX_FRAME_SANDBOX = "allow-scripts";
export const MERMAID_SANDBOX_MESSAGE = "md-mermaid-sandbox";
/** Includes SRI fetch of the Mermaid graph on first use (cold cache). */
export const MERMAID_SANDBOX_READY_TIMEOUT_MS = 60_000;
export const MERMAID_SANDBOX_RENDER_TIMEOUT_MS = 60_000;
/** CDN entries the app fetches (SRI) and feeds into the sandbox as blob modules. */
export const MERMAID_SANDBOX_CDN_ENTRIES = [
  "https://cdn.jsdelivr.net/npm/mermaid@12.2.0/dist/mermaid.esm.min.mjs",
  "https://cdn.jsdelivr.net/npm/svg2roughjs@3.2.3/+esm",
];

export const MERMAID_MIN_HOST_WIDTH = 48;
export const MERMAID_MIN_GANTT_HOST_WIDTH = 220;
export const MERMAID_ZOOM_MIN = 0.5;
export const MERMAID_ZOOM_MAX = 4;
export const MERMAID_ZOOM_STEP = 0.25;
export const MERMAID_ZOOM_BTN_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>';
