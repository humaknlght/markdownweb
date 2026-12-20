import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  handleLocalFsRequest,
  isSafeFsName,
  parseLocalFsQuery,
  pathHasSuffix,
  resolveLocalFsPath,
  revealInOsFileManager,
} from "../../scripts/local-fs.mjs";

describe("local-fs helpers", () => {
  it("rejects unsafe path names", () => {
    assert.equal(isSafeFsName("notes.md"), true);
    assert.equal(isSafeFsName(".."), false);
    assert.equal(isSafeFsName("a/b"), false);
    assert.equal(parseLocalFsQuery(null), null);
    assert.equal(
      parseLocalFsQuery({
        rootName: "notes",
        relativePath: "../secret.md",
        kind: "file",
        name: "secret.md",
      }),
      null,
    );
  });

  it("matches a path suffix case-insensitively on macOS and Windows", () => {
    const sample = path.join("/tmp", "Notes", "docs", "todo.md");
    assert.equal(pathHasSuffix(sample, ["Notes", "docs", "todo.md"]), true);
    assert.equal(pathHasSuffix(sample, ["other", "todo.md"]), false);
  });

  it("resolves a unique file under the provided search roots", async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), "md-local-fs-"));
    const rootName = `notes-${Date.now()}`;
    const root = path.join(parent, rootName);
    const rel = path.join("docs", "todo.md");
    const abs = path.join(root, rel);
    const body = "# unique local fs fixture\n";
    try {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, body);
      const sha256 = createHash("sha256").update(body).digest("hex");
      const result = await resolveLocalFsPath(
        {
          rootName,
          relativePath: "docs/todo.md",
          kind: "file",
          name: "todo.md",
          size: Buffer.byteLength(body),
          sha256,
        },
        { searchRoots: [parent] },
      );
      assert.equal("path" in result, true);
      if ("path" in result) assert.equal(result.path, abs);
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
  });

  it("accepts HTTP/2 :authority as the request host", async () => {
    /** @type {{ status: number, body: string }} */
    const res = {
      status: 0,
      body: "",
      writeHead(status) {
        this.status = status;
      },
      end(data) {
        this.body = String(data || "");
      },
    };
    const handled = await handleLocalFsRequest(
      {
        method: "GET",
        url: "/__local-fs",
        headers: {
          ":authority": "127.0.0.1:3461",
          origin: "https://127.0.0.1:3461",
          "x-md-local-fs": "1",
        },
      },
      res,
    );
    assert.equal(handled, true);
    assert.equal(res.status, 200);
    assert.match(res.body, /"ok":true/);
  });

  it("reveals with the platform file manager command", async () => {
    /** @type {string[][]} */
    const calls = [];
    await revealInOsFileManager("/tmp/notes/todo.md", {
      execFileAsync: async (cmd, args) => {
        calls.push([cmd, ...args]);
        return { stdout: "", stderr: "" };
      },
    });
    assert.equal(calls.length, 1);
    if (process.platform === "darwin") {
      assert.deepEqual(calls[0], [
        "open",
        "-R",
        path.resolve("/tmp/notes/todo.md"),
      ]);
    } else if (process.platform === "win32") {
      assert.equal(calls[0][0], "explorer.exe");
    } else {
      assert.ok(
        calls[0][0] === "dbus-send" || calls[0][0] === "xdg-open",
        calls[0][0],
      );
    }
  });
});
