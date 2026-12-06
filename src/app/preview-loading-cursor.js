/**
 * Chrome does not paint a cursor change until the window `load` event.
 * A slow first render of the default document blocks that event, then hides
 * the busy-cursor layer, so the cursor never appears.
 *
 * Wait until the task after `load` (the cursor has been painted) before a
 * blocking parse. Resolving inside the load handler is too early: Chrome
 * applies the cursor for that event after the handler returns.
 *
 * @param {Document} [doc]
 * @param {Pick<Window, "setTimeout" | "addEventListener"> & {
 *   performance?: { mark?: (name: string) => void };
 * }} [view]
 * @returns {Promise<void>}
 */
export function afterCursorPaint(doc = document, view = window) {
  if (doc.readyState === "complete") return Promise.resolve();
  // Marks let e2e measure how long the first parse waits for the rest of load.
  view.performance?.mark?.("md-cursor-paint-wait-start");
  return new Promise((resolve) => {
    const finish = () => {
      view.setTimeout(() => {
        view.performance?.mark?.("md-cursor-paint-wait-end");
        resolve();
      }, 0);
    };
    if (doc.readyState === "complete") {
      finish();
      return;
    }
    view.addEventListener("load", finish, { once: true });
  });
}
