import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.js";
import {
  clickHelp,
  closeSettings,
  fillEditor,
  headingText,
  openFreshApp,
  openSettings,
  preparePage,
  previewLocator,
  waitForAppReady,
} from "./helpers.js";

const mermaidFixture = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../mermaid_file.md"),
  "utf8",
);

test.describe("editor + render", () => {
  test("live-renders GFM headings and lists", async ({ page }) => {
    await openFreshApp(page);

    await page.locator("#editor").fill("# Hello\n\n- one\n- two");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Hello");
    await expect(previewLocator(page, "li")).toHaveCount(2);
  });

  test("editor gutter numbers follow the source lines", async ({ page }) => {
    await openFreshApp(page);
    await fillEditor(page, "alpha\nbeta\ngamma");
    await expect(page.locator("#editor-gutter .editor-gutter-num")).toHaveText([
      "1",
      "2",
      "3",
    ]);
    await fillEditor(page, "alpha\nbeta\ngamma\ndelta");
    await expect(page.locator("#editor-gutter .editor-gutter-num")).toHaveText([
      "1",
      "2",
      "3",
      "4",
    ]);
  });

  test("format bar bold wraps the selection", async ({ page }) => {
    await openFreshApp(page);
    const editor = page.locator("#editor");
    await editor.fill("hello world");
    await editor.evaluate((el) => {
      el.focus();
      el.setSelectionRange(0, 5);
    });
    await page.locator('#format-bar [data-format="bold"]').click();
    await expect(editor).toHaveValue("**hello** world");
  });

  test("format bar Table inserts a pipe table", async ({ page }) => {
    await openFreshApp(page);
    const editor = page.locator("#editor");
    await editor.fill("");
    await editor.focus();
    await page.locator('.format-bar-wide [data-format="table"]').click();
    await expect(editor).toHaveValue(/\| Column 1 \| Column 2 \| Column 3 \|/);
    await expect(editor).toHaveValue(/\| -------- \| -------- \| -------- \|/);
  });

  test("format bar Image from file embeds a data URI", async ({ page }) => {
    await openFreshApp(page);
    const editor = page.locator("#editor");
    await editor.fill("photo");
    await editor.evaluate((el) => {
      el.focus();
      el.setSelectionRange(0, 5);
    });

    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const [fileChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('.format-bar-wide [data-format="image-file"]').click(),
    ]);
    await fileChooser.setFiles({
      name: "dot.png",
      mimeType: "image/png",
      buffer: Buffer.from(pngBase64, "base64"),
    });
    // Selection becomes alt text; long data URIs collapse in the editor display.
    await expect(editor).toHaveValue(/!\[photo\]\(data:image\/png;base64,/);
  });

  test("format bar uses kebab overflow when the editor pane is narrow", async ({
    page,
  }) => {
    await openFreshApp(page);
    // Shrink only the editor column (viewport stays wide) — same as dragging the splitter.
    await page.locator("#panes").evaluate((el) => {
      el.style.setProperty("--split", "22%");
    });
    await expect(page.locator("#format-bar")).toHaveClass(/is-compact/);
    await expect(page.locator("#format-more-btn")).toBeVisible();
    await expect(
      page.locator('.format-bar-wide [data-format="table"]'),
    ).toBeHidden();

    const editor = page.locator("#editor");
    await editor.fill("");
    await editor.focus();
    await page.locator("#format-more-btn").click();
    await page.locator('#format-more-menu [data-format="table"]').click();
    await expect(editor).toHaveValue(/\| Column 1 \| Column 2 \| Column 3 \|/);
  });

  test("open file button is keyboard-focusable", async ({ page }) => {
    await openFreshApp(page);

    await page.locator("#files-toggle-btn").click();
    const openFile = page.locator("#files-open-file-btn");
    await expect(openFile).toBeVisible();
    await openFile.focus();
    await expect(openFile).toBeFocused();
  });

  test("open file via picker accepts clean and Save writes back", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.__mdOpenWrites = [];
      window.showOpenFilePicker = async () => {
        const handle = {
          kind: "file",
          name: "opened.md",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            const blob = new Blob(["# Opened\n\nFrom disk."], {
              type: "text/markdown",
            });
            return new File([blob], "opened.md", {
              type: "text/markdown",
              lastModified: 1_700_000_000_000,
            });
          },
          createWritable: async () => ({
            write: async (text) => {
              window.__mdOpenWrites.push(String(text));
            },
            close: async () => {},
          }),
        };
        return [handle];
      };
    });

    // Untitled empty draft can look dirty vs snapshot — allow discard to open.
    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await expect(page.locator("#editor")).toHaveValue(/# Opened/);
    await page.locator("#external-modal .external-modal-accept").click();
    await expect(page.locator("#external-modal")).toBeHidden();
    await expect(page.locator("#save-btn")).not.toHaveClass(/is-dirty/);

    await fillEditor(page, "# Opened\n\nEdited.");
    await expect(page.locator("#save-btn")).toHaveClass(/is-dirty/);
    await page.locator("#save-btn").click();
    await expect
      .poll(async () => page.evaluate(() => window.__mdOpenWrites.length))
      .toBeGreaterThan(0);
    await expect(page.locator("#save-btn")).not.toHaveClass(/is-dirty/);
  });

  test("open file via picker accepts JSON", async ({ page }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.showOpenFilePicker = async () => {
        const handle = {
          kind: "file",
          name: "data.json",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            const blob = new Blob(['{\n  "ok": true\n}\n'], {
              type: "application/json",
            });
            return new File([blob], "data.json", {
              type: "application/json",
              lastModified: 1_700_000_000_000,
            });
          },
        };
        return [handle];
      };
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await expect(page.locator("#editor")).toHaveValue(/"ok": true/);
    await expect(page.locator("#toast")).not.toHaveText(/supported/);
  });

  test("file input accepts JSON", async ({ page }) => {
    page.on("dialog", (dialog) => dialog.accept());
    await openFreshApp(page);
    await page.locator("#file-input").setInputFiles({
      name: "data.json",
      mimeType: "application/json",
      buffer: Buffer.from('{\n  "from": "input"\n}\n'),
    });
    await expect(page.locator("#external-modal")).toBeVisible();
    await expect(page.locator("#editor")).toHaveValue(/"from": "input"/);
    await expect(page.locator("#toast")).not.toHaveText(/supported/);
  });

  test("Cmd/Ctrl+O opens a file even when the preview iframe is focused", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.__mdShortcutOpens = 0;
      window.showOpenFilePicker = async () => {
        window.__mdShortcutOpens += 1;
        const handle = {
          kind: "file",
          name: "shortcut.md",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            const blob = new Blob(["# Shortcut open\n"], {
              type: "text/markdown",
            });
            return new File([blob], "shortcut.md", {
              type: "text/markdown",
              lastModified: 1_700_000_000_000,
            });
          },
        };
        return [handle];
      };
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#editor").fill("# Preview focus\n\nClick me.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Preview focus");

    // Gesture window is the iframe; mirror the mock so we do not hit the native
    // headless picker (which aborts and looks like a no-op).
    await page.evaluate(() => {
      const frame = document.getElementById("preview-frame");
      if (frame?.contentWindow) {
        frame.contentWindow.showOpenFilePicker = window.showOpenFilePicker;
      }
    });

    // Clicking rendered preview focuses the sandboxed iframe; parent keydown
    // alone would miss the shortcut without the input bridge.
    await previewLocator(page, "h1").click();
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+o" : "Control+o",
    );

    // Unified Open dialog (file or URL); Choose file uses showOpenFilePicker.
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect
      .poll(async () => page.evaluate(() => window.__mdShortcutOpens))
      .toBeGreaterThan(0);
    await expect(page.locator("#editor")).toHaveValue(/# Shortcut open/);
  });

  test("Reload from file re-reads disk content after an external edit", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      let diskText = "# Opened\n\nFrom disk.";
      let lastModified = 1_700_000_000_000;
      window.__mdSetDiskText = (text) => {
        diskText = String(text);
        lastModified += 1;
      };
      window.showOpenFilePicker = async () => {
        const handle = {
          kind: "file",
          name: "reload.md",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            const blob = new Blob([diskText], { type: "text/markdown" });
            return new File([blob], "reload.md", {
              type: "text/markdown",
              lastModified,
            });
          },
        };
        return [handle];
      };
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await page.locator("#external-modal .external-modal-accept").click();
    await expect(page.locator("#external-modal")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/From disk/);
    await expect(page.locator("#reload-file-btn")).toBeVisible();

    await page.evaluate(() => {
      window.__mdSetDiskText("# Opened\n\nUpdated by AI.");
    });
    await page.locator("#reload-file-btn").click();
    await expect(page.locator("#editor")).toHaveValue(/Updated by AI/);
    await expect(page.locator("#save-btn")).not.toHaveClass(/is-dirty/);
  });

  test("external disk change offers a Reload toast like app update", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      let diskText = "# Watched\n\nBase.";
      let lastModified = 1_700_000_000_000;
      window.__mdSetDiskText = (text) => {
        diskText = String(text);
        lastModified += 1;
      };
      window.showOpenFilePicker = async () => {
        const handle = {
          kind: "file",
          name: "watched.md",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            const blob = new Blob([diskText], { type: "text/markdown" });
            return new File([blob], "watched.md", {
              type: "text/markdown",
              lastModified,
            });
          },
        };
        return [handle];
      };
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await page.locator("#external-modal .external-modal-accept").click();
    await expect(page.locator("#external-modal")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/Base/);
    await expect(page.locator("#file-changed-toast")).toBeHidden();

    await page.evaluate(() => {
      window.__mdSetDiskText("# Watched\n\nChanged outside.");
    });
    // Poll / focus check (FileSystemObserver is unavailable for mock handles).
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return page.locator("#file-changed-toast").isVisible();
        },
        { timeout: 8_000 },
      )
      .toBe(true);
    await expect(page.locator("#file-changed-toast-copy")).toContainText(
      /changed on disk/i,
    );
    await expect(page.locator("#file-changed-reload-diff-btn")).toBeVisible();
    await page.locator("#file-changed-reload-btn").click();
    await expect(page.locator("#file-changed-toast")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/Changed outside/);
  });

  test("external disk change shows one OS notification until the document is refreshed", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      let diskText = "# Watched\n\nBase.";
      let lastModified = 1_700_000_000_000;
      window.__mdSetDiskText = (text) => {
        diskText = String(text);
        lastModified += 1;
      };
      window.__mdNotifications = [];
      function FakeNotification(title, options) {
        this.title = title;
        this.options = options || {};
        this.close = () => {
          this.closed = true;
        };
        window.__mdNotifications.push({
          title,
          body: this.options.body || "",
          tag: this.options.tag || "",
        });
      }
      FakeNotification.permission = "granted";
      FakeNotification.requestPermission = async () => "granted";
      Object.defineProperty(window, "Notification", {
        configurable: true,
        writable: true,
        value: FakeNotification,
      });
      window.__mdAppFocused = true;
      document.hasFocus = () => window.__mdAppFocused;
      window.showOpenFilePicker = async () => {
        const handle = {
          kind: "file",
          name: "notify-watch.md",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            const blob = new Blob([diskText], { type: "text/markdown" });
            return new File([blob], "notify-watch.md", {
              type: "text/markdown",
              lastModified,
            });
          },
        };
        return [handle];
      };
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await page.locator("#external-modal .external-modal-accept").click();
    await expect(page.locator("#external-modal")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/Base/);

    await page.evaluate(() => {
      window.__mdSetDiskText("# Watched\n\nChanged outside.");
    });
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return page.locator("#file-changed-toast").isVisible();
        },
        { timeout: 8_000 },
      )
      .toBe(true);
    await expect
      .poll(async () => page.evaluate(() => window.__mdNotifications.length))
      .toBe(0);

    await page.evaluate(() => {
      window.__mdAppFocused = false;
      window.dispatchEvent(new Event("blur"));
    });
    await expect
      .poll(async () => page.evaluate(() => window.__mdNotifications.length), {
        timeout: 8_000,
      })
      .toBe(1);
    const first = await page.evaluate(() => window.__mdNotifications[0]);
    expect(first.title).toMatch(/changed on disk/i);
    expect(first.body).toMatch(/notify-watch\.md/);
    expect(first.tag).toBe("md-open-file-changed");

    await page.evaluate(() => {
      window.__mdSetDiskText("# Watched\n\nChanged again.");
    });
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await page.waitForTimeout(2500);
    await expect
      .poll(async () => page.evaluate(() => window.__mdNotifications.length))
      .toBe(1);

    await page.evaluate(() => {
      window.__mdAppFocused = true;
    });
    await page.locator("#file-changed-reload-btn").click();
    await expect(page.locator("#editor")).toHaveValue(/Changed again/);

    await page.evaluate(() => {
      window.__mdSetDiskText("# Watched\n\nChanged after refresh.");
    });
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return page.locator("#file-changed-toast").isVisible();
        },
        { timeout: 8_000 },
      )
      .toBe(true);
    await expect
      .poll(async () => page.evaluate(() => window.__mdNotifications.length))
      .toBe(1);

    await page.evaluate(() => {
      window.__mdAppFocused = false;
      window.dispatchEvent(new Event("blur"));
    });
    await expect
      .poll(async () => page.evaluate(() => window.__mdNotifications.length), {
        timeout: 8_000,
      })
      .toBe(2);
  });

  test("external disk change Reload and Diff reloads then compares previous content", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      let diskText = "# Watched\n\nBase.";
      let lastModified = 1_700_000_000_000;
      window.__mdSetDiskText = (text) => {
        diskText = String(text);
        lastModified += 1;
      };
      window.showOpenFilePicker = async () => {
        const handle = {
          kind: "file",
          name: "watched-diff.md",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            const blob = new Blob([diskText], { type: "text/markdown" });
            return new File([blob], "watched-diff.md", {
              type: "text/markdown",
              lastModified,
            });
          },
        };
        return [handle];
      };
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await page.locator("#external-modal .external-modal-accept").click();
    await expect(page.locator("#external-modal")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/Base/);
    await expect(page.locator("#file-changed-toast")).toBeHidden();

    await page.evaluate(() => {
      window.__mdSetDiskText("# Watched\n\nChanged outside.");
    });
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return page.locator("#file-changed-toast").isVisible();
        },
        { timeout: 8_000 },
      )
      .toBe(true);

    await page.locator("#file-changed-reload-diff-btn").click();
    await expect(page.locator("#file-changed-toast")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/Changed outside/);
    await expect(page.locator("#ai-proof-editor-wrap")).toBeVisible();
    await expect(page.locator("#ai-diff-preview-titlebar")).toBeVisible();
    await expect(page.locator("#ai-diff-preview-title")).toHaveText(
      "watched-diff.md",
    );
    await expect(page.locator("#ai-diff-preview-subtitle")).toHaveText(
      "Previous content",
    );
    await expect(page.locator("#ai-proof-editor")).toHaveValue(/Base/);
    await expect(
      page.locator("#editor-highlight .ai-diff").first(),
    ).toBeVisible();
    await expect(
      page.locator("#editor-highlight .ai-diff").first(),
    ).toContainText(/Changed outside/);
    await expect(
      page.locator("#ai-proof-highlight .ai-diff-del").first(),
    ).toBeVisible();
    await expect(
      page.locator("#ai-proof-highlight .ai-diff-del").first(),
    ).toContainText(/Base/);

    await page.locator("#ai-diff-preview-close").click();
    await expect(page.locator("#ai-proof-editor-wrap")).toBeHidden();
  });

  test("restored last file still offers Reload after an external disk change", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const DISK_KEY = "__mdRestoreWatchDisk";
      const readDisk = () => {
        try {
          const parsed = JSON.parse(sessionStorage.getItem(DISK_KEY) || "null");
          if (parsed && typeof parsed.text === "string") return parsed;
        } catch {
          /* ignore */
        }
        return { text: "# Watched\n\nBase.", lastModified: 1_700_000_000_000 };
      };
      const writeDisk = (disk) => {
        sessionStorage.setItem(DISK_KEY, JSON.stringify(disk));
      };
      if (!sessionStorage.getItem(DISK_KEY)) writeDisk(readDisk());

      const attachFileMethods = (handle) => {
        if (handle?.kind !== "file") return handle;
        handle.queryPermission = async () => "granted";
        handle.requestPermission = async () => "granted";
        handle.getFile = async () => {
          const disk = readDisk();
          return new File([disk.text], handle.name || "restore-watch.md", {
            type: "text/markdown",
            lastModified: disk.lastModified,
          });
        };
        return handle;
      };

      window.__mdSetDiskText = (text) => {
        const disk = readDisk();
        disk.text = String(text);
        disk.lastModified += 1;
        writeDisk(disk);
      };

      window.showOpenFilePicker = async () => [
        attachFileMethods({
          kind: "file",
          name: "restore-watch.md",
        }),
      ];

      // Mock handles carry methods, which IndexedDB cannot clone. Store a
      // serializable stub and put getFile back when the app restores it.
      const origPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function put(value, key) {
        if (
          this.name === "handles" &&
          value &&
          typeof value === "object" &&
          value.kind === "file"
        ) {
          value = { kind: "file", name: value.name };
        }
        return origPut.call(this, value, key);
      };

      const resultDesc = Object.getOwnPropertyDescriptor(
        IDBRequest.prototype,
        "result",
      );
      if (resultDesc?.get) {
        Object.defineProperty(IDBRequest.prototype, "result", {
          configurable: true,
          enumerable: resultDesc.enumerable,
          get() {
            const value = resultDesc.get.call(this);
            if (
              value &&
              typeof value === "object" &&
              value.kind === "file" &&
              typeof value.getFile !== "function"
            ) {
              return attachFileMethods(value);
            }
            return value;
          },
        });
      }
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.evaluate(() => {
      sessionStorage.setItem(
        "__mdRestoreWatchDisk",
        JSON.stringify({
          text: "# Watched\n\nBase.",
          lastModified: 1_700_000_000_000,
        }),
      );
    });
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await page.locator("#external-modal .external-modal-accept").click();
    await expect(page.locator("#external-modal")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/Base/);
    await expect
      .poll(() =>
        page.evaluate(() =>
          localStorage.getItem("md-editor:currentFileRevision"),
        ),
      )
      .toBeTruthy();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const db = await new Promise((resolve, reject) => {
            const req = indexedDB.open("md-editor-fs");
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          try {
            return await new Promise((resolve, reject) => {
              const tx = db.transaction("handles", "readonly");
              const req = tx.objectStore("handles").get("currentFile");
              req.onsuccess = () => resolve(Boolean(req.result));
              req.onerror = () => reject(req.error);
            });
          } finally {
            db.close();
          }
        }),
      )
      .toBe(true);

    await page.reload();
    await waitForAppReady(page);
    await expect(page.locator("#current-file-name")).toHaveText(
      "restore-watch.md",
    );
    await expect(page.locator("#reload-file-btn")).toBeVisible();
    await expect(page.locator("#file-changed-toast")).toBeHidden();

    await page.evaluate(() => {
      window.__mdSetDiskText("# Watched\n\nChanged after reload.");
    });
    await expect
      .poll(
        async () => {
          await page.evaluate(() => window.dispatchEvent(new Event("focus")));
          return page.locator("#file-changed-toast").isVisible();
        },
        { timeout: 8_000 },
      )
      .toBe(true);
    await expect(page.locator("#file-changed-toast-copy")).toContainText(
      /changed on disk/i,
    );

    await page.locator("#file-changed-reload-btn").click();
    await expect(page.locator("#file-changed-toast")).toBeHidden();
    await expect(page.locator("#editor")).toHaveValue(/Changed after reload/);

    await page.evaluate(() => {
      window.__mdSetDiskText("# Watched\n\nChanged while closed.");
    });
    await page.reload();
    await waitForAppReady(page);
    await expect(page.locator("#file-changed-toast")).toBeVisible();
    await expect(page.locator("#file-changed-toast-copy")).toContainText(
      /changed on disk/i,
    );
  });

  test("Save prompts when the on-disk file changed and cancel skips write", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      window.__mdConflictWrites = 0;
      window.__mdBumpDiskMtime = false;
      window.__mdConflictPrompt = "";
      let lastModified = 1_700_000_000_000;
      window.showOpenFilePicker = async () => {
        const handle = {
          kind: "file",
          name: "conflict.md",
          queryPermission: async () => "granted",
          requestPermission: async () => "granted",
          getFile: async () => {
            if (window.__mdBumpDiskMtime) lastModified = 1_700_000_000_999;
            const blob = new Blob(["# Conflict\n\nBase."], {
              type: "text/markdown",
            });
            return new File([blob], "conflict.md", {
              type: "text/markdown",
              lastModified,
            });
          },
          createWritable: async () => ({
            write: async () => {
              window.__mdConflictWrites += 1;
            },
            close: async () => {},
          }),
        };
        return [handle];
      };
    });

    page.on("dialog", (dialog) => dialog.accept());

    await openFreshApp(page);
    await page.locator("#files-toggle-btn").click();
    await page.locator("#files-open-file-btn").click();
    await expect(page.locator("#open-url-dialog")).toBeVisible();
    await page.locator("#open-url-pick-file-btn").click();
    await expect(page.locator("#external-modal")).toBeVisible();
    await page.locator("#external-modal .external-modal-accept").click();
    // Wait for dialog `close` → acceptExternalContent before editing; otherwise
    // a late mark-clean can clear is-dirty after fillEditor.
    await expect(page.locator("#external-modal")).toBeHidden();
    await expect(page.locator("#save-btn")).not.toHaveClass(/is-dirty/);

    await fillEditor(page, "# Conflict\n\nMine.");
    await expect(page.locator("#save-btn")).toHaveClass(/is-dirty/);
    await page.evaluate(() => {
      window.__mdBumpDiskMtime = true;
      window.confirm = (msg) => {
        window.__mdConflictPrompt = String(msg);
        return false;
      };
    });
    await page.locator("#save-btn").click();
    await expect
      .poll(async () => page.evaluate(() => window.__mdConflictPrompt))
      .toMatch(/changed since it was opened/i);
    await expect
      .poll(async () => page.evaluate(() => window.__mdConflictWrites))
      .toBe(0);
    await expect(page.locator("#save-btn")).toHaveClass(/is-dirty/);
  });

  test("first visit loads the GUIDE into the editor", async ({ page }) => {
    await preparePage(page);
    await page.addInitScript(() => {
      if (window !== window.top) return;
      try {
        localStorage.clear();
      } catch {
        /* ignore */
      }
    });
    await page.goto("/");
    await page.waitForFunction(
      () => !document.documentElement.classList.contains("is-booting"),
    );
    await expect
      .poll(async () => page.locator("#editor").inputValue(), {
        timeout: 10_000,
      })
      .toMatch(/Markdown|# /);
    // GUIDE is starter content — not an unsaved user document.
    await expect(page.locator("#save-btn")).not.toHaveClass(/is-dirty/);
  });

  test("help button reloads the GUIDE", async ({ page }) => {
    page.on("dialog", (dialog) => dialog.accept());
    await openFreshApp(page);

    await page.locator("#editor").fill("# Draft\n\nNot the guide.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Draft");

    await clickHelp(page);
    await expect
      .poll(async () => page.locator("#editor").inputValue(), {
        timeout: 10_000,
      })
      .toMatch(/How to use Markdown Editor/);
    await expect(page.locator("#save-btn")).not.toHaveClass(/is-dirty/);
  });

  test("help link opens a reader preview of the GUIDE", async ({
    page,
    context,
  }) => {
    await openFreshApp(page);

    await fillEditor(page, "# Keep working\n\nDo not clobber me.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("Keep working");

    const href = await page.locator("#help-btn").getAttribute("href");
    expect(href).toMatch(/guide=1/);
    expect(href).toMatch(/view=reader/);

    const helpPage = await context.newPage();
    await helpPage.goto(new URL(href, page.url()).toString());
    await helpPage.waitForFunction(
      () => !document.documentElement.classList.contains("is-booting"),
    );
    await expect(helpPage.locator("html")).toHaveAttribute(
      "data-view",
      "reader",
    );
    await expect
      .poll(async () => headingText(previewLocator(helpPage, "h1")), {
        timeout: 10_000,
      })
      .toMatch(/How to use Markdown Editor/);

    // Original tab draft is unchanged.
    await expect(page.locator("#editor")).toHaveValue(/Keep working/);
  });

  test("unsaved edits swap the favicon to a badged data URL", async ({
    page,
  }) => {
    await openFreshApp(page);
    page.on("dialog", (dialog) => dialog.accept());

    // Establish a clean baseline (empty untitled can be dirty vs a prior GUIDE snapshot).
    await clickHelp(page);
    await expect
      .poll(async () => page.locator("#editor").inputValue(), {
        timeout: 10_000,
      })
      .toMatch(/How to use Markdown Editor/);
    await expect
      .poll(async () =>
        page.locator('link[rel="icon"]').first().getAttribute("href"),
      )
      .not.toMatch(/^data:/);

    await page.locator("#editor").fill("# Draft\n\nUnsaved.");
    await expect
      .poll(
        async () =>
          page.locator('link[rel="icon"]').first().getAttribute("href"),
        {
          timeout: 5_000,
        },
      )
      .toMatch(/^data:image\/png/);

    await clickHelp(page);
    await expect
      .poll(async () => page.locator("#editor").inputValue(), {
        timeout: 10_000,
      })
      .toMatch(/How to use Markdown Editor/);
    await expect
      .poll(async () =>
        page.locator('link[rel="icon"]').first().getAttribute("href"),
      )
      .not.toMatch(/^data:/);
  });

  test("unsaved edits set the PWA app badge and request notification permission on macOS", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      Object.defineProperty(navigator, "userAgent", {
        configurable: true,
        get: () =>
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      });
      const realMatchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        if (query === "(display-mode: standalone)") {
          return {
            matches: true,
            media: query,
            onchange: null,
            addListener() {},
            removeListener() {},
            addEventListener() {},
            removeEventListener() {},
            dispatchEvent() {
              return false;
            },
          };
        }
        return realMatchMedia(query);
      };
      window.__badgeCalls = [];
      window.__permissionRequests = 0;
      navigator.setAppBadge = async (n) => {
        window.__badgeCalls.push(n ?? "flag");
      };
      navigator.clearAppBadge = async () => {
        window.__badgeCalls.push("clear");
      };
      Object.defineProperty(window, "Notification", {
        configurable: true,
        value: {
          permission: "default",
          async requestPermission() {
            window.__permissionRequests += 1;
            this.permission = "granted";
            return "granted";
          },
        },
      });
    });

    await openFreshApp(page);
    page.on("dialog", (dialog) => dialog.accept());

    await clickHelp(page);
    await expect
      .poll(async () => page.locator("#editor").inputValue(), {
        timeout: 10_000,
      })
      .toMatch(/How to use Markdown Editor/);

    await page.locator("#editor").fill("# Draft\n\nUnsaved.");
    await expect
      .poll(async () =>
        page.evaluate(() => window.__badgeCalls.includes("flag")),
      )
      .toBe(true);
    await expect
      .poll(async () => page.evaluate(() => window.__permissionRequests))
      .toBeGreaterThan(0);

    await clickHelp(page);
    await expect
      .poll(async () => page.locator("#editor").inputValue(), {
        timeout: 10_000,
      })
      .toMatch(/How to use Markdown Editor/);
    await expect
      .poll(async () =>
        page.evaluate(() => window.__badgeCalls.at(-1) === "clear"),
      )
      .toBe(true);
  });

  test("document without diagrams does not request Mermaid after load", async ({
    page,
  }) => {
    // Run before Mermaid-loading tests. Settle on a no-diagram doc first so a
    // GUIDE seed / idle sandbox prewarm cannot leave an in-flight boot, then
    // measure that plain-text edits do not recreate the frame.
    await openFreshApp(page);
    await page.locator("#editor").fill("# No diagrams\n\nJust text.");
    await expect
      .poll(async () => headingText(previewLocator(page, "h1")))
      .toBe("No diagrams");
    await expect(previewLocator(page, ".mermaid")).toHaveCount(0);
    // Idle prewarm (requestIdleCallback timeout 5s) may still be pending after
    // boot — wait for it to settle, then drop the frame before measuring.
    await page.waitForTimeout(5500);
    await page.evaluate(() => {
      document.getElementById("mermaid-sandbox-frame")?.remove();
    });

    await page.evaluate(async () => {
      const regs = await navigator.serviceWorker?.getRegistrations?.();
      if (regs?.length) await Promise.all(regs.map((r) => r.unregister()));
    });

    const mermaidRequests = [];
    const onReq = (req) => {
      if (req.serviceWorker()) return;
      if (req.url().includes("/mermaid-sandbox/")) {
        mermaidRequests.push(req.url());
      }
    };
    page.on("request", onReq);
    try {
      await page.locator("#editor").fill("# Still no diagrams\n\nJust text.");
      await expect
        .poll(async () => headingText(previewLocator(page, "h1")))
        .toBe("Still no diagrams");
      await expect(previewLocator(page, ".mermaid")).toHaveCount(0);
      await page.waitForTimeout(400);

      expect(mermaidRequests, mermaidRequests.join("\n")).toEqual([]);
      await expect(page.locator("#mermaid-sandbox-frame")).toHaveCount(0);
    } finally {
      page.off("request", onReq);
    }
  });

  test("mermaid fence renders an SVG", async ({ page }) => {
    await openFreshApp(page);

    await page
      .locator("#editor")
      .fill("```mermaid\nflowchart LR\n  A-->B\n```");
    // Direct child only — zoom-button icons are nested SVGs inside .mermaid.
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible({
      timeout: 20_000,
    });
  });

  test("mermaid runs only in the opaque-origin sandbox frame", async ({
    page,
  }) => {
    await openFreshApp(page);
    await page
      .locator("#editor")
      .fill("```mermaid\nflowchart LR\n  A[Start]-->B{Ok?}\n```");
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible({
      timeout: 20_000,
    });
    await expect(previewLocator(page, ".mermaid > svg")).toContainText("Start");

    const info = await page.evaluate(() => {
      const frame = document.getElementById("mermaid-sandbox-frame");
      let contentDocument = "blocked";
      try {
        contentDocument = frame?.contentDocument ? "readable" : "null";
      } catch {
        contentDocument = "blocked";
      }
      const preview = document.getElementById("preview-frame")?.contentDocument;
      const svg = preview?.querySelector(".mermaid > svg");
      const styleText = [...(svg?.querySelectorAll("style") ?? [])]
        .map((s) => s.textContent || "")
        .join("\n");
      return {
        sandbox: frame?.getAttribute("sandbox") || "",
        contentDocument,
        // Parent may fetch Mermaid (SRI → postMessage feed) but must not run it.
        parentImportedMermaid: performance
          .getEntriesByType("resource")
          .some(
            (e) =>
              /npm\/(?:mermaid|svg2roughjs)@/.test(e.name) &&
              String(e.initiatorType || "") === "script",
          ),
        hasScript: !!svg?.querySelector("script"),
        styleMentionsScope: !styleText || styleText.includes(`#${svg?.id}`),
        styleLeaksBody: /(?:^|})\s*body\s*\{/m.test(styleText),
      };
    });
    // No iframe sandbox attribute: that makes the navigation a unique origin
    // and Chromium fails it while offline before the service worker can answer.
    // The response CSP `sandbox allow-scripts` is what makes this frame opaque.
    expect(info.sandbox).toBe("");
    expect(info.contentDocument).not.toBe("readable");
    expect(info.parentImportedMermaid).toBe(false);
    expect(info.hasScript).toBe(false);
    expect(info.styleMentionsScope).toBe(true);
    expect(info.styleLeaksBody).toBe(false);
  });

  test("mermaid still renders after going offline", async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    // Playwright's setOffline does not offline service-worker fetches
    // (https://github.com/microsoft/playwright/issues/2311). Keep the renderer
    // document from the online load and fulfill the offline iframe navigation
    // with it, including the sandbox CSP.
    /** @type {string} */
    let sandboxBody = "";
    /** @type {Record<string, string>} */
    let sandboxHeaders = {};
    page.on("response", async (response) => {
      if (
        !/\/mermaid-sandbox\/index\.[a-f0-9]{8}\.html(?:$|\?)/.test(
          response.url(),
        )
      ) {
        return;
      }
      if (!response.ok()) return;
      try {
        sandboxBody = await response.text();
        sandboxHeaders = response.headers();
      } catch {
        /* the body can already have been read */
      }
    });
    await openFreshApp(page);
    // Warm the parent-fed Mermaid graph (SW cache) while online.
    await page
      .locator("#editor")
      .fill("```mermaid\nflowchart LR\n  Warm-->Cache\n```");
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible({
      timeout: 60_000,
    });

    await context.setOffline(true);
    const serveCachedSandbox = (route) => {
      const request = route.request();
      if (request.serviceWorker()) {
        return route.abort("internetdisconnected");
      }
      if (
        sandboxBody &&
        request.resourceType() === "document" &&
        /\/mermaid-sandbox\/(?:$|index(?:\.[a-f0-9]{8})?\.html(?:$|\?))/.test(
          request.url(),
        )
      ) {
        return route.fulfill({
          status: 200,
          contentType:
            sandboxHeaders["content-type"] || "text/html; charset=utf-8",
          headers: {
            "content-security-policy":
              sandboxHeaders["content-security-policy"] || "",
            "cross-origin-embedder-policy":
              sandboxHeaders["cross-origin-embedder-policy"] || "require-corp",
            "cross-origin-resource-policy":
              sandboxHeaders["cross-origin-resource-policy"] || "same-origin",
            "x-frame-options":
              sandboxHeaders["x-frame-options"] || "SAMEORIGIN",
          },
          body: sandboxBody,
        });
      }
      return route.fallback();
    };
    await context.route("**/*", serveCachedSandbox);
    try {
      // Tear down the opaque frame so the next render must re-boot it and
      // re-fetch the graph from the SW cache (not the live network).
      await page.evaluate(() => {
        document.getElementById("mermaid-sandbox-frame")?.remove();
      });
      await fillEditor(page, "```mermaid\nflowchart LR\n  Offline-->Ok\n```");
      // The previous diagram's SVG is still visible until this paint finishes.
      // Re-booting the sandbox frame is offline-cache-only, so wait on the
      // new label rather than the stale SVG.
      await expect(previewLocator(page, ".mermaid > svg")).toContainText(
        "Offline",
        { timeout: 60_000 },
      );
    } finally {
      await context.unroute("**/*", serveCachedSandbox);
      await context.setOffline(false);
    }
  });

  test("mermaid gantt click href becomes a real SVG link", async ({ page }) => {
    await openFreshApp(page);

    const gantt = [
      "```mermaid",
      "gantt",
      "  dateFormat YYYY-MM-DD",
      "  title Clickable tasks",
      "  section A",
      "  Visit docs :a1, 2026-01-01, 3d",
      '  click a1 href "https://example.com/gantt-task"',
      "```",
    ].join("\n");
    await page.locator("#editor").fill(gantt);

    const diagram = previewLocator(page, ".mermaid").first();
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });
    const link = diagram.locator(
      'svg a[href="https://example.com/gantt-task"]',
    );
    await expect(link).toHaveCount(2, { timeout: 10_000 }); // bar + label
    await expect(link.first()).toHaveAttribute("target", "_blank");
    await expect(link.first()).toHaveAttribute("rel", "noopener noreferrer");
    await expect(
      diagram.locator("svg a rect.task, svg a .task").first(),
    ).toBeVisible();
  });

  test("mermaid gantt defers render when the preview host is too narrow", async ({
    page,
  }) => {
    await openFreshApp(page);

    const rectErrors = [];
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text();
      if (/<rect> attribute width: A negative value is not valid/i.test(text)) {
        rectErrors.push(text);
      }
    });

    // Collapse the preview so gantt's hostWidth − labelMargin would go negative.
    // Use constructable sheets — parent CSP is style-src 'self' (no unsafe-inline).
    await page.evaluate(() => {
      const parentSheet = new CSSStyleSheet();
      parentSheet.replaceSync(
        ".preview-pane, #preview-frame { width: 40px !important; max-width: 40px !important; min-width: 40px !important; }",
      );
      document.adoptedStyleSheets = [
        ...document.adoptedStyleSheets,
        parentSheet,
      ];
      /** @type {CSSStyleSheet[]} */
      const sheets = [parentSheet];
      const doc = document.getElementById("preview-frame")?.contentDocument;
      const view = doc?.defaultView;
      if (doc && view && typeof view.CSSStyleSheet === "function") {
        const frameSheet = new view.CSSStyleSheet();
        frameSheet.replaceSync(
          "#preview, #preview .mermaid { width: 40px !important; max-width: 40px !important; min-width: 40px !important; }",
        );
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, frameSheet];
        sheets.push(frameSheet);
      }
      window.__mdNarrowTestSheets = sheets;
    });

    const gantt = [
      "```mermaid",
      "gantt",
      "    dateFormat  YYYY-MM-DD",
      "    title Narrow gantt",
      "    section A section",
      "    Completed task            :done,    des1, 2014-01-06,2014-01-08",
      "    Active task               :active,  des2, 2014-01-09, 3d",
      "```",
    ].join("\n");
    await page.locator("#editor").fill(gantt);

    await expect(previewLocator(page, ".mermaid")).toHaveCount(1, {
      timeout: 10_000,
    });
    // Stay pending — do not call Mermaid.run into a tiny host.
    await expect(previewLocator(page, ".mermaid[data-pending]")).toHaveCount(1);
    await expect(previewLocator(page, ".mermaid > svg")).toHaveCount(0);
    await page.waitForTimeout(600);
    expect(rectErrors, rectErrors.join("\n")).toEqual([]);

    // Drop the narrow override so layout observers retry Mermaid at a safe width.
    await page.evaluate(() => {
      /** @type {CSSStyleSheet[] | undefined} */
      const sheets = window.__mdNarrowTestSheets;
      if (sheets?.length) {
        const drop = new Set(sheets);
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
          (s) => !drop.has(s),
        );
        const doc = document.getElementById("preview-frame")?.contentDocument;
        if (doc) {
          doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(
            (s) => !drop.has(s),
          );
        }
        delete window.__mdNarrowTestSheets;
      }
      document
        .getElementById("panes")
        ?.classList.remove("preview-collapsed", "editor-collapsed");
    });
    // Re-paint at the recovered width (headless layout observers are not always
    // delivered after removing injected width constraints on the iframe).
    const source = await page.locator("#editor").inputValue();
    await page.locator("#editor").fill(source);
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible({
      timeout: 20_000,
    });
    await expect(previewLocator(page, ".mermaid[data-pending]")).toHaveCount(0);
    expect(rectErrors, rectErrors.join("\n")).toEqual([]);
  });

  test("mermaid diagram style switches between classic and Excalidraw", async ({
    page,
  }) => {
    await openFreshApp(page);

    await page
      .locator("#editor")
      .fill("```mermaid\nflowchart LR\n  A-->B\n```");
    const svg = previewLocator(page, ".mermaid > svg");
    await expect(svg).toBeVisible({ timeout: 20_000 });
    const _classicPathCount = await svg.locator("path").count();

    await openSettings(page);
    await page.locator("#mermaid-look-select").selectOption("handDrawn");
    // Excalidraw look always goes through svg2roughjs (solid fills) for WCAG.
    await expect(svg).toHaveAttribute("data-mermaid-sketched", "1", {
      timeout: 20_000,
    });
    await expect(page.locator("#mermaid-look-select")).toHaveValue("handDrawn");
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem("md-editor:mermaidLook")),
      )
      .toBe("handDrawn");

    await page.locator("#mermaid-look-select").selectOption("classic");
    await expect(page.locator("#mermaid-look-select")).toHaveValue("classic");
    await expect(svg).not.toHaveAttribute("data-mermaid-sketched", "1", {
      timeout: 20_000,
    });
  });

  test("mermaid Excalidraw look sketches sequence diagrams via svg2roughjs", async ({
    page,
  }) => {
    await openFreshApp(page);

    const sequence = [
      "```mermaid",
      "sequenceDiagram",
      "    Alice->>Bob: Hello",
      "    Bob-->>Alice: Hi",
      "```",
    ].join("\n");
    await page.locator("#editor").fill(sequence);
    const svg = previewLocator(page, ".mermaid > svg");
    await expect(svg).toBeVisible({ timeout: 20_000 });
    const classicPathCount = await svg.locator("path").count();

    await openSettings(page);
    await page.locator("#mermaid-look-select").selectOption("handDrawn");
    await expect
      .poll(async () => svg.locator("path").count(), { timeout: 20_000 })
      .toBeGreaterThan(classicPathCount);
    await expect(svg).toHaveAttribute("data-mermaid-sketched", "1");
  });

  test("mermaid Excalidraw preserves classDef fills with readable label contrast", async ({
    page,
  }) => {
    await openFreshApp(page);
    await openSettings(page);
    await page.locator("#theme-select").selectOption("github-light");
    await page
      .locator("#editor")
      .fill(
        [
          "```mermaid",
          "graph TB",
          "    sq[Square shape] --> ci((Circle shape))",
          "    subgraph A",
          "        od>Odd shape] --> ro(Rounded square shape)",
          "        di{Diamond} ==> ro2(Rounded square shape)",
          "    end",
          "    e((Inner circle)) --> f(ok)",
          "    classDef green fill:#9f6,stroke:#333,stroke-width:2px;",
          "    classDef orange fill:#f96,stroke:#333,stroke-width:4px;",
          "    class sq,e green",
          "    class di orange",
          "```",
        ].join("\n"),
      );
    const svg = previewLocator(page, ".mermaid > svg");
    await expect(svg).toBeVisible({ timeout: 20_000 });
    await openSettings(page);
    await page.locator("#mermaid-look-select").selectOption("handDrawn");
    await expect(svg).toHaveAttribute("data-mermaid-sketched", "1", {
      timeout: 20_000,
    });

    const report = await page.evaluate(() => {
      const parse = (s) => {
        const m = String(s)
          .trim()
          .match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/);
        if (m) return { r: +m[1], g: +m[2], b: +m[3] };
        if (String(s).startsWith("#")) {
          let h = String(s).slice(1);
          if (h.length === 3) h = [...h].map((c) => c + c).join("");
          if (h.length !== 6) return null;
          return {
            r: parseInt(h.slice(0, 2), 16),
            g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16),
          };
        }
        return null;
      };
      const lum = (c) => {
        const f = (v) => {
          v /= 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
      };
      const contrast = (a, b) => {
        if (!a || !b) return 0;
        const x = lum(a);
        const y = lum(b);
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      };
      const near = (a, b, tol = 45) =>
        a &&
        b &&
        Math.abs(a.r - b.r) < tol &&
        Math.abs(a.g - b.g) < tol &&
        Math.abs(a.b - b.b) < tol;

      const green = { r: 153, g: 255, b: 102 }; // #9f6
      const orange = { r: 255, g: 153, b: 102 }; // #f96
      let sawGreen = false;
      let sawOrange = false;
      let textFails = 0;
      const svgEl = document
        .getElementById("preview-frame")
        ?.contentDocument?.querySelector("#preview .mermaid svg");
      for (const el of svgEl.querySelectorAll(
        "path, rect, polygon, circle, ellipse",
      )) {
        const fill = parse(getComputedStyle(el).fill);
        if (near(fill, green)) sawGreen = true;
        if (near(fill, orange)) sawOrange = true;
      }
      for (const g of svgEl.querySelectorAll("g.node")) {
        let fillRgb = null;
        for (const shape of g.querySelectorAll(
          "path, rect, polygon, circle, ellipse",
        )) {
          const f = parse(getComputedStyle(shape).fill);
          if (f && getComputedStyle(shape).fill !== "none") {
            fillRgb = f;
            break;
          }
        }
        if (!fillRgb) continue;
        for (const t of g.querySelectorAll("text, tspan")) {
          const ink = parse(getComputedStyle(t).fill);
          if (ink && contrast(ink, fillRgb) < 4.5) textFails += 1;
        }
        for (const t of g.querySelectorAll(
          ".nodeLabel, foreignObject div, foreignObject span",
        )) {
          const ink = parse(getComputedStyle(t).color);
          if (ink && contrast(ink, fillRgb) < 4.5) textFails += 1;
        }
      }
      return { sawGreen, sawOrange, textFails };
    });
    expect(report.sawGreen, "classDef green fill should remain").toBe(true);
    expect(report.sawOrange, "classDef orange fill should remain").toBe(true);
    expect(report.textFails, "node labels must meet 4.5:1 vs fill").toBe(0);
  });

  test("mermaid Excalidraw paints use theme CSS variables for WCAG contrast", async ({
    page,
  }) => {
    await openFreshApp(page);

    // One flowchart is enough for stroke remaps; multiple diagrams + an open
    // settings panel resize-thrash mermaidGen and cancel svg2roughjs mid-pass.
    await page
      .locator("#editor")
      .fill("```mermaid\ngraph TD\n    A[Start] --> B{OK?}\n```");
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible({
      timeout: 20_000,
    });
    await openSettings(page);
    await page.locator("#mermaid-look-select").selectOption("handDrawn");
    await closeSettings(page);
    await expect(
      previewLocator(page, '.mermaid > svg[data-mermaid-sketched="1"]'),
    ).toBeVisible({ timeout: 20_000 });
    // Theme-token strokes are set by normalizeMermaidHandDrawnColors after sketch.
    await expect
      .poll(
        async () =>
          previewLocator(
            page,
            '.mermaid svg [stroke^="var(--mermaid-"]',
          ).count(),
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);

    await openSettings(page);
    for (const theme of ["github-light", "github-dark", "sepia", "terminal"]) {
      await page.locator("#theme-select").selectOption(theme);
      const report = await page.evaluate(() => {
        const parse = (s) => {
          const m = String(s).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
          return m ? { r: +m[1], g: +m[2], b: +m[3] } : null;
        };
        const lum = (c) => {
          const f = (v) => {
            v /= 255;
            return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
        };
        const contrast = (a, b) => {
          if (!a || !b) return null;
          const x = lum(a);
          const y = lum(b);
          return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
        };
        const root = getComputedStyle(document.documentElement);
        const bg = parse(root.getPropertyValue("--mermaid-bg"));
        const nodeBg = parse(root.getPropertyValue("--mermaid-node-bg"));
        let bad = 0;
        const previewDoc =
          document.getElementById("preview-frame")?.contentDocument;
        for (const el of previewDoc?.querySelectorAll(
          "#preview .mermaid svg path, #preview .mermaid svg line",
        ) || []) {
          const st = getComputedStyle(el);
          const stroke = parse(st.stroke);
          if (!stroke || st.stroke === "none") continue;
          const vsBg = contrast(stroke, bg);
          const vsNode = contrast(stroke, nodeBg);
          if ((vsBg ?? 99) < 3 && (vsNode ?? 99) < 3) bad += 1;
        }
        return bad;
      });
      expect(report, `low-contrast strokes in ${theme}`).toBe(0);
    }
  });

  test("mermaid zoom enlarges only the diagram", async ({ page }) => {
    await openFreshApp(page);

    await page
      .locator("#editor")
      .fill("# Before\n\n```mermaid\nflowchart LR\n  A-->B\n```\n\n# After");
    const diagram = previewLocator(page, ".mermaid").first();
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });
    await expect(diagram.locator(".mermaid-zoom-btn")).toBeVisible();

    const previewHeading = previewLocator(page, "h1", { hasText: "Before" });
    await expect(previewHeading).toBeVisible();

    await diagram.locator(".mermaid-zoom-btn").click();
    const zoomDialog = page.locator("#mermaid-zoom-dialog");
    await expect(zoomDialog).toBeVisible();
    const zoomFrame = zoomDialog.frameLocator("#mermaid-zoom-stage");
    await expect(zoomFrame.locator(".mermaid-zoom-scaler > svg")).toBeVisible();
    await expect(page.locator("#mermaid-zoom-stage")).toHaveAttribute(
      "sandbox",
      "allow-same-origin",
    );

    // Preview content stays put; only the dialog shows the enlarged diagram.
    await expect(previewHeading).toBeVisible();
    await expect(
      previewLocator(page, "h1", { hasText: "After" }),
    ).toBeVisible();

    const zoomSvg = zoomFrame.locator(".mermaid-zoom-scaler > svg");
    const before = await zoomSvg.evaluate((svg) => ({
      level:
        window.top?.document.querySelector("#mermaid-zoom-level")
          ?.textContent ?? "",
      width: svg.getBoundingClientRect().width,
      transform: getComputedStyle(svg).transform,
      parentTransform: getComputedStyle(svg.parentElement).transform,
    }));

    await zoomDialog.locator("#mermaid-zoom-in").click();
    await expect
      .poll(async () => zoomDialog.locator("#mermaid-zoom-level").textContent())
      .not.toBe(before.level);

    // Viewport resize (not CSS scale) — width grows, no transform blur path.
    const after = await zoomSvg.evaluate((svg) => ({
      width: svg.getBoundingClientRect().width,
      transform: getComputedStyle(svg).transform,
      parentTransform: getComputedStyle(svg.parentElement).transform,
      viewBox: svg.getAttribute("viewBox") || "",
    }));
    expect(after.viewBox.trim().length).toBeGreaterThan(0);
    expect(after.width).toBeGreaterThan(before.width + 1);
    expect(after.transform).toBe("none");
    expect(after.parentTransform).toBe("none");

    // Focus is on the zoom iframe; Escape must still close (native dialog
    // cancel does not see keys typed inside the stage frame).
    await page.locator("#mermaid-zoom-stage").focus();
    await page.keyboard.press("Escape");
    await expect(zoomDialog).toBeHidden();
  });

  test("mermaid zoom 100% fills the window regardless of preview width", async ({
    page,
  }) => {
    await openFreshApp(page);
    await page.setViewportSize({ width: 1400, height: 900 });

    const gantt = [
      "```mermaid",
      "gantt",
      "  dateFormat YYYY-MM-DD",
      "  title Zoom width",
      "  section A",
      "  Task :a1, 2014-01-01, 30d",
      "```",
    ].join("\n");
    await fillEditor(page, gantt);
    const diagram = previewLocator(page, ".mermaid").first();
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });

    const measureZoom = () =>
      page.evaluate(() => {
        const stage = /** @type {HTMLIFrameElement | null} */ (
          document.getElementById("mermaid-zoom-stage")
        );
        const svg = stage?.contentDocument?.querySelector(
          ".mermaid-zoom-scaler > svg",
        );
        const previewSvg = /** @type {HTMLIFrameElement | null} */ (
          document.getElementById("preview-frame")
        )?.contentDocument?.querySelector(".mermaid > svg");
        const viewBoxW = Number(
          (svg?.getAttribute("viewBox") || "").trim().split(/\s+/)[2] || 0,
        );
        return {
          level:
            document.getElementById("mermaid-zoom-level")?.textContent ?? "",
          svgW: svg?.getBoundingClientRect().width ?? 0,
          stageW: stage?.clientWidth ?? 0,
          windowW: window.innerWidth,
          previewW: previewSvg?.getBoundingClientRect().width ?? 0,
          viewBoxW,
        };
      });

    const expectFullWidthZoom = async () => {
      await expect
        .poll(async () => {
          const m = await measureZoom();
          return (
            m.level === "100%" &&
            m.stageW > 100 &&
            m.svgW > 100 &&
            Math.abs(m.svgW - m.stageW) < 24 &&
            m.svgW > m.windowW * 0.9 &&
            // Wait for the full-width re-layout; the cloned preview SVG can
            // already be scaled to the stage before its viewBox updates.
            Math.abs(m.viewBoxW - m.stageW) < 48
          );
        })
        .toBe(true);
      return measureZoom();
    };

    await diagram.locator(".mermaid-zoom-btn").click();
    await expect(page.locator("#mermaid-zoom-dialog")).toBeVisible();
    const narrow = await expectFullWidthZoom();
    await page.locator("#mermaid-zoom-close").click();
    await expect(page.locator("#mermaid-zoom-dialog")).toBeHidden();

    await page.locator("#collapse-editor").click();
    await expect(page.locator("#panes")).toHaveClass(/editor-collapsed/);
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });
    await expect(diagram.locator(".mermaid-zoom-btn")).toBeVisible();
    await expect
      .poll(async () =>
        diagram.evaluate((host) => {
          if (host.hasAttribute("data-pending")) return 0;
          return host.clientWidth;
        }),
      )
      .toBeGreaterThan(narrow.previewW + 80);

    await diagram.locator(".mermaid-zoom-btn").click();
    await expect(page.locator("#mermaid-zoom-dialog")).toBeVisible();
    const wide = await expectFullWidthZoom();

    expect(Math.abs(wide.svgW - narrow.svgW)).toBeLessThan(24);
    expect(Math.abs(wide.viewBoxW - narrow.viewBoxW)).toBeLessThan(40);
    await page.locator("#mermaid-zoom-close").click();
  });

  test("mermaid zoom dialog height is diagram or 95vh", async ({ page }) => {
    await openFreshApp(page);
    // Tall viewport: old CSS capped at 52rem and clipped taller diagrams.
    await page.setViewportSize({ width: 1600, height: 1200 });

    const measureZoomDialog = async () =>
      page.locator("#mermaid-zoom-dialog").evaluate((dialog) => {
        const toolbar = dialog.querySelector(".mermaid-zoom-toolbar");
        const stage = /** @type {HTMLIFrameElement | null} */ (
          dialog.querySelector("#mermaid-zoom-stage")
        );
        const bodyH = stage?.contentDocument?.body?.scrollHeight ?? 0;
        const toolbarH = toolbar?.getBoundingClientRect().height ?? 0;
        const dialogH = dialog.getBoundingClientRect().height;
        const vh95 = window.innerHeight * 0.95;
        return {
          dialogH,
          needed: toolbarH + bodyH,
          vh95,
          rem52: 52 * 16,
          ready: bodyH > 40 && dialogH > 40,
        };
      });

    await fillEditor(page, "```mermaid\nflowchart LR\n  A-->B\n```");
    const shortDiagram = previewLocator(page, ".mermaid").first();
    await expect(shortDiagram.locator("> svg")).toBeVisible({
      timeout: 20_000,
    });
    await shortDiagram.locator(".mermaid-zoom-btn").click();
    const zoomDialog = page.locator("#mermaid-zoom-dialog");
    await expect(zoomDialog).toBeVisible();
    // Dialog opens at CSS 95vh, then JS sizes to the diagram. `ready` alone
    // races that sync (dialogH can still be ~vh95 while needed is short).
    await expect
      .poll(async () => {
        const m = await measureZoomDialog();
        if (!m.ready || !(m.needed < m.vh95 - 20)) return false;
        return Math.abs(m.dialogH - m.needed) < 12;
      })
      .toBe(true);

    const short = await measureZoomDialog();
    expect(short.needed).toBeLessThan(short.vh95);
    expect(short.dialogH).toBeLessThanOrEqual(short.vh95 + 1);
    expect(Math.abs(short.dialogH - short.needed)).toBeLessThan(12);

    // Mermaid fit-to-width height is font/layout dependent (CI stayed ~315px).
    // Inject a tall spacer so dialog sizing is deterministic above 52rem / 95vh.
    await page.evaluate(() => {
      const stage = /** @type {HTMLIFrameElement | null} */ (
        document.getElementById("mermaid-zoom-stage")
      );
      const doc = stage?.contentDocument;
      if (!doc?.body) return;
      const spacer = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      spacer.setAttribute("width", "1");
      spacer.setAttribute("height", "2000");
      spacer.setAttribute("aria-hidden", "true");
      doc.body.appendChild(spacer);
    });
    // Reset re-runs fit + syncMermaidZoomDialogHeight without clearing the spacer.
    await zoomDialog.locator("#mermaid-zoom-reset").click();
    await expect
      .poll(async () => {
        const m = await measureZoomDialog();
        if (!(m.needed > m.rem52 && m.needed > m.vh95 + 20)) return false;
        return Math.abs(m.dialogH - m.vh95) < 8;
      })
      .toBe(true);

    const tall = await measureZoomDialog();
    expect(tall.dialogH).toBeGreaterThan(tall.rem52);
    expect(tall.dialogH).toBeLessThanOrEqual(tall.vh95 + 1);
    expect(Math.abs(tall.dialogH - tall.vh95)).toBeLessThan(8);

    await zoomDialog.locator("#mermaid-zoom-close").click();
  });

  test("mermaid zoom keeps classDef fills from adopted diagram CSS", async ({
    page,
  }) => {
    // Preview strips <style> into adoptedStyleSheets; zoom must re-adopt that
    // CSS or classDef rules never reach the zoom iframe (illegible diagrams).
    // Assert stylesheet text — computed fills can be remapped by contrast code.
    await openFreshApp(page);
    await openSettings(page);
    await page.locator("#theme-select").selectOption("github-light");
    await closeSettings(page);
    // Classic look (not handDrawn): colors live in adopted CSS, not baked paths.
    await fillEditor(
      page,
      [
        "```mermaid",
        "graph TB",
        "    sq[Square shape] --> ci((Circle shape))",
        "    classDef green fill:#9f6,stroke:#333,stroke-width:2px;",
        "    class sq green",
        "```",
      ].join("\n"),
    );
    const diagram = previewLocator(page, ".mermaid").first();
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });

    const classDefCssProbe = () =>
      page.evaluate(() => {
        /** @param {Document | null | undefined} doc */
        const sheetTexts = (doc) => {
          /** @type {string[]} */
          const out = [];
          for (const sheet of doc?.adoptedStyleSheets || []) {
            try {
              for (const rule of sheet.cssRules) out.push(rule.cssText || "");
            } catch {
              out.push("/*unreadable*/");
            }
          }
          return out;
        };
        /** @param {string[]} texts */
        const hasClassDefGreen = (texts) =>
          texts.some(
            (t) =>
              /\.green\b/i.test(t) &&
              /(fill:\s*#9f6|fill:\s*rgb\(\s*153\s*,\s*255\s*,\s*102)/i.test(t),
          );
        const previewDoc =
          document.getElementById("preview-frame")?.contentDocument;
        const zoomDoc = /** @type {HTMLIFrameElement | null} */ (
          document.getElementById("mermaid-zoom-stage")
        )?.contentDocument;
        const previewSvg = previewDoc?.querySelector("#preview .mermaid svg");
        const zoomSvg = zoomDoc?.querySelector(".mermaid-zoom-scaler > svg");
        const previewSheets = sheetTexts(previewDoc);
        const zoomSheets = sheetTexts(zoomDoc);
        return {
          previewHas: hasClassDefGreen(previewSheets),
          zoomHas: hasClassDefGreen(zoomSheets),
          previewStyleNodes: previewSvg?.querySelectorAll("style").length ?? -1,
          zoomStyleNodes: zoomSvg?.querySelectorAll("style").length ?? -1,
          previewHits: previewSheets
            .filter((t) => /\.green\b/i.test(t))
            .map((t) => t.slice(0, 160))
            .slice(0, 4),
          zoomHits: zoomSheets
            .filter((t) => /\.green\b/i.test(t))
            .map((t) => t.slice(0, 160))
            .slice(0, 4),
        };
      });

    await expect
      .poll(async () => (await classDefCssProbe()).previewHas, {
        timeout: 20_000,
      })
      .toBe(true);

    const beforeZoom = await classDefCssProbe();
    expect(
      beforeZoom.previewStyleNodes,
      "preview <style> should be stripped",
    ).toBe(0);

    await diagram.locator(".mermaid-zoom-btn").click();
    const zoomDialog = page.locator("#mermaid-zoom-dialog");
    await expect(zoomDialog).toBeVisible();
    await expect(
      zoomDialog.frameLocator("#mermaid-zoom-stage").locator("svg"),
    ).toBeVisible();

    try {
      await expect
        .poll(async () => (await classDefCssProbe()).zoomHas, {
          timeout: 10_000,
        })
        .toBe(true);
    } catch (err) {
      const d = await classDefCssProbe();
      throw new Error(
        `zoom missing classDef CSS (styleNodes=${d.zoomStyleNodes}, previewHits=${JSON.stringify(d.previewHits)}, zoomHits=${JSON.stringify(d.zoomHits)})`,
        { cause: err },
      );
    }

    const after = await classDefCssProbe();
    expect(after.zoomStyleNodes, "zoom <style> should stay stripped").toBe(0);
    expect(after.zoomHas).toBe(true);

    await zoomDialog.locator("#mermaid-zoom-close").click();
  });

  test("mermaid Excalidraw zoom keeps foreignObject labels unclipped", async ({
    page,
  }) => {
    await openFreshApp(page);
    await page
      .locator("#editor")
      .fill(
        [
          "```mermaid",
          "graph TB",
          "    sq[Square shape] --> ci((Circle shape))",
          "    classDef green fill:#9f6,stroke:#333,stroke-width:2px;",
          "    class sq green",
          "```",
        ].join("\n"),
      );
    const diagram = previewLocator(page, ".mermaid").first();
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });
    await openSettings(page);
    await page.locator("#mermaid-look-select").selectOption("handDrawn");
    await expect(diagram.locator("> svg")).toHaveAttribute(
      "data-mermaid-sketched",
      "1",
      {
        timeout: 20_000,
      },
    );
    // Overflow panel sits over the preview; close it so zoom is clickable.
    await closeSettings(page);

    await diagram.locator(".mermaid-zoom-btn").click();
    const zoomDialog = page.locator("#mermaid-zoom-dialog");
    await expect(zoomDialog).toBeVisible();
    await expect(
      zoomDialog
        .frameLocator("#mermaid-zoom-stage")
        .locator("span", { hasText: "Square shape" }),
    ).toBeVisible();

    const report = await page.evaluate(() => {
      const stage = document.getElementById("mermaid-zoom-stage");
      const doc = /** @type {HTMLIFrameElement | null} */ (stage)
        ?.contentDocument;
      const span = [...(doc?.querySelectorAll("span") ?? [])].find((s) =>
        s.textContent?.includes("Square shape"),
      );
      const fo = span?.closest("foreignObject");
      if (!span || !fo) return { ok: false, reason: "missing label" };
      const sr = span.getBoundingClientRect();
      const fr = fo.getBoundingClientRect();
      const p = span.querySelector("p") || span;
      const marginTop = getComputedStyle(p).marginTop;
      return {
        ok: Math.abs(sr.y - fr.y) < 2 && sr.bottom <= fr.bottom + 2,
        dy: sr.y - fr.y,
        marginTop,
        label: span.textContent?.trim(),
      };
    });
    expect(
      report.ok,
      `label clipped (dy=${report.dy}, marginTop=${report.marginTop})`,
    ).toBe(true);
    await zoomDialog.locator("#mermaid-zoom-close").click();
  });

  test("gantt chart relayouts at full preview width without CSS zoom", async ({
    page,
  }) => {
    await openFreshApp(page);
    await page.setViewportSize({ width: 1400, height: 900 });
    // Wide preview so readable (52rem) and full differ clearly.
    await page.locator("#collapse-editor").click();
    await expect(page.locator("#panes")).toHaveClass(/editor-collapsed/);

    const gantt = [
      "```mermaid",
      "gantt",
      "  dateFormat YYYY-MM-DD",
      "  title Width relayout",
      "  section A",
      "  Task :a1, 2014-01-01, 30d",
      "```",
    ].join("\n");

    await openSettings(page);
    await page.locator("#width-select").selectOption("readable");
    await page.locator("#editor").fill(gantt);
    const diagram = previewLocator(page, ".mermaid").first();
    await expect(diagram.locator("> svg")).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(
        async () => {
          return diagram.evaluate((host) => {
            const el = host.querySelector(":scope > svg");
            if (!el) return Number.POSITIVE_INFINITY;
            return Math.abs(host.clientWidth - el.clientWidth);
          });
        },
        { timeout: 20_000 },
      )
      .toBeLessThan(4);

    const readable = await diagram.evaluate((host) => {
      const el = host.querySelector(":scope > svg");
      const vb = el?.getAttribute("viewBox")?.split(/\s+/).map(Number) ?? [];
      return {
        svg: el?.clientWidth ?? 0,
        host: host.clientWidth,
        viewBoxW: vb[2] ?? 0,
      };
    });
    expect(readable.host).toBeGreaterThan(100);
    expect(readable.viewBoxW).toBeGreaterThan(100);

    await openSettings(page);
    await page.locator("#width-select").selectOption("full");
    await expect(previewLocator(page)).toHaveAttribute("data-width", "full");

    // Mermaid must re-run so viewBox width tracks the host (not a CSS zoom of the old viewBox).
    await expect
      .poll(
        async () => {
          return diagram.evaluate((host, prevViewBoxW) => {
            const el = host.querySelector(":scope > svg");
            if (!el || host.hasAttribute("data-pending")) return false;
            const vb =
              el.getAttribute("viewBox")?.split(/\s+/).map(Number) ?? [];
            const viewBoxW = vb[2] ?? 0;
            const gap = Math.abs(host.clientWidth - el.clientWidth);
            return (
              host.clientWidth > 0 &&
              gap < 4 &&
              viewBoxW > prevViewBoxW + 80 &&
              Math.abs(viewBoxW - host.clientWidth) < 20
            );
          }, readable.viewBoxW);
        },
        { timeout: 20_000 },
      )
      .toBe(true);
  });

  test("fancy theme Mermaid edge labels meet WCAG AA contrast", async ({
    page,
  }) => {
    await openFreshApp(page);

    await openSettings(page);
    await page.locator("#theme-select").selectOption("fancy");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "fancy");

    await page
      .locator("#editor")
      .fill(
        "```mermaid\ngraph TD\n  A[Start] --> B{OK?}\n  B -->|Yes| C[Done]\n  B -->|No| A\n```",
      );
    await expect(previewLocator(page, ".mermaid > svg")).toBeVisible({
      timeout: 20_000,
    });
    await expect(previewLocator(page, ".mermaid .edgeLabel p")).toHaveCount(2, {
      timeout: 20_000,
    });

    const labels = await previewLocator(
      page,
      ".mermaid .edgeLabel p",
    ).evaluateAll((nodes) => {
      function parseColor(str) {
        if (
          !str ||
          str === "transparent" ||
          str === "rgba(0, 0, 0, 0)" ||
          str === "none"
        ) {
          return null;
        }
        const m = str.match(
          /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/,
        );
        if (!m) return null;
        return {
          r: +m[1],
          g: +m[2],
          b: +m[3],
          a: m[4] === undefined ? 1 : +m[4],
        };
      }
      function srgbToLinear(c) {
        c /= 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }
      function relL({ r, g, b }) {
        return (
          0.2126 * srgbToLinear(r) +
          0.7152 * srgbToLinear(g) +
          0.0722 * srgbToLinear(b)
        );
      }
      function contrast(a, b) {
        const L1 = relL(a);
        const L2 = relL(b);
        return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      }
      function blend(fg, bg) {
        const a = fg.a ?? 1;
        if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
        return {
          r: Math.round(fg.r * a + bg.r * (1 - a)),
          g: Math.round(fg.g * a + bg.g * (1 - a)),
          b: Math.round(fg.b * a + bg.b * (1 - a)),
          a: 1,
        };
      }

      return nodes.map((p) => {
        const cs = getComputedStyle(p);
        const span = p.closest("span.edgeLabel");
        const labelBkg = p.closest(".labelBkg");
        const fg = parseColor(cs.color);
        // Measure the <p> chip itself — Mermaid paints yellow there even when
        // parent .labelBkg / span.edgeLabel are already themed.
        let bg = parseColor(cs.backgroundColor);
        if (!bg || bg.a === 0)
          bg = parseColor(getComputedStyle(span || p).backgroundColor);
        if (!bg || bg.a === 0)
          bg = parseColor(getComputedStyle(labelBkg || p).backgroundColor);
        const mermaidBg = parseColor(
          getComputedStyle(p.closest(".mermaid")).backgroundColor,
        ) || {
          r: 6,
          g: 36,
          b: 54,
          a: 1,
        };
        if (bg && bg.a < 1) bg = blend(bg, mermaidBg);
        const ratio = fg && bg ? contrast(fg, bg) : 0;
        return {
          text: (p.textContent || "").trim(),
          bg: bg ? `rgb(${bg.r},${bg.g},${bg.b})` : null,
          pBg: cs.backgroundColor,
          color: cs.color,
          ratio: Math.round(ratio * 100) / 100,
        };
      });
    });

    expect(labels.map((l) => l.text).sort()).toEqual(["No", "Yes"]);
    for (const label of labels) {
      expect(
        label.ratio,
        `${label.text}: ${label.color} on ${label.bg} (p bg ${label.pBg})`,
      ).toBeGreaterThanOrEqual(4.5);
      // Regression: default Mermaid yellow label chip must not remain on <p>.
      expect(label.pBg).not.toMatch(/255,\s*255,\s*222/);
      expect(label.bg).not.toBe("rgb(255,255,222)");
    }
  });

  test("editor highlight tracks textarea scroll after a find-style jump", async ({
    page,
  }) => {
    await openFreshApp(page);

    // Long wrapped lines so the editor scrolls far past the first screen.
    const line = `${"word ".repeat(40)}UNIQUE_FIND_TOKEN_${"x".repeat(20)}\n`;
    await page.locator("#editor").fill(`${"# Title\n\n"}${line.repeat(80)}`);
    await expect
      .poll(async () =>
        page
          .locator("#editor")
          .evaluate((el) => el.scrollHeight - el.clientHeight),
      )
      .toBeGreaterThan(2000);

    // Simulate browser Find: select a late match and jump the textarea there.
    await page.locator("#editor").evaluate((editor) => {
      const needle = "UNIQUE_FIND_TOKEN_";
      const idx = editor.value.indexOf(needle);
      editor.focus();
      editor.setSelectionRange(idx, idx + needle.length);
      const max = editor.scrollHeight - editor.clientHeight;
      editor.scrollTop = Math.min(max, Math.floor(max * 0.7));
      editor.dispatchEvent(new Event("scroll"));
      editor.dispatchEvent(new Event("select"));
    });

    const readSync = () =>
      page.evaluate(() => {
        const editor = document.getElementById("editor");
        const code = document.querySelector("#editor-highlight code");
        const transform = code ? getComputedStyle(code).transform : "";
        const match =
          transform && transform !== "none"
            ? /matrix\(1,\s*0,\s*0,\s*1,\s*([-0-9.]+),\s*([-0-9.]+)\)/.exec(
                transform,
              ) || /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(transform)
            : null;
        return {
          editor: editor.scrollTop,
          translateY: match ? Number(match[2]) : null,
          highlightScrollTop:
            document.getElementById("editor-highlight").scrollTop,
        };
      });

    const afterFind = await readSync();
    expect(afterFind.editor).toBeGreaterThan(500);
    expect(afterFind.translateY).toBe(-afterFind.editor);
    // Highlight layer must not be an independent scrollport.
    expect(afterFind.highlightScrollTop).toBe(0);

    await page.locator("#editor").evaluate((editor) => {
      editor.scrollTop += 160;
      editor.dispatchEvent(new Event("scroll"));
    });
    const afterManual = await readSync();
    expect(afterManual.editor).toBe(afterFind.editor + 160);
    expect(afterManual.translateY).toBe(-afterManual.editor);
    expect(afterManual.highlightScrollTop).toBe(0);
  });

  test("sync scroll stays stable while typing at the end of a Mermaid-heavy doc", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openFreshApp(page);
    await page.setViewportSize({ width: 1400, height: 900 });

    await page
      .locator("#editor")
      .fill(`${mermaidFixture.replace(/\s+$/, "")}\n\n`);
    // Direct-child diagram SVGs only — zoom-button icons nest an svg inside the
    // button. Mermaid 12 may omit id="mermaid-…" on some diagram types.
    const diagramSvg = previewLocator(page, ".mermaid > svg");
    await expect
      .poll(async () => diagramSvg.count(), { timeout: 90_000 })
      .toBeGreaterThanOrEqual(10);
    await expect
      .poll(
        async () => previewLocator(page, ".mermaid[data-pending]").count(),
        { timeout: 90_000 },
      )
      .toBe(0);

    const svgCountBefore = await diagramSvg.count();

    await page.locator("#sync-scroll-btn").click();
    await expect(page.locator("#sync-scroll-btn")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await page.locator("#editor").evaluate((editor) => {
      editor.focus();
      editor.setSelectionRange(editor.value.length, editor.value.length);
      editor.scrollTop = editor.scrollHeight;
    });

    const marker = "BOTTOM_MARKER_TEXT";
    const samples = [];
    for (const ch of marker) {
      await page.keyboard.type(ch);
      await page.waitForTimeout(200);
      samples.push(
        await page.evaluate(() => {
          const editor = document.getElementById("editor");
          const preview = document.getElementById("preview-pane");
          return {
            editor: editor.scrollTop,
            preview: preview.scrollTop,
            eMax: editor.scrollHeight - editor.clientHeight,
            pH: preview.scrollHeight,
            pending: document
              .getElementById("preview-frame")
              ?.contentDocument?.querySelectorAll(
                "#preview .mermaid[data-pending]",
              ).length,
            svgs: document
              .getElementById("preview-frame")
              ?.contentDocument?.querySelectorAll("#preview .mermaid > svg")
              .length,
          };
        }),
      );
    }

    // Unchanged diagrams must be reused — not wiped on each keystroke.
    // Count may rise if a late success lands; it must not fall (wipe/re-render).
    expect(Math.max(...samples.map((s) => s.pending))).toBe(0);
    expect(Math.min(...samples.map((s) => s.svgs))).toBeGreaterThanOrEqual(
      svgCountBefore,
    );

    const editorRange =
      Math.max(...samples.map((s) => s.editor)) -
      Math.min(...samples.map((s) => s.editor));
    const previewRange =
      Math.max(...samples.map((s) => s.preview)) -
      Math.min(...samples.map((s) => s.preview));
    const heightRange =
      Math.max(...samples.map((s) => s.pH)) -
      Math.min(...samples.map((s) => s.pH));
    let editorFlips = 0;
    let previewFlips = 0;
    for (let i = 2; i < samples.length; i++) {
      const de1 = samples[i - 1].editor - samples[i - 2].editor;
      const de2 = samples[i].editor - samples[i - 1].editor;
      if (
        Math.abs(de1) > 20 &&
        Math.abs(de2) > 20 &&
        Math.sign(de1) !== Math.sign(de2)
      ) {
        editorFlips += 1;
      }
      const dp1 = samples[i - 1].preview - samples[i - 2].preview;
      const dp2 = samples[i].preview - samples[i - 1].preview;
      if (
        Math.abs(dp1) > 20 &&
        Math.abs(dp2) > 20 &&
        Math.sign(dp1) !== Math.sign(dp2)
      ) {
        previewFlips += 1;
      }
    }

    // Editor must stay pinned near the bottom — no reverse-sync yank.
    for (const sample of samples) {
      expect(sample.eMax - sample.editor).toBeLessThan(80);
    }
    expect(editorRange).toBeLessThan(40);
    expect(editorFlips).toBe(0);
    expect(previewFlips).toBe(0);
    expect(heightRange).toBeLessThan(400);
    expect(previewRange).toBeLessThan(400);

    // Newly added text must remain in the preview viewport after paints settle.
    await expect
      .poll(async () => previewLocator(page).textContent(), { timeout: 10_000 })
      .toContain(marker);
    const markerVisible = await page.evaluate((text) => {
      const pane = document.getElementById("preview-pane");
      const frame = document.getElementById("preview-frame");
      const previewEl = frame?.contentDocument?.getElementById("preview");
      if (!pane || !frame || !previewEl) return false;
      const walker = previewEl.ownerDocument.createTreeWalker(
        previewEl,
        NodeFilter.SHOW_TEXT,
      );
      let node = walker.nextNode();
      while (node) {
        if ((node.nodeValue || "").includes(text)) {
          const range = previewEl.ownerDocument.createRange();
          range.selectNodeContents(node.parentElement || node);
          const rect = range.getBoundingClientRect();
          const frameRect = frame.getBoundingClientRect();
          const paneRect = pane.getBoundingClientRect();
          const top = rect.top + frameRect.top;
          const bottom = rect.bottom + frameRect.top;
          return bottom > paneRect.top && top < paneRect.bottom;
        }
        node = walker.nextNode();
      }
      return false;
    }, marker);
    expect(markerVisible).toBe(true);
  });

  test.describe("while a Mermaid diagram is pending", () => {
    // page.route cannot see requests a service worker answers.
    test.use({ serviceWorkers: "block" });

    test("preview scroll drives the editor and keeps its place after the diagram lands", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      /** @type {() => void} */
      let releaseSandbox = () => {};
      const sandboxGate = new Promise((resolve) => {
        releaseSandbox = () => resolve(undefined);
      });
      await page.route(/\/mermaid-sandbox\//, async (route) => {
        await sandboxGate;
        await route.continue();
      });

      await openFreshApp(page);
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.locator("#sync-scroll-btn").click();
      await expect(page.locator("#sync-scroll-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      const tasks = Array.from(
        { length: 60 },
        (_, i) =>
          `  Task ${i + 1} :t${i + 1}, 2026-01-${String((i % 28) + 1).padStart(2, "0")}, 3d`,
      ).join("\n");
      const sections = Array.from(
        { length: 30 },
        (_, i) =>
          `## Section ${i + 1}\n\nParagraph for section ${i + 1} with enough words to wrap onto a second line in the preview pane.`,
      ).join("\n\n");
      await page
        .locator("#editor")
        .fill(
          `# Top\n\nIntro.\n\n\`\`\`mermaid\ngantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section Work\n${tasks}\n\`\`\`\n\n${sections}\n`,
        );
      await expect(previewLocator(page, "h2")).toHaveCount(30);
      await expect(previewLocator(page, ".mermaid[data-pending]")).toHaveCount(
        1,
      );
      await page.locator("#editor").evaluate((el) => {
        el.scrollTop = 0;
      });

      const pane = page.locator("#preview-pane");
      const box = await pane.boundingBox();
      if (!box) throw new Error("preview pane has no box");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 6; i++) {
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(50);
      }

      await expect
        .poll(() => page.locator("#editor").evaluate((el) => el.scrollTop))
        .toBeGreaterThan(0);
      await expect(previewLocator(page, ".mermaid[data-pending]")).toHaveCount(
        1,
      );

      /** First heading at or below the pane top, with its offset from that top. */
      const topHeading = () =>
        page.evaluate(() => {
          const paneEl = document.getElementById("preview-pane");
          const frame = document.getElementById("preview-frame");
          const doc = frame?.contentDocument;
          if (!paneEl || !frame || !doc) return null;
          const paneTop = paneEl.getBoundingClientRect().top;
          const frameTop = frame.getBoundingClientRect().top;
          for (const h of doc.querySelectorAll("#preview h2")) {
            const top = h.getBoundingClientRect().top + frameTop - paneTop;
            if (top >= -1) return { text: h.textContent, top };
          }
          return null;
        });
      const before = await topHeading();
      expect(before).not.toBeNull();

      releaseSandbox();
      await expect(previewLocator(page, ".mermaid > svg")).toHaveCount(1, {
        timeout: 90_000,
      });
      await expect(previewLocator(page, ".mermaid[data-pending]")).toHaveCount(
        0,
        { timeout: 90_000 },
      );
      // Frame height and the post-settle resync land a few frames later.
      await page.waitForTimeout(500);

      expect(await pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(
        await page.locator("#editor").evaluate((el) => el.scrollTop),
      ).toBeGreaterThan(0);
      const after = await page.evaluate((text) => {
        const paneEl = document.getElementById("preview-pane");
        const frame = document.getElementById("preview-frame");
        const doc = frame?.contentDocument;
        if (!paneEl || !frame || !doc) return null;
        const h = [...doc.querySelectorAll("#preview h2")].find(
          (el) => el.textContent === text,
        );
        if (!h) return null;
        return (
          h.getBoundingClientRect().top +
          frame.getBoundingClientRect().top -
          paneEl.getBoundingClientRect().top
        );
      }, before?.text);
      expect(after).not.toBeNull();
      expect(Math.abs((after ?? 0) - (before?.top ?? 0))).toBeLessThan(4);
    });

    test("pending fence taller than its SVG does not reset the preview to the top", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      /** @type {() => void} */
      let releaseSandbox = () => {};
      const sandboxGate = new Promise((resolve) => {
        releaseSandbox = () => resolve(undefined);
      });
      await page.route(/\/mermaid-sandbox\//, async (route) => {
        await sandboxGate;
        await route.continue();
      });

      await openFreshApp(page);
      await page.setViewportSize({ width: 1400, height: 900 });
      await page.locator("#sync-scroll-btn").click();
      await expect(page.locator("#sync-scroll-btn")).toHaveAttribute(
        "aria-pressed",
        "true",
      );

      // Mermaid comment lines show as raw text while the diagram is pending but
      // draw nothing, so the finished SVG is much shorter than the fence.
      const tasks = Array.from(
        { length: 8 },
        (_, i) =>
          `  Task ${i + 1} :t${i + 1}, 2026-01-${String(i + 1).padStart(2, "0")}, 3d`,
      ).join("\n");
      // Long lines: the fence is plain text in the preview, so its height
      // follows characters, not line count.
      const comments = Array.from(
        { length: 150 },
        (_, i) =>
          `  %% note ${i + 1}: ${"lorem ipsum dolor sit amet consectetur ".repeat(5)}`,
      ).join("\n");
      const sections = Array.from(
        { length: 30 },
        (_, i) =>
          `## Section ${i + 1}\n\nParagraph for section ${i + 1} with enough words to wrap onto a second line in the preview pane.`,
      ).join("\n\n");
      await page
        .locator("#editor")
        .fill(
          `# Top\n\nIntro.\n\n\`\`\`mermaid\ngantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section Work\n${tasks}\n${comments}\n\`\`\`\n\n${sections}\n`,
        );
      await expect(previewLocator(page, "h2")).toHaveCount(30);
      const pendingHost = previewLocator(page, ".mermaid[data-pending]");
      await expect(pendingHost).toHaveCount(1);
      await page.locator("#editor").evaluate((el) => {
        el.scrollTop = 0;
      });
      await page.waitForTimeout(300);

      const pane = page.locator("#preview-pane");
      const box = await pane.boundingBox();
      if (!box) throw new Error("preview pane has no box");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 6; i++) {
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(60);
      }
      await expect
        .poll(() => page.locator("#editor").evaluate((el) => el.scrollTop))
        .toBeGreaterThan(0);
      const pendingHeight = await pendingHost.evaluate((el) => el.offsetHeight);

      releaseSandbox();
      await expect(previewLocator(page, ".mermaid > svg")).toHaveCount(1, {
        timeout: 90_000,
      });
      await expect(previewLocator(page, ".mermaid[data-pending]")).toHaveCount(
        0,
        { timeout: 90_000 },
      );
      await page.waitForTimeout(500);

      // Precondition: the diagram really did shrink by a lot.
      const svgHeight = await previewLocator(page, ".mermaid > svg").evaluate(
        (el) => el.getBoundingClientRect().height,
      );
      expect(pendingHeight - svgHeight).toBeGreaterThan(1000);

      // The preview must stay inside the document, not jump to the top title.
      expect(await pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(
        await page.locator("#editor").evaluate((el) => el.scrollTop),
      ).toBeGreaterThan(0);
      const topText = await page.evaluate(() => {
        const paneEl = document.getElementById("preview-pane");
        const frame = document.getElementById("preview-frame");
        const doc = frame?.contentDocument;
        if (!paneEl || !frame || !doc) return null;
        const paneTop = paneEl.getBoundingClientRect().top;
        const frameTop = frame.getBoundingClientRect().top;
        for (const h of doc.querySelectorAll("#preview h1, #preview h2")) {
          if (h.getBoundingClientRect().top + frameTop - paneTop >= -1) {
            return h.textContent;
          }
        }
        return null;
      });
      expect(topText).toMatch(/^Section \d+$/);
    });
  });

  test("sync scroll reveals caret target after a tall image settles", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await openFreshApp(page);
    await page.setViewportSize({ width: 1400, height: 900 });

    const tallJpeg = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "fixtures/tall-sync.jpg"),
    );
    const dataUri = `data:image/jpeg;base64,${tallJpeg.toString("base64")}`;
    const md = ["# Top", "", `![tall](${dataUri})`, "", "> eric 4", ""].join(
      "\n",
    );

    await page.locator("#editor").fill(md);
    await expect
      .poll(async () => previewLocator(page).textContent(), { timeout: 15_000 })
      .toContain("eric 4");

    // Wait until the JPEG has intrinsic height (decode), not just a broken box.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const img = document
              .getElementById("preview-frame")
              ?.contentDocument?.querySelector("#preview img");
            return img?.naturalHeight || 0;
          }),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(1000);

    await page.locator("#sync-scroll-btn").click();
    await expect(page.locator("#sync-scroll-btn")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Caret on the blockquote line; force preview to the top so reveal must work.
    await page.locator("#editor").evaluate((editor) => {
      const needle = "> eric 4";
      const at = editor.value.indexOf(needle) + needle.length;
      editor.focus();
      editor.setSelectionRange(at, at);
      const line = editor.value.slice(0, at).split("\n").length;
      // Approximate: keep the caret line near the middle of the editor viewport.
      editor.scrollTop = Math.max(0, (line - 3) * 20);
    });
    await page.evaluate(() => {
      document.getElementById("preview-pane").scrollTop = 0;
    });

    await page.keyboard.type("5");
    await expect
      .poll(async () => previewLocator(page).textContent(), { timeout: 10_000 })
      .toContain("eric 45");

    // After re-paint + image re-decode, the caret block must be in the pane.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const pane = document.getElementById("preview-pane");
            const frame = document.getElementById("preview-frame");
            const previewEl = frame?.contentDocument?.getElementById("preview");
            if (!pane || !frame || !previewEl) return false;
            const walker = previewEl.ownerDocument.createTreeWalker(
              previewEl,
              NodeFilter.SHOW_TEXT,
            );
            let node = walker.nextNode();
            while (node) {
              if ((node.nodeValue || "").includes("eric 45")) {
                const el = node.parentElement || node;
                const rect = el.getBoundingClientRect();
                const frameRect = frame.getBoundingClientRect();
                const paneRect = pane.getBoundingClientRect();
                const top = rect.top + frameRect.top;
                const bottom = rect.bottom + frameRect.top;
                return bottom > paneRect.top + 4 && top < paneRect.bottom - 4;
              }
              node = walker.nextNode();
            }
            return false;
          }),
        { timeout: 20_000 },
      )
      .toBe(true);
  });

  test("sync scroll keeps preview at top when editor is at top with caret at EOF", async ({
    page,
  }) => {
    // Reproduces opening a long file: textarea.value assignment leaves the
    // caret at EOF while scrollTop stays 0; height-settle must not yank the
    // preview to the bottom.
    test.setTimeout(60_000);
    await openFreshApp(page);
    await page.setViewportSize({ width: 1400, height: 900 });

    await page.locator("#sync-scroll-btn").click();
    await expect(page.locator("#sync-scroll-btn")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    const tallJpeg = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "fixtures/tall-sync.jpg"),
    );
    const dataUri = `data:image/jpeg;base64,${tallJpeg.toString("base64")}`;
    // Enough source lines that EOF is off-screen when the editor is scrolled
    // to the top (mirrors opening a long file like a Mermaid gantt).
    const filler = Array.from(
      { length: 120 },
      (_, i) => `Filler line ${i} keeps the caret off-screen.`,
    );
    const md = [
      "# Top of document",
      "",
      `![tall](${dataUri})`,
      "",
      ...filler,
      "",
      "## Bottom heading",
      "",
      "BOTTOM_MARKER",
      "",
    ].join("\n");

    await page.locator("#editor").evaluate((editor, text) => {
      editor.value = text;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      // Mimic setEditorValue / file open: caret at EOF, viewport at top.
      editor.setSelectionRange(text.length, text.length);
      editor.scrollTop = 0;
    }, md);

    await expect
      .poll(async () => previewLocator(page).textContent(), { timeout: 15_000 })
      .toContain("BOTTOM_MARKER");

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const img = document
              .getElementById("preview-frame")
              ?.contentDocument?.querySelector("#preview img");
            return img?.naturalHeight || 0;
          }),
        { timeout: 15_000 },
      )
      .toBeGreaterThan(1000);

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const editor = document.getElementById("editor");
            const pane = document.getElementById("preview-pane");
            if (!editor || !pane) return null;
            const pMax = Math.max(0, pane.scrollHeight - pane.clientHeight);
            return {
              editorTop: editor.scrollTop,
              previewTop: pane.scrollTop,
              previewMax: pMax,
            };
          }),
        { timeout: 10_000 },
      )
      .toMatchObject({
        editorTop: 0,
      });

    const pos = await page.evaluate(() => {
      const editor = document.getElementById("editor");
      const pane = document.getElementById("preview-pane");
      const pMax = Math.max(0, pane.scrollHeight - pane.clientHeight);
      return {
        editorTop: editor.scrollTop,
        previewTop: pane.scrollTop,
        previewMax: pMax,
      };
    });
    expect(pos.previewMax).toBeGreaterThan(200);
    expect(pos.editorTop).toBe(0);
    // Preview must stay near the top — not pinned to the EOF / bottom marker.
    expect(pos.previewTop).toBeLessThan(120);
  });
});
