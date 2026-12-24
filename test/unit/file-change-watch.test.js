import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

describe("file change watch", () => {
  it("ships a file-changed toast beside the app-update toast", async () => {
    const html = await fs.readFile(path.join(root, "src/index.html"), "utf8");
    assert.match(html, /id="file-changed-toast"/);
    assert.match(html, /id="file-changed-reload-btn"/);
    assert.match(html, /id="file-changed-reload-diff-btn"/);
    assert.match(html, /id="file-changed-dismiss-btn"/);
    const updateAt = html.indexOf('id="update-toast"');
    const changedAt = html.indexOf('id="file-changed-toast"');
    assert.ok(updateAt >= 0 && changedAt > updateAt);
  });

  it("watches local handles and suppresses own writes", async () => {
    const src = await fs.readFile(
      path.join(root, "src/app/files/file-change-watch.js"),
      "utf8",
    );
    assert.match(src, /FileSystemObserver/);
    assert.match(src, /export function noteOwnFileWrite/);
    assert.match(src, /export async function checkOpenFileChanged/);
    assert.match(src, /POLL_INTERVAL_MS/);
    assert.match(src, /OWN_WRITE_SUPPRESS_MS/);
    assert.match(src, /fileChangedReloadDiffBtn/);
    assert.match(src, /showDiffPreviewPane/);
    assert.match(src, /new Notification/);
    assert.match(src, /Notification\.requestPermission/);
    assert.match(src, /FILE_CHANGED_NOTIFICATION_TAG/);
    assert.match(src, /osNotificationOffered/);
    assert.match(src, /showNotification/);
    assert.match(src, /document\.hasFocus/);
    assert.match(src, /isAppInFocus/);

    const save = await fs.readFile(
      path.join(root, "src/app/files/save.js"),
      "utf8",
    );
    assert.match(save, /noteOwnFileWrite/);

    const host = await fs.readFile(
      path.join(root, "src/app/files/host.js"),
      "utf8",
    );
    assert.match(host, /file-change-watch\.js/);
    const boot = await fs.readFile(path.join(root, "src/app/boot.js"), "utf8");
    assert.match(boot, /loadFilesHost/);
  });

  it("restores the disk revision so a reloaded last file still watches", async () => {
    const constants = await fs.readFile(
      path.join(root, "src/app/constants.js"),
      "utf8",
    );
    assert.match(constants, /currentFileRevision:/);

    const model = await fs.readFile(
      path.join(root, "src/app/document-model.js"),
      "utf8",
    );
    assert.match(model, /persistCurrentFileRevision/);
    assert.match(model, /export function readPersistedCurrentFileRevision/);

    const bootstrap = await fs.readFile(
      path.join(root, "src/app/files/bootstrap.js"),
      "utf8",
    );
    assert.match(bootstrap, /export async function bindRestoredLocalFile/);
    assert.match(bootstrap, /readPersistedCurrentFileRevision/);
    assert.match(bootstrap, /checkOpenFileChanged/);
    assert.match(bootstrap, /await bindRestoredLocalFile\(/);

    const tree = await fs.readFile(
      path.join(root, "src/app/files/local-tree.js"),
      "utf8",
    );
    assert.match(tree, /bindRestoredLocalFile/);
  });
});
