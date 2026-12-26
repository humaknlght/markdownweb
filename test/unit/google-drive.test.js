import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";
import {
  createDriveFile,
  createDriveFolder,
  DRIVE_MSG_TYPE,
  DRIVE_MSG_VERSION,
  ensureDriveAppFolder,
  escapeDriveQueryValue,
  getDriveFileMeta,
  isDriveEditableFile,
  isDriveMessage,
  listDriveAppFolder,
  listDriveFolderChildren,
  makeDriveMessage,
  mimeTypeForName,
  moveDriveItem,
  readDriveFileText,
  readDriveFileWithMeta,
  renameDriveItem,
  trashDriveItem,
  updateDriveFile,
} from "../../src/drive/google-drive-api.js";
import {
  applyGoogleDriveConfig,
  GOOGLE_DRIVE,
  isGoogleDriveConfigured,
  loadGoogleDriveConfig,
  resetGoogleDriveConfigForTests,
} from "../../src/drive/google-drive-config.js";

describe("google-drive-config", () => {
  beforeEach(() => {
    resetGoogleDriveConfigForTests();
  });

  it("starts disabled with empty credentials", () => {
    assert.equal(GOOGLE_DRIVE.clientId, "");
    assert.equal(isGoogleDriveConfigured(), false);
  });

  it("applies a complete config object", () => {
    assert.equal(
      applyGoogleDriveConfig({
        clientId: " id.apps.googleusercontent.com ",
      }),
      true,
    );
    assert.equal(GOOGLE_DRIVE.clientId, "id.apps.googleusercontent.com");
    assert.equal(isGoogleDriveConfigured(), true);
  });

  it("rejects incomplete config", () => {
    assert.equal(applyGoogleDriveConfig({ apiKey: "only-key" }), false);
    assert.equal(isGoogleDriveConfigured(), false);
  });

  it("loads optional JSON via fetch and treats 404 as disabled", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock.fn(async () => ({ ok: false, status: 404 }));
    try {
      assert.equal(await loadGoogleDriveConfig(), false);
      assert.equal(isGoogleDriveConfigured(), false);
    } finally {
      globalThis.fetch = original;
      resetGoogleDriveConfigForTests();
    }
  });

  it("loads credentials from a successful JSON response", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock.fn(async () => ({
      ok: true,
      json: async () => ({
        clientId: "c.apps.googleusercontent.com",
      }),
    }));
    try {
      assert.equal(await loadGoogleDriveConfig(), true);
      assert.equal(GOOGLE_DRIVE.clientId, "c.apps.googleusercontent.com");
      assert.equal(isGoogleDriveConfigured(), true);
    } finally {
      globalThis.fetch = original;
      resetGoogleDriveConfigForTests();
    }
  });

  it("reuses the HTML boot fetch instead of starting a second request", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock.fn(async () => {
      throw new Error("should reuse the early fetch");
    });
    globalThis.__MD_DRIVE_CONFIG_FETCH__ = Promise.resolve({
      ok: true,
      json: async () => ({
        clientId: "early.apps.googleusercontent.com",
      }),
    });
    try {
      assert.equal(await loadGoogleDriveConfig(), true);
      assert.equal(GOOGLE_DRIVE.clientId, "early.apps.googleusercontent.com");
      assert.equal(globalThis.fetch.mock.callCount(), 0);
    } finally {
      globalThis.fetch = original;
      resetGoogleDriveConfigForTests();
    }
  });
});

describe("google-drive-api helpers", () => {
  it("escapes backslash before apostrophe in Drive q literals", () => {
    assert.equal(escapeDriveQueryValue("plain"), "plain");
    assert.equal(escapeDriveQueryValue("quinn's"), "quinn\\'s");
    assert.equal(escapeDriveQueryValue("a\\b"), "a\\\\b");
    assert.equal(
      escapeDriveQueryValue("quinn's paper\\essay"),
      "quinn\\'s paper\\\\essay",
    );
  });

  it("validates editable Drive files", () => {
    assert.equal(isDriveEditableFile("notes.md"), true);
    assert.equal(isDriveEditableFile("page.mkdn"), true);
    assert.equal(isDriveEditableFile("page.html"), true);
    assert.equal(isDriveEditableFile("readme.txt"), true);
    assert.equal(isDriveEditableFile("data.json"), true);
    assert.equal(isDriveEditableFile("photo.png"), false);
    assert.equal(isDriveEditableFile("doc", "text/plain"), true);
    assert.equal(isDriveEditableFile("doc", "application/json"), true);
    assert.equal(isDriveEditableFile("doc", "application/pdf"), false);
  });

  it("maps names to mime types", () => {
    assert.equal(mimeTypeForName("a.md"), "text/markdown");
    assert.equal(mimeTypeForName("a.mkdn"), "text/markdown");
    assert.equal(mimeTypeForName("a.txt"), "text/plain");
    assert.equal(mimeTypeForName("a.html"), "text/html");
    assert.equal(mimeTypeForName("a.json"), "application/json");
  });

  it("builds and recognizes postMessage payloads", () => {
    const msg = makeDriveMessage({
      action: "open",
      file: { id: "1", name: "a.md" },
      content: "# Hi",
      accessToken: "tok",
    });
    assert.equal(msg.type, DRIVE_MSG_TYPE);
    assert.equal(msg.v, DRIVE_MSG_VERSION);
    assert.equal(isDriveMessage(msg), true);
    assert.equal(
      isDriveMessage({ type: "other", v: 1, action: "open" }),
      false,
    );
    assert.equal(isDriveMessage(null), false);
  });

  it("reads Drive file text via fetch", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock.fn(async (url, init) => {
      assert.match(String(url), /files\/abc123\?alt=media/);
      assert.equal(init.headers.Authorization, "Bearer tok");
      return {
        ok: true,
        text: async () => "# Hello",
      };
    });
    try {
      const text = await readDriveFileText("tok", "abc123");
      assert.equal(text, "# Hello");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("reads Drive file meta and withMeta for conflict stamps", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock.fn(async (url, init) => {
      const href = String(url);
      assert.equal(init.headers.Authorization, "Bearer tok");
      if (href.includes("alt=media")) {
        return { ok: true, text: async () => "# Hello" };
      }
      assert.match(href, /files\/abc123\?/);
      assert.match(href, /modifiedTime/);
      return {
        ok: true,
        json: async () => ({
          id: "abc123",
          name: "notes.md",
          mimeType: "text/markdown",
          modifiedTime: "2026-01-02T03:04:05.000Z",
        }),
      };
    });
    try {
      const meta = await getDriveFileMeta("tok", "abc123");
      assert.equal(meta.modifiedTime, "2026-01-02T03:04:05.000Z");
      const both = await readDriveFileWithMeta("tok", "abc123");
      assert.equal(both.text, "# Hello");
      assert.equal(both.meta.modifiedTime, "2026-01-02T03:04:05.000Z");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("creates and updates Drive files via fetch", async () => {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = mock.fn(async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body });
      if (String(url).includes("uploadType=multipart")) {
        assert.match(String(init.body), /"parents":\["folder1"\]/);
        assert.match(String(url), /modifiedTime/);
        return {
          ok: true,
          json: async () => ({
            id: "new1",
            name: "doc.md",
            mimeType: "text/markdown",
            modifiedTime: "2026-01-01T00:00:00.000Z",
          }),
        };
      }
      assert.match(String(url), /modifiedTime/);
      return {
        ok: true,
        json: async () => ({
          id: "new1",
          name: "doc.md",
          mimeType: "text/markdown",
          modifiedTime: "2026-01-01T01:00:00.000Z",
        }),
      };
    });
    try {
      const created = await createDriveFile("tok", {
        name: "doc.md",
        content: "# X",
        parentId: "folder1",
      });
      assert.equal(created.id, "new1");
      assert.equal(created.modifiedTime, "2026-01-01T00:00:00.000Z");
      assert.match(calls[0].url, /uploadType=multipart/);
      assert.equal(calls[0].method, "POST");

      const updated = await updateDriveFile("tok", "new1", {
        name: "doc.md",
        content: "# Y",
      });
      assert.equal(updated.id, "new1");
      assert.equal(updated.modifiedTime, "2026-01-01T01:00:00.000Z");
      assert.equal(calls[1].method, "PATCH");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("lists only the markdown-editor folder contents", async () => {
    const original = globalThis.fetch;
    const originalStorage = globalThis.localStorage;
    const store = new Map([["md-editor:driveFolderId", "folder1"]]);
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    globalThis.fetch = mock.fn(async (url) => {
      const href = String(url);
      if (href.includes("/files/folder1?")) {
        return {
          ok: true,
          json: async () => ({
            id: "folder1",
            mimeType: "application/vnd.google-apps.folder",
            trashed: false,
          }),
        };
      }
      if (href.includes("/files?") && href.includes("q=")) {
        const q = decodeURIComponent(new URL(href).searchParams.get("q") || "");
        assert.match(q, /'folder1' in parents and trashed=false/);
        assert.doesNotMatch(q, /mimeType=/);
        return {
          ok: true,
          json: async () => ({
            files: [
              { id: "a", name: "notes.md", mimeType: "text/markdown" },
              {
                id: "d",
                name: "sub",
                mimeType: "application/vnd.google-apps.folder",
              },
              { id: "b", name: "skip.png", mimeType: "image/png" },
            ],
          }),
        };
      }
      return { ok: false, status: 500, text: async () => href };
    });
    try {
      const { folderId, entries } = await listDriveAppFolder("tok");
      assert.equal(folderId, "folder1");
      assert.equal(entries.length, 2);
      assert.equal(entries[0].kind, "directory");
      assert.equal(entries[0].name, "sub");
      assert.equal(entries[1].id, "a");
    } finally {
      globalThis.fetch = original;
      globalThis.localStorage = originalStorage;
    }
  });

  it("lists children of a nested Drive folder", async () => {
    const original = globalThis.fetch;
    const originalStorage = globalThis.localStorage;
    const store = new Map([["md-editor:driveFolderId", "root1"]]);
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    globalThis.fetch = mock.fn(async (url) => {
      const href = String(url);
      if (href.includes("/files/root1?")) {
        return {
          ok: true,
          json: async () => ({
            id: "root1",
            mimeType: "application/vnd.google-apps.folder",
            trashed: false,
          }),
        };
      }
      if (href.includes("/files?") && href.includes("q=")) {
        const q = decodeURIComponent(new URL(href).searchParams.get("q") || "");
        assert.match(q, /'sub1' in parents and trashed=false/);
        return {
          ok: true,
          json: async () => ({
            files: [
              { id: "nested", name: "deep.md", mimeType: "text/markdown" },
            ],
          }),
        };
      }
      return { ok: false, status: 500, text: async () => href };
    });
    try {
      const { folderId, entries } = await listDriveFolderChildren(
        "tok",
        "sub1",
      );
      assert.equal(folderId, "sub1");
      assert.equal(entries.length, 1);
      assert.equal(entries[0].name, "deep.md");
    } finally {
      globalThis.fetch = original;
      globalThis.localStorage = originalStorage;
    }
  });

  it("creates a Drive subfolder under a parent", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = mock.fn(async (_url, init) => {
      assert.equal(init.method, "POST");
      const body = JSON.parse(String(init.body));
      assert.equal(body.name, "chapters");
      assert.equal(body.mimeType, "application/vnd.google-apps.folder");
      assert.deepEqual(body.parents, ["parent1"]);
      return {
        ok: true,
        json: async () => ({ id: "child1", name: "chapters" }),
      };
    });
    try {
      const id = await createDriveFolder("tok", "chapters", "parent1");
      assert.equal(id, "child1");
    } finally {
      globalThis.fetch = original;
    }
  });

  it("renames and trashes Drive items", async () => {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = mock.fn(async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body });
      if (String(init.body).includes('"name"')) {
        return {
          ok: true,
          json: async () => ({
            id: "f1",
            name: "renamed.md",
            mimeType: "text/markdown",
          }),
        };
      }
      return { ok: true, json: async () => ({ id: "f1", trashed: true }) };
    });
    try {
      const renamed = await renameDriveItem("tok", "f1", "renamed.md");
      assert.equal(renamed.name, "renamed.md");
      assert.equal(calls[0].method, "PATCH");
      assert.match(calls[0].url, /files\/f1/);

      await trashDriveItem("tok", "f1");
      assert.equal(calls[1].method, "PATCH");
      assert.match(String(calls[1].body), /"trashed":\s*true/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("moves Drive items between parents", async () => {
    const original = globalThis.fetch;
    const calls = [];
    globalThis.fetch = mock.fn(async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: init.body });
      return {
        ok: true,
        json: async () => ({
          id: "f1",
          name: "note.md",
          mimeType: "text/markdown",
        }),
      };
    });
    try {
      const moved = await moveDriveItem("tok", "f1", "parent-a", "parent-b");
      assert.equal(moved.id, "f1");
      assert.equal(calls[0].method, "PATCH");
      assert.match(calls[0].url, /addParents=parent-b/);
      assert.match(calls[0].url, /removeParents=parent-a/);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("ensures a markdown-editor folder before create when parentId is omitted", async () => {
    const original = globalThis.fetch;
    const originalStorage = globalThis.localStorage;
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    globalThis.fetch = mock.fn(async (url, init) => {
      const href = String(url);
      if (href.includes("/files/folder-new?") && href.includes("fields=")) {
        return {
          ok: true,
          json: async () => ({
            id: "folder-new",
            mimeType: "application/vnd.google-apps.folder",
            trashed: false,
          }),
        };
      }
      if (href.includes("/files?") && href.includes("q=")) {
        return { ok: true, json: async () => ({ files: [] }) };
      }
      if (
        init?.method === "POST" &&
        href.includes("/drive/v3/files") &&
        !href.includes("uploadType")
      ) {
        return {
          ok: true,
          json: async () => ({ id: "folder-new", name: "markdown-editor" }),
        };
      }
      if (href.includes("uploadType=multipart")) {
        assert.match(String(init.body), /"parents":\["folder-new"\]/);
        return {
          ok: true,
          json: async () => ({
            id: "file1",
            name: "doc.md",
            mimeType: "text/markdown",
          }),
        };
      }
      return { ok: false, status: 500, text: async () => `unexpected ${href}` };
    });
    try {
      const folderId = await ensureDriveAppFolder("tok");
      assert.equal(folderId, "folder-new");
      const created = await createDriveFile("tok", {
        name: "doc.md",
        content: "# X",
      });
      assert.equal(created.id, "file1");
    } finally {
      globalThis.fetch = original;
      globalThis.localStorage = originalStorage;
    }
  });
});
