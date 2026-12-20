import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isAbsoluteOsPath, joinOsPath } from "../../src/lib/os-path.js";

describe("os path helpers", () => {
  it("recognizes absolute POSIX, Windows, and UNC paths", () => {
    assert.equal(isAbsoluteOsPath("/Users/perree/notes"), true);
    assert.equal(isAbsoluteOsPath("C:\\Users\\perree\\notes"), true);
    assert.equal(isAbsoluteOsPath("\\\\server\\share\\notes"), true);
    assert.equal(isAbsoluteOsPath("notes/todo.md"), false);
    assert.equal(isAbsoluteOsPath(""), false);
  });

  it("joins a remembered folder root with a tree-relative path", () => {
    assert.equal(
      joinOsPath("/Users/perree/notes", "docs/todo.md"),
      "/Users/perree/notes/docs/todo.md",
    );
    assert.equal(
      joinOsPath("C:\\Users\\perree\\notes\\", "docs/todo.md"),
      "C:\\Users\\perree\\notes\\docs\\todo.md",
    );
  });
});
