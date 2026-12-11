import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  detectEditableExtension,
  ensureEditableExtension,
  isEditableFileName,
  moveEntry,
  resolveFilePath,
  revisionStampChanged,
  suggestedUntitledName,
} from "../../src/lib/fs.js";
import { isFsPathWithin } from "../../src/markdown/markdown-utils.js";

describe("fs helpers", () => {
  it("recognizes editable file names", () => {
    for (const name of [
      "readme.md",
      "doc.markdown",
      "notes.mkdn",
      "page.mkdown",
      "wiki.mdwn",
      "legacy.mkd",
      "notes.txt",
      "index.html",
      "x.HTM",
      "data.json",
    ]) {
      assert.equal(isEditableFileName(name), true, name);
    }
    assert.equal(isEditableFileName("image.png"), false);
    assert.equal(isEditableFileName("noext"), false);
  });

  it("detects extension from content", () => {
    assert.equal(detectEditableExtension(""), "md");
    assert.equal(detectEditableExtension("# Hello"), "md");
    assert.equal(detectEditableExtension("<!DOCTYPE html>\n<html>"), "html");
    assert.equal(detectEditableExtension("<html lang='en'>"), "html");
    assert.equal(detectEditableExtension("Just plain prose no markup"), "txt");
    assert.equal(detectEditableExtension("**bold** and [link](url)"), "md");
    assert.equal(detectEditableExtension('{"a": 1}'), "json");
    assert.equal(detectEditableExtension("[\n  1,\n  2\n]\n"), "json");
  });

  it("ignores leading HTML comments when detecting html documents", () => {
    assert.equal(
      detectEditableExtension("<!-- note -->\n<!DOCTYPE html>"),
      "html",
    );
    assert.equal(
      detectEditableExtension("<!-- a --><!-- b -->\n<html>"),
      "html",
    );
    // Unclosed leading comment: do not sniff the body as the document root.
    assert.equal(detectEditableExtension("<!--\n<!DOCTYPE html>"), "md");
  });

  it("ensures an editable extension", () => {
    assert.equal(ensureEditableExtension(""), "untitled.md");
    assert.equal(ensureEditableExtension("doc"), "doc.md");
    assert.equal(ensureEditableExtension("page.md"), "page.md");
    assert.equal(
      ensureEditableExtension("page", "<!DOCTYPE html>"),
      "page.html",
    );
  });

  it("suggests untitled names", () => {
    assert.equal(suggestedUntitledName("# Hello"), "untitled.md");
    assert.equal(suggestedUntitledName(""), "untitled.md");
  });

  it("resolveFilePath rejects traversal and dot segments", async () => {
    const root = {
      getDirectoryHandle: async () => {
        throw new Error("should not traverse");
      },
      getFileHandle: async () => {
        throw new Error("should not open");
      },
    };
    assert.equal(
      await resolveFilePath(/** @type {any} */ (root), "../secret.md"),
      null,
    );
    assert.equal(
      await resolveFilePath(/** @type {any} */ (root), "a/../b.md"),
      null,
    );
    assert.equal(
      await resolveFilePath(/** @type {any} */ (root), "a/./b.md"),
      null,
    );
    assert.equal(await resolveFilePath(/** @type {any} */ (root), ".."), null);
    assert.equal(await resolveFilePath(/** @type {any} */ (root), ""), null);
  });

  it("resolveFilePath walks safe segments", async () => {
    /** @type {string[]} */
    const dirs = [];
    const root = {
      getDirectoryHandle: async (name) => {
        dirs.push(name);
        return root;
      },
      getFileHandle: async (name) => ({ kind: "file", name }),
    };
    const file = await resolveFilePath(
      /** @type {any} */ (root),
      "docs/notes.md",
    );
    assert.deepEqual(dirs, ["docs"]);
    assert.equal(file?.name, "notes.md");
  });

  it("revisionStampChanged detects mismatches and ignores empty stamps", () => {
    assert.equal(revisionStampChanged(null, "1"), false);
    assert.equal(revisionStampChanged("", "1"), false);
    assert.equal(revisionStampChanged("1", null), false);
    assert.equal(revisionStampChanged("1", ""), false);
    assert.equal(revisionStampChanged("1", "1"), false);
    assert.equal(revisionStampChanged("1", "2"), true);
    assert.equal(revisionStampChanged(100, "100"), false);
    assert.equal(revisionStampChanged(100, "101"), true);
  });

  it("isFsPathWithin treats root as ancestor of every path", () => {
    assert.equal(isFsPathWithin("", ""), true);
    assert.equal(isFsPathWithin("a.md", ""), true);
    assert.equal(isFsPathWithin("docs/a.md", "docs"), true);
    assert.equal(isFsPathWithin("docs", "docs"), true);
    assert.equal(isFsPathWithin("docs-old/a.md", "docs"), false);
    assert.equal(isFsPathWithin("docs", "docs/nested"), false);
  });

  it("moveEntry uses handle.move when available", async () => {
    const calls = [];
    const handle = {
      kind: "file",
      name: "note.md",
      move: async (...args) => {
        calls.push(args);
        handle.name = args.length > 1 ? args[1] : args[0]?.name || args[0];
      },
    };
    const from = { name: "from" };
    const to = { name: "to" };

    await moveEntry(/** @type {any} */ (handle), from, from, "renamed.md");
    assert.deepEqual(calls, [["renamed.md"]]);

    calls.length = 0;
    handle.name = "renamed.md";
    await moveEntry(/** @type {any} */ (handle), from, to);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], to);

    calls.length = 0;
    await moveEntry(/** @type {any} */ (handle), from, to, "other.md");
    assert.deepEqual(calls, [[to, "other.md"]]);
  });

  it("moveEntry falls back to copy+delete for files without move()", async () => {
    const removed = [];
    const created = [];
    const from = {
      removeEntry: async (name) => {
        removed.push(name);
      },
    };
    const to = {
      getFileHandle: async (name, opts) => {
        created.push({ name, opts });
        return {
          kind: "file",
          name,
          createWritable: async () => ({
            write: async () => {},
            close: async () => {},
          }),
        };
      },
    };
    const handle = {
      kind: "file",
      name: "note.md",
      getFile: async () => ({
        text: async () => "# hi",
        lastModified: 1,
      }),
    };

    const result = await moveEntry(
      /** @type {any} */ (handle),
      /** @type {any} */ (from),
      /** @type {any} */ (to),
    );
    assert.equal(result.name, "note.md");
    assert.deepEqual(created, [{ name: "note.md", opts: { create: true } }]);
    assert.deepEqual(removed, ["note.md"]);
  });
});
