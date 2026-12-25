import { expect, test } from "./fixtures.js";
import {
  collectPhononHighlightSamples,
  fillEditor,
  GUIDE_PARENTHETICAL_SENTENCE,
  headingText,
  installPhononSpeechFixture,
  openFreshApp,
  openSettings,
  PHONON_STUB_BYTES,
  PHONON_STUB_WEIGHTS_URL,
  previewLocator,
  previewPhononHighlightSample,
  routePhononModel,
  seedPhononModelCache,
} from "./helpers.js";

test.describe("layout / speech / print", () => {
  test("collapsing the editor leaves the preview visible", async ({ page }) => {
    await openFreshApp(page);
    await page.locator("#editor").fill("# Hi\n\nBody");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Hi");

    await page.locator("#collapse-editor").click();
    await expect(page.locator("#panes")).toHaveClass(/editor-collapsed/);
    const box = await page.locator("#preview-pane").boundingBox();
    expect(box?.width || 0).toBeGreaterThan(50);
    expect(box?.height || 0).toBeGreaterThan(50);
  });

  test("toolbar stays on one row at 801px", async ({ page }) => {
    await page.setViewportSize({ width: 801, height: 720 });
    await openFreshApp(page);

    const bar = page.locator("#toolbar-bar");
    const box = await bar.boundingBox();
    expect(box?.height || 999).toBeLessThan(80);
  });

  test("narrow viewport keeps toolbar-bar inside overflow panel", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 720 });
    await openFreshApp(page);

    const bar = page.locator("#toolbar-actions > #toolbar-bar");
    await expect(bar).toBeAttached();
    // Closed overflow: bar must not paint in the header row.
    await expect(bar).toBeHidden();
    await page.locator("#overflow-btn").click();
    await expect(bar).toBeVisible();
  });

  test("speak button toggles with stubbed speechSynthesis", async ({
    page,
  }) => {
    await openFreshApp(page);
    await page
      .locator("#editor")
      .fill("# Speak\n\nHello world from the preview.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Speak");

    const speak = page.locator("#speak-btn");
    await expect(speak).toBeVisible();
    await speak.click();
    await expect(speak).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const frame = document.getElementById("preview-frame");
          const doc = /** @type {HTMLIFrameElement | null} */ (frame)
            ?.contentDocument;
          const highlight =
            doc?.defaultView?.CSS?.highlights?.get("speech-word");
          if (highlight?.size) return [...highlight][0]?.toString() || "";
          return doc?.querySelector("mark.speech-word")?.textContent || "";
        }),
      )
      .toMatch(/Spea/);
    await speak.click();
    await expect(speak).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const frame = document.getElementById("preview-frame");
          const doc = /** @type {HTMLIFrameElement | null} */ (frame)
            ?.contentDocument;
          return Boolean(
            doc?.defaultView?.CSS?.highlights?.has("speech-word") ||
              doc?.querySelector("mark.speech-word"),
          );
        }),
      )
      .toBe(false);
  });

  test("play/pause wave shows and moves only while reading", async ({
    page,
  }) => {
    await openFreshApp(page);
    await fillEditor(page, "# Speak\n\nHello world from the preview.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Speak");

    const speak = page.locator("#speak-btn");
    const pause = page.locator("#speak-pause-btn");
    const viz = pause.locator(".speak-viz");
    await expect(viz).toBeHidden();
    await speak.click();
    await expect(viz).toBeVisible();
    await expect(pause).toHaveClass(/is-playing/);
    const accent = await viz.evaluate((el) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--chrome-focus)";
      document.body.append(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return { wave: getComputedStyle(el).color, expected };
    });
    expect(accent.wave).toBe(accent.expected);
    const strand = viz.locator("path").first();
    const shape = () => strand.getAttribute("d");
    const first = await shape();
    await expect.poll(shape).not.toBe(first);
    await pause.click();
    await expect(viz).toBeHidden();
    // It keeps moving through the fade, then stops.
    await page.waitForTimeout(500);
    const held = await shape();
    await page.waitForTimeout(100);
    expect(await shape()).toBe(held);
    await pause.click();
    await expect(viz).toBeVisible();
    await speak.click();
    await expect(viz).toBeHidden();
  });

  test("cloud-only voices confirm before read-aloud starts", async ({
    page,
  }) => {
    await openFreshApp(page, "/", { cloudOnly: true });
    await page.locator("#editor").fill("# Speak\n\nHello from a cloud voice.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Speak");

    const speak = page.locator("#speak-btn");
    const modal = page.locator("#cloud-speech-modal");
    await speak.click();
    await expect(modal).toBeVisible();
    await expect(speak).toHaveAttribute("aria-pressed", "false");

    await modal.locator('button[value="cancel"]').click();
    await expect(modal).toBeHidden();
    await expect(speak).toHaveAttribute("aria-pressed", "false");

    await speak.click();
    await expect(modal).toBeVisible();
    await modal.locator('button[value="continue"]').click();
    await expect(modal).toBeHidden();
    await expect(speak).toHaveAttribute("aria-pressed", "true");

    await speak.click();
    await expect(speak).toHaveAttribute("aria-pressed", "false");
    await speak.click();
    await expect(modal).toBeHidden();
    await expect(speak).toHaveAttribute("aria-pressed", "true");
  });

  test("cloud voices are capped at 2x", async ({ page }) => {
    await openFreshApp(page, "/", { cloudOnly: true });
    await page.locator("#editor").fill("# Speak\n\nHello from a cloud voice.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Speak");
    await page.evaluate(() => {
      const synth = window.speechSynthesis;
      const speak = synth.speak.bind(synth);
      window.__rates = [];
      synth.speak = (utterance) => {
        window.__rates.push(utterance.rate);
        speak(utterance);
      };
    });
    await page.locator("#voice-menu-btn").click();
    await page.locator("#speech-rate").fill("5");
    await page.locator("#speech-rate").press("Enter");
    await page.locator("#speak-btn").click();
    await page.locator('#cloud-speech-modal button[value="continue"]').click();
    await expect.poll(() => page.evaluate(() => window.__rates)).toEqual([2]);
  });

  test("voice menu lists Phonon 31M offline option", async ({ page }) => {
    await openFreshApp(page);
    await expect(page.locator("#voice-menu-btn")).toHaveAttribute(
      "aria-label",
      "Voice and playback speed",
    );
    await page.locator("#voice-menu-btn").click();
    const voiceMenu = page.locator("#voice-menu");
    await expect(voiceMenu).toBeVisible();
    await expect(voiceMenu).toHaveAttribute(
      "aria-label",
      "Voice and playback speed",
    );
    await expect(
      voiceMenu.getByRole("option", { name: /Phonon 31M/i }),
    ).toBeVisible();
    await expect(page.locator("#phonon-download-modal")).toBeAttached();
  });

  test.describe("Phonon with stubbed model files", () => {
    // page.route cannot intercept modules that a service worker serves.
    test.use({ serviceWorkers: "block" });

    test("Phonon highlight holds the GUIDE parenthetical pause", async ({
      page,
    }) => {
      // Hermetic Phonon: known PCM with a pause before "install", no 65 MB download.
      await installPhononSpeechFixture(page);
      await routePhononModel(page);
      await openFreshApp(page);
      // A tampered cache entry must be replaced before the model loads.
      await seedPhononModelCache(page, "tampered");
      await fillEditor(page, GUIDE_PARENTHETICAL_SENTENCE);
      await expect(previewLocator(page, "p")).toHaveText(
        GUIDE_PARENTHETICAL_SENTENCE,
      );

      await page.locator("#voice-menu-btn").click();
      await page
        .locator("#voice-menu")
        .getByRole("option", { name: /Phonon 31M/i })
        .click();

      const speak = page.locator("#speak-btn");
      await speak.click();
      await expect(speak).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#phonon-download-modal")).toBeHidden();
      await expect
        .poll(async () => (await previewPhononHighlightSample(page)).word)
        .not.toBe("");

      const weights = await page.evaluate(async (url) => {
        const cache = await caches.open("phonon-tts-v1");
        return {
          cached: await (await cache.match(url))?.text(),
          loaded: window.__MD_E2E_PHONON__.loadedWeights,
        };
      }, PHONON_STUB_WEIGHTS_URL);
      expect(weights).toEqual({
        cached: PHONON_STUB_BYTES,
        loaded: PHONON_STUB_BYTES,
      });

      const samples = await collectPhononHighlightSamples(page, 2.35);
      const wordNear = (target) => {
        let best = null;
        for (const sample of samples) {
          if (
            !best ||
            Math.abs(sample.elapsed - target) < Math.abs(best.elapsed - target)
          ) {
            best = sample;
          }
        }
        expect(best, `no highlight sample near ${target}s`).toBeTruthy();
        expect(Math.abs(best.elapsed - target)).toBeLessThan(0.08);
        return best.word;
      };

      expect(samples.length).toBeGreaterThan(8);
      expect(samples.some((sample) => sample.word === "browser")).toBe(true);
      // Linear mapping over the full clip would already be on "install" here.
      expect(wordNear(1.86)).toBe("(or");
      // Character-rate streaming estimate would already have advanced to "install".
      expect(wordNear(1.95)).toBe("(or");
      // A highlight that lags the waveform would still be on "(or".
      expect(wordNear(2.15)).toBe("install");
      expect(
        samples.filter(
          (sample) => sample.elapsed < 2.0 && sample.word === "install",
        ),
      ).toEqual([]);

      await speak.click();
      await expect(speak).toHaveAttribute("aria-pressed", "false");
      await expect
        .poll(async () => (await previewPhononHighlightSample(page)).word)
        .toBe("");
    });

    test("Phonon refuses a download that fails its integrity check", async ({
      page,
    }) => {
      await installPhononSpeechFixture(page);
      await routePhononModel(page, { download: "tampered" });
      await openFreshApp(page);
      await seedPhononModelCache(page, "tampered");
      await fillEditor(page, "Hello there.");
      await expect(previewLocator(page, "p").first()).toHaveText(
        "Hello there.",
      );
      await page.locator("#voice-menu-btn").click();
      await page
        .locator("#voice-menu")
        .getByRole("option", { name: /Phonon 31M/i })
        .click();

      await page.locator("#speak-btn").click();
      await expect(page.getByText(/Integrity check failed/)).toBeVisible();
      await expect(page.locator("#speak-btn")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    });

    /** Read `markdown` aloud with the stubbed Phonon voice. */
    async function speakWithPhonon(page, markdown, { delayMs = 0 } = {}) {
      await installPhononSpeechFixture(page);
      await routePhononModel(page);
      await openFreshApp(page);
      await seedPhononModelCache(page, PHONON_STUB_BYTES);
      await fillEditor(page, markdown);
      const heading = markdown.match(/^#\s+(.+)$/m)?.[1];
      if (heading) {
        await expect(
          previewLocator(page, "h1").filter({ hasText: heading }),
        ).toBeVisible();
      }
      await page.evaluate((ms) => {
        window.__MD_E2E_PHONON__.delayMs = ms;
      }, delayMs);
      await page.locator("#voice-menu-btn").click();
      await page
        .locator("#voice-menu")
        .getByRole("option", { name: /Phonon 31M/i })
        .click();
      await page.locator("#speak-btn").click();
    }

    const spoken = (page) =>
      page.evaluate(() => window.__MD_E2E_PHONON__.spoken);
    const word = async (page) =>
      (await previewPhononHighlightSample(page)).word;

    // Each stubbed line is 3.6s of audio, so this outlasts a whole line.
    const LONGER_THAN_A_LINE_MS = 5000;

    const SECTIONS = [
      "# Alpha",
      "",
      "Apples are red.",
      "",
      "# Bravo",
      "",
      "Bananas are yellow.",
      "",
      "# Charlie",
      "",
      "Cherries are dark.",
    ].join("\n");

    test("Phonon wave settles during the silence in the clip", async ({
      page,
    }) => {
      await speakWithPhonon(page, `# Pause\n\n${GUIDE_PARENTHETICAL_SENTENCE}`);
      await expect
        .poll(async () => (await previewPhononHighlightSample(page)).word)
        .not.toBe("");

      const samples = await page.evaluate(async () => {
        const path = document.querySelector("#speak-pause-btn .speak-viz path");
        const spread = () => {
          const d = path?.getAttribute("d") || "";
          let max = 0;
          for (const match of d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)) {
            const radius = Math.hypot(
              Number(match[1]) - 20,
              Number(match[2]) - 20,
            );
            max = Math.max(max, Math.abs(radius - 12));
          }
          return max;
        };
        const out = [];
        const started = performance.now();
        while (performance.now() - started < 8000) {
          const fixture = window.__MD_E2E_PHONON__;
          const ctx = fixture?.context;
          const startAt = fixture?.playbackStart;
          const elapsed =
            ctx && startAt != null
              ? Math.max(0, ctx.currentTime - startAt)
              : null;
          if (elapsed != null) out.push({ elapsed, spread: spread() });
          if (elapsed != null && elapsed >= 2.3) break;
          await new Promise((resolve) => {
            setTimeout(resolve, 30);
          });
        }
        return out;
      });

      const voiced = samples.filter(
        (sample) => sample.elapsed > 0.4 && sample.elapsed < 1.5,
      );
      // The clip is silent from 1.7s to 2.03s. The wave eases shut across
      // that gap, then opens again when speech resumes.
      const silent = samples.filter(
        (sample) => sample.elapsed > 1.95 && sample.elapsed < 2.03,
      );
      const resumed = samples.filter((sample) => sample.elapsed > 2.15);
      expect(voiced.length).toBeGreaterThan(3);
      expect(silent.length).toBeGreaterThan(1);
      expect(resumed.length).toBeGreaterThan(1);
      const voicedSpread = Math.max(...voiced.map((sample) => sample.spread));
      expect(voicedSpread).toBeGreaterThan(1);
      expect(Math.max(...silent.map((sample) => sample.spread))).toBeLessThan(
        0.5,
      );
      expect(
        Math.max(...resumed.map((sample) => sample.spread)),
      ).toBeGreaterThan(1);
    });

    test("Phonon pause freezes the highlight and does not read on", async ({
      page,
    }) => {
      await speakWithPhonon(page, SECTIONS);
      await expect.poll(() => word(page)).toBe("Alpha");
      const pause = page.locator("#speak-pause-btn");
      await pause.click();
      await expect(pause).toHaveAttribute("aria-pressed", "true");
      const held = await previewPhononHighlightSample(page);

      await page.waitForTimeout(LONGER_THAN_A_LINE_MS);
      expect(await word(page)).toBe(held.word);
      expect(await spoken(page)).toHaveLength(1);
      expect((await previewPhononHighlightSample(page)).audioState).toBe(
        "suspended",
      );

      await pause.click();
      await expect(pause).toHaveAttribute("aria-pressed", "false");
      await expect.poll(async () => (await spoken(page)).length).toBe(2);
      expect((await spoken(page))[1]).toContain("Apples");
    });

    test("Phonon highlight does not go back while audio generates", async ({
      page,
    }) => {
      const words = "one two three four five six seven eight nine ten";
      await installPhononSpeechFixture(page);
      // A short first burst, then far more audio than the text suggests.
      await page.addInitScript(() => {
        if (window.__MD_E2E_PHONON__) {
          window.__MD_E2E_PHONON__.parts = [
            [0.5, 1500],
            [20, 1500],
          ];
        }
      });
      await routePhononModel(page);
      await openFreshApp(page);
      await seedPhononModelCache(page, PHONON_STUB_BYTES);
      await fillEditor(page, words);
      await expect(previewLocator(page, "p").first()).toBeVisible();
      await page.locator("#voice-menu-btn").click();
      await page
        .locator("#voice-menu")
        .getByRole("option", { name: /Phonon 31M/i })
        .click();
      await page.locator("#speak-btn").click();

      const painted = await page.evaluate(async () => {
        const frame = /** @type {HTMLIFrameElement} */ (
          document.getElementById("preview-frame")
        );
        const registry = frame.contentWindow.CSS.highlights;
        const set = registry.set.bind(registry);
        const seen = [];
        registry.set = (name, highlight) => {
          seen.push([...highlight][0].startOffset);
          return set(name, highlight);
        };
        await new Promise((resolve) => {
          setTimeout(resolve, 2400);
        });
        registry.set = set;
        return seen;
      });
      expect(painted.at(-1)).toBeGreaterThan(0);
      expect(painted).toEqual([...painted].sort((a, b) => a - b));
    });

    test("Phonon at 2x halves the audio and the highlight keeps up", async ({
      page,
    }) => {
      await installPhononSpeechFixture(page);
      await routePhononModel(page);
      await openFreshApp(page);
      await seedPhononModelCache(page, PHONON_STUB_BYTES);
      await fillEditor(page, GUIDE_PARENTHETICAL_SENTENCE);
      await expect(previewLocator(page, "p").first()).toBeVisible();
      await page.locator("#voice-menu-btn").click();
      await page
        .locator("#voice-menu")
        .getByRole("option", { name: /Phonon 31M/i })
        .click();
      await page.locator("#voice-menu-btn").click();
      await page.locator("#speech-rate").fill("2");
      await page.locator("#speak-btn").click();

      const samples = await collectPhononHighlightSamples(page, 1.75);
      // The stub's second clause starts at 2.03s of audio: about 1s at 2x.
      const install = samples.find((sample) => sample.word === "install");
      expect(install?.elapsed).toBeGreaterThan(0.85);
      expect(install?.elapsed).toBeLessThan(1.3);
      expect(samples.at(-1)?.word).toBe("App).");
      const seconds = await page.evaluate(
        () => window.__MD_E2E_PHONON__.scheduledSeconds,
      );
      expect(seconds).toBeCloseTo(1.8, 2);
    });

    test("changing speed mid-read starts the sentence over, still paused", async ({
      page,
    }) => {
      await speakWithPhonon(page, SECTIONS);
      await expect.poll(() => word(page)).toBe("Alpha");
      await page.locator("#speak-pause-btn").click();
      await page.locator("#voice-menu-btn").click();
      await page.locator("#speech-rate").fill("1.5");
      await page.locator("#speech-rate").press("Enter");

      await expect.poll(async () => (await spoken(page)).length).toBe(2);
      expect((await spoken(page))[1]).toBe("Alpha.");
      await expect(page.locator("#speak-pause-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    });

    test("browser voices get the speed, which is remembered", async ({
      page,
    }) => {
      await openFreshApp(page);
      await fillEditor(page, SECTIONS);
      await expect(previewLocator(page, "h1").first()).toContainText("Alpha");
      await page.evaluate(() => {
        const synth = window.speechSynthesis;
        const speak = synth.speak.bind(synth);
        window.__rates = [];
        synth.speak = (utterance) => {
          window.__rates.push(utterance.rate);
          speak(utterance);
        };
      });
      const rates = () => page.evaluate(() => window.__rates);
      await page.locator("#speak-btn").click();
      await expect.poll(rates).toEqual([1]);

      const field = page.locator("#speech-rate");
      await page.locator("#voice-menu-btn").click();
      await expect(field).toHaveValue("1.0");
      await expect(page.locator("#speech-rate-options option")).toHaveCount(7);
      // Focusing empties the field so every suggestion is offered.
      await field.focus();
      await expect(field).toHaveValue("");
      await field.blur();
      await expect(field).toHaveValue("1.0");

      await field.fill("3");
      await field.press("Enter");
      await expect.poll(rates).toEqual([1, 3]);
      await field.fill("fast");
      await field.press("Enter");
      await expect(field).toHaveValue("3");

      await page.reload();
      await page.locator("#voice-menu-btn").click();
      await expect(field).toHaveValue("3");
    });

    test("Phonon stays paused when paused before any audio arrives", async ({
      page,
    }) => {
      await speakWithPhonon(page, SECTIONS, { delayMs: 1000 });
      await expect.poll(async () => (await spoken(page)).length).toBe(1);
      const pause = page.locator("#speak-pause-btn");
      await pause.click();

      await page.waitForTimeout(LONGER_THAN_A_LINE_MS);
      expect(await word(page)).toBe("");
      expect(await spoken(page)).toHaveLength(1);

      await pause.click();
      await expect.poll(() => word(page)).toBe("Alpha");
    });

    test("Phonon next and previous move between sections", async ({ page }) => {
      await speakWithPhonon(page, SECTIONS);
      const next = page.locator("#speak-next-btn");
      const prev = page.locator("#speak-prev-btn");
      const lastSpoken = async () => (await spoken(page)).at(-1);
      await expect.poll(() => word(page)).toBe("Alpha");

      await next.click();
      await expect.poll(lastSpoken).toContain("Bravo");
      await expect.poll(() => word(page)).toBe("Bravo");

      await next.click();
      await expect.poll(() => word(page)).toBe("Charlie");
      await expect(next).toBeDisabled();

      await prev.click();
      await expect.poll(() => word(page)).toBe("Bravo");
      await expect(next).toBeEnabled();

      // Skipping while paused starts the new section playing.
      const pause = page.locator("#speak-pause-btn");
      await pause.click();
      await prev.click();
      await expect(pause).toHaveAttribute("aria-pressed", "false");
      await expect.poll(() => word(page)).toBe("Alpha");

      // Previous on the first section restarts it.
      const count = (await spoken(page)).length;
      await prev.click();
      await expect
        .poll(async () => (await spoken(page)).length)
        .toBe(count + 1);
      expect(await lastSpoken()).toContain("Alpha");

      // Two quick skips land on the last one, with nothing left over.
      await next.click();
      await next.click();
      await expect.poll(() => word(page)).toBe("Charlie");
      await expect.poll(lastSpoken).toContain("Cherries");
      expect(await spoken(page)).not.toContainEqual(
        expect.stringContaining("Bananas"),
      );
    });

    /** Record what the stubbed browser voice is asked to say. */
    const recordBrowserVoice = (page) =>
      page.evaluate(() => {
        window.__browserSpoken = [];
        const speak = window.speechSynthesis.speak.bind(window.speechSynthesis);
        window.speechSynthesis.speak = (utterance) => {
          window.__browserSpoken.push(utterance.text);
          speak(utterance);
        };
      });
    const browserSpoken = (page) => page.evaluate(() => window.__browserSpoken);
    const chooseVoice = async (page, name) => {
      await page.locator("#voice-menu-btn").click();
      await page.locator("#voice-menu").getByRole("option", { name }).click();
    };

    test("switching voices keeps the place and the pause", async ({ page }) => {
      await speakWithPhonon(page, SECTIONS);
      await recordBrowserVoice(page);
      await page.locator("#speak-next-btn").click();
      await expect.poll(() => word(page)).toBe("Bravo");

      await chooseVoice(page, /Samantha/);
      await expect.poll(() => browserSpoken(page)).toEqual(["Bravo."]);
      await expect(page.locator("#speak-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      const pause = page.locator("#speak-pause-btn");
      await pause.click();
      const before = (await spoken(page)).length;
      await chooseVoice(page, /Phonon 31M/i);
      await expect
        .poll(async () => (await spoken(page)).length)
        .toBe(before + 1);
      expect((await spoken(page)).at(-1)).toContain("Bravo");
      await expect(pause).toHaveAttribute("aria-pressed", "true");
      await expect
        .poll(async () => (await previewPhononHighlightSample(page)).audioState)
        .toBe("suspended");

      await chooseVoice(page, /Samantha/);
      await expect(pause).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await browserSpoken(page)).length).toBe(2);
    });

    test("switching to Phonon mid-read asks before downloading", async ({
      page,
    }) => {
      await installPhononSpeechFixture(page);
      await routePhononModel(page);
      await openFreshApp(page);
      await fillEditor(page, SECTIONS);
      await expect(
        previewLocator(page, "h1").filter({ hasText: "Alpha" }),
      ).toBeVisible();
      await page.locator("#speak-btn").click();
      const modal = page.locator("#phonon-download-modal");
      // The prompt only appears mid-read, so fail here if reading has stopped.
      await expect(page.locator("#speak-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      await chooseVoice(page, /Phonon 31M/i);
      await expect(modal).toBeVisible();
      await modal.locator('button[value="cancel"]').click();
      expect(await spoken(page)).toEqual([]);
      await page.locator("#voice-menu-btn").click();
      await expect(
        page.locator("#voice-menu").getByRole("option", { name: /Samantha/ }),
      ).toHaveAttribute("aria-selected", "true");
      await page.locator("#voice-menu-btn").click();

      await chooseVoice(page, /Phonon 31M/i);
      await modal.locator('button[value="continue"]').click();
      await expect.poll(() => word(page)).toBe("Alpha");
    });
  });

  test("print media does not change data-theme", async ({ page }) => {
    await openFreshApp(page);
    await openSettings(page);
    await page.locator("#theme-select").selectOption("github-dark");
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      "github-dark",
    );

    await page.emulateMedia({ media: "print" });
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      "github-dark",
    );
  });

  test("print media hides chrome and keeps preview for every theme", async ({
    page,
  }) => {
    const themes = [
      "github-light",
      "github-dark",
      "sepia",
      "terminal",
      "salesforce",
      "fancy",
      "zen",
    ];
    await openFreshApp(page);
    await fillEditor(
      page,
      ["# Print", "", "```js", "const x = 1;", "```", ""].join("\n"),
    );
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Print");
    await expect(previewLocator(page, ".line-num").first()).toBeVisible();

    for (const theme of themes) {
      await openSettings(page);
      await page.locator("#theme-select").selectOption(theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      // Zen stylesheet is lazy; wait until the frame mirrors the theme.
      await expect
        .poll(async () =>
          page.locator("#preview-frame").evaluate((frame) => {
            const doc = /** @type {HTMLIFrameElement} */ (frame)
              .contentDocument;
            return doc?.documentElement?.getAttribute("data-theme") || "";
          }),
        )
        .toBe(theme);

      await page.emulateMedia({ media: "print" });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.locator(".toolbar")).toBeHidden();
      await expect(page.locator(".editor-pane")).toBeHidden();
      await expect(page.locator(".preview-pane")).toBeVisible();
      await expect
        .poll(async () =>
          page.locator(".preview-pane").evaluate((el) => {
            const cs = getComputedStyle(el);
            return {
              display: cs.display,
              overflow: cs.overflow,
              backgroundColor: cs.backgroundColor,
              boxShadow: cs.boxShadow,
            };
          }),
        )
        .toEqual({
          display: "block",
          overflow: "visible",
          backgroundColor: "rgb(255, 255, 255)",
          boxShadow: "none",
        });
      // Fancy/zen equal-specificity page color needs print `background: #fff !important`.
      await expect
        .poll(async () =>
          page.locator("html").evaluate((el) => {
            const cs = getComputedStyle(el);
            return {
              backgroundImage: cs.backgroundImage,
              backgroundColor: cs.backgroundColor,
            };
          }),
        )
        .toEqual({
          backgroundImage: "none",
          backgroundColor: "rgb(255, 255, 255)",
        });
      await expect
        .poll(async () =>
          page.locator("body").evaluate((el) => {
            const cs = getComputedStyle(el);
            return {
              backgroundImage: cs.backgroundImage,
              backgroundColor: cs.backgroundColor,
              color: cs.color,
            };
          }),
        )
        .toEqual({
          backgroundImage: "none",
          backgroundColor: "rgb(255, 255, 255)",
          color: "rgb(31, 35, 40)",
        });

      await expect
        .poll(async () =>
          page.locator("#preview-frame").evaluate((frame) => {
            const doc = /** @type {HTMLIFrameElement} */ (frame)
              .contentDocument;
            const link = doc?.getElementById("print-css");
            return Boolean(
              link?.sheet || (link?.href && link.media === "print"),
            );
          }),
        )
        .toBe(true);

      // print.css is mirrored into the preview frame (media=print) and forces
      // light github-like --syntax-comment (#6a737d) for every theme.
      await expect
        .poll(
          async () => {
            const color = await previewLocator(page, ".line-num")
              .first()
              .evaluate((el) => getComputedStyle(el).color);
            return color;
          },
          { timeout: 10000 },
        )
        .toBe("rgb(106, 115, 125)");

      await page.emulateMedia({ media: "screen" });
    }
  });

  test("print media keeps group-A preview chrome after dropping !important", async ({
    page,
  }) => {
    // Salesforce/Fancy style blockquotes/links harder; print must still win
    // without !important on those group-A declarations.
    const themes = ["salesforce", "fancy"];
    const doc = [
      "---",
      "title: Frontmatter",
      "---",
      "",
      "# Group A",
      "",
      "> Quoted line",
      "",
      "> [!NOTE]",
      "> Note body",
      "",
      "| Col | Val |",
      "| --- | --- |",
      "| a | 1 |",
      "",
      "[Link](https://example.com)",
      "",
      "```js",
      "const x = 1;",
      "```",
      "",
    ].join("\n");

    await openFreshApp(page);
    await fillEditor(page, doc);
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Group A");
    await expect(previewLocator(page, "blockquote").first()).toBeVisible();
    await expect(previewLocator(page, ".markdown-alert-note")).toBeVisible();
    await expect(
      previewLocator(page, "table.markdown-frontmatter"),
    ).toBeVisible();

    for (const theme of themes) {
      await openSettings(page);
      await page.locator("#theme-select").selectOption(theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect
        .poll(async () =>
          page.locator("#preview-frame").evaluate((frame) => {
            const frameDoc = /** @type {HTMLIFrameElement} */ (frame)
              .contentDocument;
            return frameDoc?.documentElement?.getAttribute("data-theme") || "";
          }),
        )
        .toBe(theme);

      await page.emulateMedia({ media: "print" });

      await expect
        .poll(async () =>
          previewLocator(page, "blockquote")
            .first()
            .evaluate((el) => {
              const cs = getComputedStyle(el);
              return {
                backgroundColor: cs.backgroundColor,
                borderTopLeftRadius: cs.borderTopLeftRadius,
                borderLeftWidth: cs.borderLeftWidth,
                borderLeftColor: cs.borderLeftColor,
                color: cs.color,
                paddingLeft: cs.paddingLeft,
              };
            }),
        )
        .toEqual({
          backgroundColor: "rgba(0, 0, 0, 0)",
          borderTopLeftRadius: "0px",
          borderLeftWidth: "3px",
          borderLeftColor: "rgb(209, 217, 224)",
          color: "rgb(101, 109, 118)",
          paddingLeft: "16px",
        });

      await expect
        .poll(async () =>
          previewLocator(page, ".markdown-alert-note").evaluate((el) => {
            const cs = getComputedStyle(el);
            return {
              backgroundColor: cs.backgroundColor,
              borderLeftColor: cs.borderLeftColor,
            };
          }),
        )
        .toEqual({
          backgroundColor: "rgba(0, 0, 0, 0)",
          borderLeftColor: "rgb(9, 105, 218)",
        });

      await expect
        .poll(async () =>
          previewLocator(page, "table.markdown-frontmatter").evaluate((el) => {
            const cs = getComputedStyle(el);
            return { display: cs.display, overflow: cs.overflow };
          }),
        )
        .toEqual({ display: "table", overflow: "visible" });

      await expect
        .poll(async () =>
          previewLocator(page, "table")
            .filter({ hasNot: page.locator("table.markdown-frontmatter") })
            .first()
            .evaluate((el) => {
              const cs = getComputedStyle(el);
              return { display: cs.display, overflow: cs.overflow };
            }),
        )
        .toEqual({ display: "table", overflow: "visible" });

      await expect
        .poll(async () =>
          previewLocator(page, "a")
            .filter({ hasText: "Link" })
            .evaluate((el) => getComputedStyle(el).fontWeight),
        )
        .toMatch(/^(400|normal)$/);

      await expect
        .poll(async () =>
          previewLocator(page, "pre")
            .first()
            .evaluate((el) => {
              const cs = getComputedStyle(el);
              return { overflow: cs.overflow, whiteSpace: cs.whiteSpace };
            }),
        )
        .toEqual({ overflow: "visible", whiteSpace: "pre-wrap" });

      await page.emulateMedia({ media: "screen" });
    }
  });

  test("print media shows preview even when preview pane is collapsed", async ({
    page,
  }) => {
    await openFreshApp(page);
    await fillEditor(page, "# Collapsed print\n\nBody stays printable.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Collapsed print");

    await page.locator("#collapse-preview").click();
    await expect(page.locator("#panes")).toHaveClass(/preview-collapsed/);

    await page.emulateMedia({ media: "print" });
    await expect(page.locator(".preview-pane")).toBeVisible();
    await expect
      .poll(async () =>
        page.locator("#panes").evaluate((el) => {
          const cs = getComputedStyle(el);
          return {
            editor: cs.getPropertyValue("--editor-track").trim(),
            preview: cs.getPropertyValue("--preview-track").trim(),
            splitter: cs.getPropertyValue("--splitter-track").trim(),
          };
        }),
      )
      .toEqual({
        editor: "0%",
        preview: "100%",
        splitter: "0px",
      });
    await expect(previewLocator(page, "h1")).toBeVisible();
  });

  test("print media reveals folded section bodies", async ({ page }) => {
    await openFreshApp(page);
    await fillEditor(
      page,
      [
        "# Title",
        "",
        "Hidden body for print.",
        "",
        "# Next",
        "",
        "Visible.",
      ].join("\n"),
    );
    await expect
      .poll(async () => headingText(previewLocator(page, "h1").first()))
      .toBe("Title");

    const title = previewLocator(page, "h1").filter({
      has: page.locator(":scope > .md-section-label", { hasText: "Title" }),
    });
    await title.locator(":scope > .md-section-toggle").click();
    await expect(
      previewLocator(page, ".md-section-folded").filter({
        hasText: "Hidden body for print.",
      }),
    ).toBeHidden();

    await page.emulateMedia({ media: "print" });
    await expect(
      previewLocator(page, ".md-section-folded").filter({
        hasText: "Hidden body for print.",
      }),
    ).toBeVisible();
    await expect
      .poll(async () =>
        previewLocator(page, ".md-section-folded")
          .filter({ hasText: "Hidden body for print." })
          .evaluate((el) => getComputedStyle(el).display),
      )
      .not.toBe("none");
  });

  test("desktop kebab opens theme and print controls", async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 720 });
    await openFreshApp(page);

    await expect(page.locator("#overflow-btn")).toBeVisible();
    await expect(page.locator("#toolbar-actions")).toBeHidden();
    await expect(page.locator("#print-btn")).toBeHidden();
    await expect(page.locator("#toolbar-bar")).toBeVisible();
    await page.locator("#overflow-btn").click();
    await expect(page.locator("#toolbar-actions")).toBeVisible();
    await expect(page.locator("#print-btn")).toBeVisible();
    await page.locator("#theme-select").selectOption("sepia");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");
  });
});
