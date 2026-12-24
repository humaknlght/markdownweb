/**
 * App entry — domain modules register onto hooks, then boot runs.
 */
import "./constants.js";
import "./lazy-modules.js";
import "./hljs-setup.js";
import { hooks } from "./hooks.js";
import { installBtn, isStandaloneDisplay, state } from "./state.js";

import "./marked-setup.js";
import "./editor.js";
import "./editor-gutter.js";
import "./compare-align.js";
import "./marked-renderer.js";
import "./mermaid/normalize.js";
import "./preview-layout.js";
import "./ui-feedback.js";
import "./external-trust.js";
import "./draft-storage.js";
import "./history-rewrite.js";
import "./pwa.js";
import "./share-url.js";
import "./render-markdown.js";
import "./preview-frame.js";
import "./history-commit.js";
import "./history-push.js";
import "./diff-preview.js";
import "./history-ui.js";
import "./toolbar-menus.js";
import "./theme-layout.js";
import "./splitter.js";
import "./sync-scroll.js";
import "./sync-scroll-caret.js";
import "./format-bar.js";
import "./format-menus.js";
import "./document-model.js";
import "./document-chrome.js";
import "./sections-folds.js";
import "./sections-fold-anim.js";
import "./sections-outline.js";
import "./url-open.js";
import "./open-export.js";
import "./view-present.js";
import "./view-present-chrome.js";
import "./speech/tracks.js";
import "./speech/highlight.js";
import "./speech/session.js";
import "./speech/speak.js";
import "./speech/ui.js";
import "./guide.js";
import "./skill-install.js";
import "./chrome-ai/setup.js";
import "./boot-listeners-core.js";
import "./boot-listeners-ui.js";
import "./boot-listeners.js";
import "./boot.js";
import "./runtime-hooks.js";

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  state.deferredInstallPrompt = event;
  if (installBtn && !isStandaloneDisplay()) {
    installBtn.hidden = false;
  }
});
window.addEventListener("appinstalled", () => {
  state.deferredInstallPrompt = null;
  if (installBtn) installBtn.hidden = true;
  hooks.showToast?.("App installed");
});

hooks.init();
