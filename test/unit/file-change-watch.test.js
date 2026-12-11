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

    const save = await fs.readFile(
      path.join(root, "src/app/files/save.js"),
      "utf8",
    );
    assert.match(save, /noteOwnFileWrite/);

    const app = await fs.readFile(path.join(root, "src/app/app.js"), "utf8");
    assert.match(app, /file-change-watch\.js/);
  });
});
