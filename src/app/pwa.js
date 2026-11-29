import { trustedScriptURL } from "../lib/trusted-html.js";
import { hooks } from "./hooks.js";
import { applyPwaDisplayAttrs } from "./pwa-display-attrs.js";
import { planUpdateReload, resolveWaitingServiceWorker } from "./pwa-update.js";
import {
  installBtn,
  isStandaloneDisplay,
  state,
  updateReloadBtn,
  updateToast,
} from "./state.js";

export { applyPwaDisplayAttrs } from "./pwa-display-attrs.js";
export {
  planUpdateReload,
  resolveWaitingServiceWorker,
} from "./pwa-update.js";

export function resolveServiceWorkerUrl() {
  try {
    const configured = window.__MD_SW__;
    if (
      typeof configured === "string" &&
      configured &&
      configured !== "__SW_URL__"
    ) {
      return configured;
    }
  } catch {
    /* ignore */
  }
  return "./sw.js";
}

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  let waitingForUpdateReload = false;
  const desiredSwUrl = new URL(resolveServiceWorkerUrl(), window.location.href)
    .href;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (waitingForUpdateReload) window.location.reload();
  });

  const activateWaiting = (worker, registration) => {
    // Install already calls skipWaiting(), so by Reload time the captured
    // worker is often active and controllerchange already fired. Posting
    // SKIP_WAITING then would no-op with no reload — fall back to reload.
    const plan = planUpdateReload(worker, registration?.waiting);
    waitingForUpdateReload = true;
    if (plan.mode === "skip-waiting") {
      plan.waiting.postMessage("SKIP_WAITING");
      return;
    }
    window.location.reload();
  };

  const watchRegistration = (registration) => {
    const offerUpdate = (worker) => {
      if (!worker) return;
      const activeUrl = registration.active?.scriptURL || "";
      // Hashed → stable sw.js (or any script-URL change): activate immediately so
      // users are not stuck on a deleted sw.<hash>.js with only a tiny toast.
      if (activeUrl && activeUrl !== desiredSwUrl) {
        activateWaiting(worker, registration);
        return;
      }
      if (!updateToast || !navigator.serviceWorker.controller) return;
      updateToast.hidden = false;
      updateReloadBtn.onclick = () => activateWaiting(worker, registration);
    };

    const tracked = new WeakSet();
    const trackInstalled = (worker) => {
      if (!worker) return;
      // Already waiting (often installed by the other tab). `statechange`
      // will not fire again, which is why a refresh was required to see it.
      if (worker.state === "installed") {
        offerUpdate(worker);
        return;
      }
      if (tracked.has(worker)) return;
      tracked.add(worker);
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed") offerUpdate(worker);
      });
    };

    trackInstalled(registration.waiting);
    trackInstalled(registration.installing);

    registration.addEventListener("updatefound", () => {
      trackInstalled(registration.installing || registration.waiting);
    });

    // A tab switch is not a navigation, so the browser will not fetch sw.js
    // by itself. Calling update() synchronously from `visibilitychange` is
    // also dropped: Chrome still treats the page as background for that turn
    // and never sends the request. Wait a frame, and also listen for focus /
    // pageshow — switching windows keeps visibilityState "visible", and a
    // restored page does not always emit visibilitychange.
    let updateFrame = 0;
    const checkForAppUpdate = () => {
      if (document.visibilityState !== "visible") return;
      trackInstalled(registration.waiting);
      trackInstalled(registration.installing);
      if (updateFrame) return;
      updateFrame = requestAnimationFrame(() => {
        updateFrame = 0;
        if (document.visibilityState !== "visible") return;
        registration.update().catch(() => {});
      });
    };

    checkForAppUpdate();
    document.addEventListener("visibilitychange", checkForAppUpdate);
    window.addEventListener("focus", checkForAppUpdate);
    window.addEventListener("pageshow", checkForAppUpdate);
  };

  // Revalidate sw.js on every update check instead of trusting a fresh
  // HTTP cache entry (which would skip the network for up to 24 hours).
  navigator.serviceWorker
    .register(
      /** @type {string & TrustedScriptURL} */ (
        trustedScriptURL(resolveServiceWorkerUrl())
      ),
      { updateViaCache: "none" },
    )
    .then(watchRegistration)
    .catch((err) => {
      console.warn("Service worker registration failed:", err);
    });
}

/** Sync `data-pwa` / `data-wco` from the current display mode + overlay. */
export function syncPwaDisplayAttrs() {
  applyPwaDisplayAttrs(document.documentElement, {
    standalone: isStandaloneDisplay(),
    wcoVisible: Boolean(navigator.windowControlsOverlay?.visible),
  });
}

export function setupWindowControlsOverlay() {
  syncPwaDisplayAttrs();

  const overlay = navigator.windowControlsOverlay;
  if (overlay) {
    overlay.addEventListener("geometrychange", syncPwaDisplayAttrs);
  }

  for (const query of [
    "(display-mode: standalone)",
    "(display-mode: window-controls-overlay)",
  ]) {
    try {
      window.matchMedia(query).addEventListener("change", syncPwaDisplayAttrs);
    } catch {
      /* matchMedia / addEventListener unavailable */
    }
  }
}

export function setupPwa() {
  if (installBtn) {
    if (isStandaloneDisplay()) {
      installBtn.hidden = true;
    } else if (state.deferredInstallPrompt) {
      // BIP may have fired before init finished.
      installBtn.hidden = false;
    }

    installBtn.addEventListener("click", async () => {
      if (!state.deferredInstallPrompt) return;
      installBtn.hidden = true;
      state.deferredInstallPrompt.prompt();
      try {
        await state.deferredInstallPrompt.userChoice;
      } catch {
        /* user dismissed or browser cancelled */
      }
      state.deferredInstallPrompt = null;
    });
  }

  setupWindowControlsOverlay();

  // Register immediately — module scripts often run after `load`.
  registerServiceWorker();
}

hooks.resolveServiceWorkerUrl = resolveServiceWorkerUrl;
hooks.resolveWaitingServiceWorker = resolveWaitingServiceWorker;
hooks.planUpdateReload = planUpdateReload;
hooks.registerServiceWorker = registerServiceWorker;
hooks.applyPwaDisplayAttrs = applyPwaDisplayAttrs;
hooks.syncPwaDisplayAttrs = syncPwaDisplayAttrs;
hooks.setupWindowControlsOverlay = setupWindowControlsOverlay;
hooks.setupPwa = setupPwa;
