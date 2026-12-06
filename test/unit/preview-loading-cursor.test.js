import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { afterCursorPaint } from "../../src/app/preview-loading-cursor.js";

describe("preview loading cursor", () => {
  it("resolves immediately once the document has loaded", async () => {
    let timed = false;
    /** @type {Document} */
    const doc = /** @type {Document} */ ({ readyState: "complete" });
    const view = {
      setTimeout() {
        timed = true;
        return 0;
      },
      addEventListener() {
        throw new Error("load listener is not needed after load");
      },
    };
    await afterCursorPaint(doc, view);
    assert.equal(timed, false);
  });

  it("resolves on the task after load, not inside the load handler", async () => {
    let readyState = "loading";
    /** @type {((event: Event) => void) | null} */
    let onLoad = null;
    /** @type {Array<() => void>} */
    const timers = [];
    /** @type {Document} */
    const doc = /** @type {Document} */ ({
      get readyState() {
        return readyState;
      },
    });
    const view = {
      setTimeout(fn) {
        timers.push(fn);
        return timers.length;
      },
      addEventListener(type, fn) {
        assert.equal(type, "load");
        onLoad = fn;
      },
    };

    let settled = false;
    const pending = afterCursorPaint(doc, view).then(() => {
      settled = true;
    });
    assert.equal(settled, false);
    assert.equal(timers.length, 0);
    assert.equal(typeof onLoad, "function");

    readyState = "complete";
    onLoad?.(/** @type {Event} */ ({}));
    assert.equal(
      settled,
      false,
      "cursor paint is not visible until the load handler returns",
    );
    assert.equal(timers.length, 1);

    timers[0]();
    await pending;
    assert.equal(settled, true);
  });

  it("waits for that paint before the first blocking preview parse", () => {
    const src = readFileSync(
      new URL("../../src/app/render-markdown.js", import.meta.url),
      "utf8",
    );
    const waitAt = src.indexOf("await afterCursorPaint()");
    const parseAt = src.indexOf("paintMarkdown(source, gen)");
    assert.ok(waitAt > 0, "eager reload must wait for the cursor paint");
    assert.ok(parseAt > waitAt, "blocking parse must run after the wait");
  });
});
