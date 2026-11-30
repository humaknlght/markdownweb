import { expect } from "playwright/test";

/**
 * Shared Playwright helpers for Markdown Editor e2e tests.
 * @param {import('playwright/test').Page} page
 * @param {{ cloudOnly?: boolean }} [speechOptions]
 */
export async function preparePage(page, speechOptions = {}) {
  await stubSpeechSynthesis(page, speechOptions);
  await page.addInitScript(() => {
    // Playwright runs init scripts in every frame. Preview / zoom / Mermaid
    // sandbox frames must not touch serviceWorker (opaque or scriptless).
    if (window !== window.top) return;
    if (navigator.serviceWorker?.getRegistrations) {
      navigator.serviceWorker.getRegistrations().then((regs) => {
        for (const reg of regs) reg.unregister();
      });
    }
    // Headless Chromium may lack File System Access; stub so `.fs-only` chrome
    // (Save dirty styling) matches desktop where showDirectoryPicker exists.
    if (typeof window.showDirectoryPicker !== "function") {
      window.showDirectoryPicker = async () => {
        throw new Error("stub");
      };
    }
  });
}

/**
 * Fill the editor and ensure dirty chrome updates.
 * CI Chromium has intermittently applied locator.fill() without reliable
 * `input`/`change` delivery; set the value in-page and dispatch both events.
 * @param {import('playwright/test').Page} page
 * @param {string} text
 */
export async function fillEditor(page, text) {
  const editor = page.locator("#editor");
  // Set value in-page and fire input+change in one turn. locator.fill() has
  // intermittently left #save-btn without is-dirty on CI Chromium.
  await expect(async () => {
    await editor.evaluate((el, value) => {
      el.focus();
      el.value = value;
      el.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertFromPaste",
          data: value,
        }),
      );
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, text);
    await expect(editor).toHaveValue(text);
  }).toPass();
}

/**
 * Clear draft / history so each test starts clean. Call after the first navigation
 * (not via addInitScript) so later in-test navigations keep the draft.
 * @param {import('playwright/test').Page} page
 */
export async function clearAppStorage(page) {
  await page.evaluate(async () => {
    try {
      localStorage.clear();
    } catch {
      /* ignore */
    }
    await Promise.all(
      ["md-editor-history", "md-editor-fs"].map(
        (name) =>
          new Promise((resolve) => {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
            req.onblocked = () => resolve();
          }),
      ),
    );
  });
}

/**
 * Stub speechSynthesis so read-aloud tests are hermetic.
 * @param {import('playwright/test').Page} page
 * @param {{ cloudOnly?: boolean }} [options]
 */
export async function stubSpeechSynthesis(page, options = {}) {
  await page.addInitScript(
    (opts) => {
      if (window !== window.top) return;
      const voices = opts.cloudOnly
        ? [
            {
              name: "Google US English",
              lang: "en-US",
              localService: false,
              voiceURI: "test-google",
              default: true,
            },
          ]
        : [
            {
              name: "Samantha",
              lang: "en-US",
              localService: true,
              voiceURI: "test-samantha",
              default: true,
            },
          ];
      /** @type {any} */
      let currentUtterance = null;
      const synth = {
        speaking: false,
        pending: false,
        paused: false,
        getVoices: () => voices,
        speak(utterance) {
          currentUtterance = utterance;
          this.speaking = true;
          this.paused = false;
          queueMicrotask(() => {
            utterance.onstart?.(new Event("start"));
            utterance.dispatchEvent?.(new Event("start"));
          });
          queueMicrotask(() => {
            const boundary = Object.assign(new Event("boundary"), {
              name: "word",
              charIndex: 0,
              charLength: 4,
            });
            utterance.onboundary?.(boundary);
            utterance.dispatchEvent?.(boundary);
          });
          // Stay "speaking" until cancel — matches a long utterance for aria-pressed checks.
        },
        cancel() {
          this.speaking = false;
          this.paused = false;
          // Prefer canceled/interrupted error (app ignores those) over onend,
          // which would advance the queue and clear aria-pressed immediately.
          const u = currentUtterance;
          currentUtterance = null;
          if (!u) return;
          const err = Object.assign(new Event("error"), {
            error: "canceled",
          });
          u.onerror?.(err);
          u.dispatchEvent?.(err);
        },
        pause() {
          this.paused = true;
        },
        resume() {
          this.paused = false;
        },
        addEventListener() {},
        removeEventListener() {},
      };
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: synth,
      });
      window.SpeechSynthesisUtterance = function SpeechSynthesisUtterance(
        text,
      ) {
        this.text = text;
        this.voice = null;
        this.onstart = null;
        this.onend = null;
        this.onerror = null;
        this.onboundary = null;
        // App code uses addEventListener("boundary", …); mirror EventTarget.
        this._listeners = Object.create(null);
        this.addEventListener = (type, fn) => {
          if (!this._listeners[type]) this._listeners[type] = [];
          this._listeners[type].push(fn);
        };
        this.removeEventListener = (type, fn) => {
          const list = this._listeners[type];
          if (!list) return;
          const i = list.indexOf(fn);
          if (i >= 0) list.splice(i, 1);
        };
        this.dispatchEvent = (event) => {
          for (const fn of this._listeners[event?.type] || [])
            fn.call(this, event);
          return true;
        };
      };
    },
    { cloudOnly: Boolean(options.cloudOnly) },
  );
}

/**
 * Open a fresh app with empty storage (no GUIDE seed).
 * @param {import('playwright/test').Page} page
 * @param {string} [path]
 * @param {{ cloudOnly?: boolean }} [speechOptions]
 */
export async function openFreshApp(page, path = "/", speechOptions = {}) {
  await preparePage(page, speechOptions);
  await page.goto(path);
  await waitForAppReady(page);
  await clearAppStorage(page);
  await page.goto(path);
  await waitForAppReady(page);
  // Empty draft so GUIDE is not re-fetched (null → GUIDE; "" stays empty).
  // A savedSnapshot from an earlier seed may remain; that is fine and avoids a GUIDE fetch.
  await page.evaluate(() => {
    localStorage.setItem(
      "md-editor:draft",
      JSON.stringify({ v: 1, docKey: "untitled", content: "" }),
    );
  });
  await page.goto(path);
  await waitForAppReady(page);
  await page.locator("#editor").fill("");
}

/**
 * Wait until the app has left the boot state.
 * @param {import('playwright/test').Page} page
 */
export async function waitForAppReady(page) {
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("is-booting"),
  );
  // Draft/GUIDE restore finishes after is-booting is cleared. Filling before
  // that lets the restore overwrite the editor and leave the GUIDE heading up.
  await page.waitForFunction(
    () => document.documentElement.dataset.boot === "ready",
  );
  await page.locator("#editor").waitFor({ state: "attached" });
  // Sandboxed preview article is created in initPreviewFrame().
  await page.waitForFunction(() => {
    const frame = document.getElementById("preview-frame");
    return Boolean(frame?.contentDocument?.getElementById("preview"));
  });
  // Initial markdown paint is async (yield + marked); wait until it settles.
  await page.waitForFunction(() => {
    const pane = document.getElementById("preview-pane");
    return pane?.getAttribute("aria-busy") !== "true";
  });
}

/**
 * Frame that hosts the rendered Markdown preview.
 * @param {import('playwright/test').Page} page
 */
export function previewFrameLocator(page) {
  return page.frameLocator("#preview-frame");
}

/**
 * Inner `#preview` article (sandboxed). Prefer this over `page.locator("#preview")`.
 * @param {import('playwright/test').Page} page
 * @param {string} [selector] Optional selector scoped under `#preview`
 * @param {import('playwright/test').LocatorOptions} [options]
 */
export function previewLocator(page, selector = "", options) {
  const root = previewFrameLocator(page).locator("#preview");
  if (!selector) return root;
  return options ? root.locator(selector, options) : root.locator(selector);
}

/**
 * Accept the external-content dialog if it is open.
 * @param {import('playwright/test').Page} page
 */
export async function acceptExternalIfShown(page) {
  const dialog = page.locator("#external-modal");
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.locator(".external-modal-accept").click();
    await dialog.waitFor({ state: "hidden" });
  }
}

/**
 * Heading text without the fold-toggle glyph.
 * @param {import('playwright/test').Locator} locator
 */
export async function headingText(locator) {
  return locator.evaluate((el) => {
    const clone = el.cloneNode(true);
    for (const t of clone.querySelectorAll(".md-section-toggle")) t.remove();
    return (clone.textContent || "").trim();
  });
}

/**
 * Open the toolbar kebab so Theme/Width/Diagrams/Print/Help (and more) are actionable.
 * @param {import('playwright/test').Page} page
 */
export async function openSettings(page) {
  const overflowBtn = page.locator("#overflow-btn");
  const open = await page
    .locator("#toolbar-menu")
    .evaluate((el) => el.classList.contains("is-open"));
  if (!open) await overflowBtn.click();
  await page.locator("#theme-select").waitFor({ state: "visible" });
}

/**
 * Close the toolbar overflow panel if it is open (avoids selects intercepting clicks).
 * @param {import('playwright/test').Page} page
 */
export async function closeSettings(page) {
  const open = await page
    .locator("#toolbar-menu")
    .evaluate((el) => el.classList.contains("is-open"));
  if (!open) return;
  await page.locator("#overflow-btn").click();
  await page.locator("#theme-select").waitFor({ state: "hidden" });
}

/**
 * Open overflow and click Help (loads GUIDE in-place on unmodified left-click).
 * @param {import('playwright/test').Page} page
 */
export async function clickHelp(page) {
  await openSettings(page);
  await page.locator("#help-btn").click();
}
