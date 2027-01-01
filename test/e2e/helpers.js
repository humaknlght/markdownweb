import { createHash } from "node:crypto";
import { expect } from "playwright/test";

/**
 * Shared Playwright helpers for MushinDraft e2e tests.
 * @param {import('playwright/test').Page} page
 * @param {{ cloudOnly?: boolean, aiFeatures?: "on" | "prompt" }} [options]
 */
export async function preparePage(page, options = {}) {
  await stubSpeechSynthesis(page, options);
  await page.addInitScript(
    (opts) => {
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
      // Existing specs assume AI tools are already opted in when APIs exist.
      if (opts.aiFeatures !== "prompt") {
        try {
          localStorage.setItem("md-editor:ai-features", "1");
        } catch {
          /* ignore */
        }
      }
    },
    {
      aiFeatures: options.aiFeatures === "prompt" ? "prompt" : "on",
    },
  );
}

/**
 * Keep clipboard copy/read inside this page so parallel workers cannot share
 * a process- or OS-wide clipboard. Call before the first navigation.
 * @param {import('playwright/test').Page} page
 * @param {import('playwright/test').BrowserContext} [context]
 */
export async function installIsolatedClipboard(page, context) {
  if (context) {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await page.addInitScript(() => {
    if (window !== window.top) return;
    let text = "";
    const clipboard = {
      async writeText(value) {
        text = String(value ?? "");
      },
      async readText() {
        return text;
      },
    };
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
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
  // The preview paints asynchronously. A bare `p` assertion can otherwise
  // land on the previous document, and a strict match then fails at once.
  await page.waitForFunction(() => {
    const pane = document.getElementById("preview-pane");
    return pane?.getAttribute("aria-busy") !== "true";
  });
  const needle = previewNeedle(text);
  if (needle) {
    await expect(previewLocator(page)).toContainText(needle);
  }
}

/** First source line that should appear as preview text, if any. */
function previewNeedle(text) {
  let inFence = false;
  let inFrontmatter = text.startsWith("---\n") || text === "---";
  for (const [index, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (inFrontmatter) {
      if (index > 0 && line === "---") inFrontmatter = false;
      continue;
    }
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line || /^[-|:]+$/.test(line)) continue;
    return line
      .replace(/^#{1,6}\s+/, "")
      .replace(/^>\s?/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "");
  }
  return "";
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
 * GUIDE parenthetical sentence used by the Phonon highlight-sync fixture.
 * PCM timing matches `holds GUIDE words through a parenthetical pause`.
 */
export const GUIDE_PARENTHETICAL_SENTENCE =
  "Open the app in your browser (or install it as a Progressive Web App).";

const PHONON_HIGHLIGHT_FIXTURE_MODULE = `
const SAMPLE_RATE = 24000;

function guidePausePcm() {
  const pcm = new Float32Array(Math.round(3.6 * SAMPLE_RATE));
  const fill = (from, to) => {
    const start = Math.floor(from * SAMPLE_RATE);
    const end = Math.floor(to * SAMPLE_RATE);
    for (let i = start; i < end; i += 1) pcm[i] = 0.4;
  };
  fill(0.05, 1.7);
  fill(2.03, 3.5);
  return pcm;
}

export class PhononTTS {
  sampleRate = SAMPLE_RATE;

  static async load(options) {
    // What the app hands the library must be readable under the page's CSP.
    const weights = await (await fetch(options.model.weights.q8)).text();
    window.__MD_E2E_PHONON__.loadedWeights = weights;
    window.__MD_E2E_PHONON__.wasmUrls = {
      wasmUrl: options.wasmUrl,
      simdWasmUrl: options.simdWasmUrl,
      threadsWasmUrl: options.threadsWasmUrl,
      threadsSimdWasmUrl: options.threadsSimdWasmUrl,
    };
    for (const url of Object.values(window.__MD_E2E_PHONON__.wasmUrls)) {
      if (typeof url !== "string" || !url.startsWith("blob:")) {
        throw new Error("Phonon WASM must be passed as a verified blob: URL");
      }
    }
    return new PhononTTS();
  }

  stream(text, options = {}) {
    const signal = options.signal;
    const fixture = window.__MD_E2E_PHONON__;
    fixture.spoken.push(text);
    return {
      cancel() {},
      async *[Symbol.asyncIterator]() {
        await new Promise((r) => setTimeout(r, fixture.delayMs));
        if (signal?.aborted) return;
        // Optional bursty generation: [seconds of audio, wait afterwards].
        if (fixture.parts) {
          for (const [seconds, waitMs] of fixture.parts) {
            const pcm = new Float32Array(Math.round(seconds * SAMPLE_RATE));
            yield pcm.fill(0.4);
            await new Promise((r) => setTimeout(r, waitMs));
          }
          return;
        }
        yield guidePausePcm();
      },
    };
  }
}
`;

/**
 * Stub Phonon with a known waveform so highlight-sync e2e stays hermetic.
 * Call before the first navigation.
 * @param {import('playwright/test').Page} page
 */
export async function installPhononSpeechFixture(page) {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const state = {
      context: null,
      playbackStart: null,
      spoken: [],
      delayMs: 0,
      scheduledSeconds: 0,
    };
    window.__MD_E2E_PHONON__ = state;
    const NativeAudioContext = window.AudioContext;
    if (typeof NativeAudioContext === "function") {
      window.AudioContext = class extends NativeAudioContext {
        constructor(...args) {
          super(...args);
          state.context = this;
          state.playbackStart = null;
        }
      };
    }
    const proto = window.AudioBufferSourceNode?.prototype;
    if (!proto?.start) return;
    const origStart = proto.start;
    proto.start = function start(when, ...rest) {
      state.scheduledSeconds += this.buffer?.duration || 0;
      if (state.playbackStart == null) {
        state.playbackStart =
          when == null ? this.context.currentTime : Number(when);
      }
      return origStart.call(this, when, ...rest);
    };
  });
  await page.route("**/vendor/phonon-tts/index.js", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/javascript; charset=utf-8",
      headers: {
        "Cache-Control": "no-cache",
        "Cross-Origin-Resource-Policy": "same-origin",
      },
      body: PHONON_HIGHLIGHT_FIXTURE_MODULE,
    });
  });
  const { PHONON_RUNTIME_INTEGRITY } = await import(
    "../../src/app/speech/phonon-runtime-integrity.js"
  );
  const integrity = {
    ...PHONON_RUNTIME_INTEGRITY,
    "index.js": `sha384-${createHash("sha384")
      .update(PHONON_HIGHLIGHT_FIXTURE_MODULE)
      .digest("base64")}`,
  };
  await page.route("**/app/speech/phonon-runtime-integrity.js", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `export const PHONON_RUNTIME_INTEGRITY = Object.freeze(${JSON.stringify(integrity)});`,
    }),
  );
}

const PHONON_STUB_BASE = "https://huggingface.co/e2e-stub/";
export const PHONON_STUB_WEIGHTS_URL = `${PHONON_STUB_BASE}model.q8.gguf`;
export const PHONON_STUB_BYTES = "e2e-phonon-stub";

/**
 * Point the app at small stub model files with matching hashes, so the real
 * integrity check runs without the 65 MB download.
 * @param {import('playwright/test').Page} page
 * @param {{ download?: string }} [options] Bytes the stub host serves.
 */
export async function routePhononModel(
  page,
  { download = PHONON_STUB_BYTES } = {},
) {
  const integrity = `sha384-${createHash("sha384").update(PHONON_STUB_BYTES).digest("base64")}`;
  const files = Object.fromEntries(
    Object.entries({
      config: "config.json",
      tokenizer: "tokenizer.json",
      voice: "default-voice.safetensors",
      weights: "model.q8.gguf",
    }).map(([key, name]) => [
      key,
      { url: `${PHONON_STUB_BASE}${name}`, integrity },
    ]),
  );
  await page.route("**/app/speech/phonon-model.js", (route) =>
    route.fulfill({
      contentType: "text/javascript; charset=utf-8",
      body: `export const PHONON_MODEL_FILES = ${JSON.stringify(files)};`,
    }),
  );
  await page.route(`${PHONON_STUB_BASE}**`, (route) =>
    route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      body: download,
    }),
  );
}

/**
 * Put a weights file in the Phonon cache, which also skips the download modal.
 * @param {import('playwright/test').Page} page
 * @param {string} body
 */
export async function seedPhononModelCache(page, body) {
  await page.evaluate(
    async ([url, text]) => {
      const cache = await caches.open("phonon-tts-v1");
      await cache.put(url, new Response(text));
    },
    [PHONON_STUB_WEIGHTS_URL, body],
  );
}

/**
 * Current preview highlight word and Phonon playback elapsed seconds.
 * @param {import('playwright/test').Page} page
 */
export async function previewPhononHighlightSample(page) {
  return page.evaluate(() => {
    const frame = document.getElementById("preview-frame");
    const doc = /** @type {HTMLIFrameElement | null} */ (frame)
      ?.contentDocument;
    const highlight = doc?.defaultView?.CSS?.highlights?.get("speech-word");
    const word = highlight?.size
      ? [...highlight][0]?.toString() || ""
      : doc?.querySelector("mark.speech-word")?.textContent || "";
    const fixture = window.__MD_E2E_PHONON__;
    const ctx = fixture?.context;
    const start = fixture?.playbackStart;
    const elapsed =
      ctx && start != null ? Math.max(0, ctx.currentTime - start) : null;
    return {
      word,
      elapsed,
      audioState: ctx?.state || "",
    };
  });
}

/**
 * Collect Phonon highlight samples until playback passes `untilElapsed`.
 * @param {import('playwright/test').Page} page
 * @param {number} untilElapsed
 */
export async function collectPhononHighlightSamples(page, untilElapsed) {
  return page.evaluate(async (limit) => {
    const samples = [];
    const started = performance.now();
    while (performance.now() - started < 8000) {
      const frame = document.getElementById("preview-frame");
      const doc = /** @type {HTMLIFrameElement | null} */ (frame)
        ?.contentDocument;
      const highlight = doc?.defaultView?.CSS?.highlights?.get("speech-word");
      const word = highlight?.size
        ? [...highlight][0]?.toString() || ""
        : doc?.querySelector("mark.speech-word")?.textContent || "";
      const fixture = window.__MD_E2E_PHONON__;
      const ctx = fixture?.context;
      const startAt = fixture?.playbackStart;
      const elapsed =
        ctx && startAt != null ? Math.max(0, ctx.currentTime - startAt) : null;
      if (word && elapsed != null) samples.push({ word, elapsed });
      if (elapsed != null && elapsed >= limit) break;
      await new Promise((resolve) => {
        setTimeout(resolve, 30);
      });
    }
    return samples;
  }, untilElapsed);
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
      // Keep Phonon out of cloud-only fixtures so the cloud-confirm path stays hermetic.
      if (opts.cloudOnly) window.__MD_DISABLE_PHONON__ = true;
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
          if (currentUtterance?._boundaryTimer) {
            clearInterval(currentUtterance._boundaryTimer);
            currentUtterance._boundaryTimer = 0;
          }
          currentUtterance = utterance;
          this.speaking = true;
          this.paused = false;
          const fireBoundary = () => {
            if (currentUtterance !== utterance || !this.speaking) return;
            const boundary = Object.assign(new Event("boundary"), {
              name: "word",
              charIndex: 0,
              charLength: 4,
            });
            utterance.onboundary?.(boundary);
            utterance.dispatchEvent?.(boundary);
          };
          queueMicrotask(() => {
            utterance.onstart?.(new Event("start"));
            utterance.dispatchEvent?.(new Event("start"));
          });
          // Real engines keep emitting word boundaries; one microtask can race
          // the preview highlight path, so repeat while this utterance is active.
          queueMicrotask(fireBoundary);
          utterance._boundaryTimer = setInterval(fireBoundary, 80);
          // Stay "speaking" until cancel — matches a long utterance for aria-pressed checks.
        },
        cancel() {
          this.speaking = false;
          this.paused = false;
          // Prefer canceled/interrupted error (app ignores those) over onend,
          // which would advance the queue and clear aria-pressed immediately.
          const u = currentUtterance;
          currentUtterance = null;
          if (u?._boundaryTimer) {
            clearInterval(u._boundaryTimer);
            u._boundaryTimer = 0;
          }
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
 * @param {{ cloudOnly?: boolean, aiFeatures?: "on" | "prompt" }} [options]
 */
export async function openFreshApp(page, path = "/", options = {}) {
  await preparePage(page, options);
  await page.goto(path);
  await waitForAppReady(page);
  await clearAppStorage(page);
  await page.goto(path);
  await waitForAppReady(page);
  // Empty draft so GUIDE is not re-fetched (null → GUIDE; "" stays empty).
  // IndexedDB wins over the localStorage mirror, and the previous load saved
  // the GUIDE there, so both stores have to be cleared. pagehide flushes the
  // live GUIDE after this write, so draft writes stay pinned to "" until unload.
  await page.evaluate(async () => {
    const content = "";
    const mirror = JSON.stringify({ v: 1, docKey: "untitled", content });
    const setItem = localStorage.setItem.bind(localStorage);
    localStorage.setItem = (key, value) => {
      setItem(key, key === "md-editor:draft" ? mirror : value);
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === "kv" && key === "drafts") {
        value = {
          v: 1,
          byKey: { untitled: { content, updatedAt: Date.now() } },
        };
      }
      return put.call(this, value, key);
    };
    setItem("md-editor:draft", mirror);
    await new Promise((resolve, reject) => {
      const open = indexedDB.open("md-editor-history", 1);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("kv", "readwrite");
        const store = tx.objectStore("kv");
        const get = store.get("drafts");
        get.onsuccess = () => {
          const raw = get.result;
          const map =
            raw && raw.v === 1 && raw.byKey && typeof raw.byKey === "object"
              ? raw
              : { v: 1, byKey: {} };
          map.byKey.untitled = { content, updatedAt: Date.now() };
          store.put(map, "drafts");
          store.delete("draft");
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
  });
  await page.goto(path);
  await waitForAppReady(page);
  await expect(page.locator("#editor")).toHaveValue("");
  await expect(previewLocator(page)).not.toContainText(
    "How to use MushinDraft",
  );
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
