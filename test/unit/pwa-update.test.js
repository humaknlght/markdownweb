import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  planUpdateReload,
  resolveWaitingServiceWorker,
} from "../../src/app/pwa-update.js";

describe("resolveWaitingServiceWorker", () => {
  it("uses a still-installed worker so Reload can post SKIP_WAITING", () => {
    const worker = { state: "installed" };
    assert.equal(resolveWaitingServiceWorker(worker, null), worker);
  });

  it("falls back to registration.waiting when the captured worker already activated", () => {
    const waiting = { state: "installed" };
    assert.equal(
      resolveWaitingServiceWorker({ state: "activated" }, waiting),
      waiting,
    );
  });

  it("returns null when nothing is waiting (Reload must location.reload)", () => {
    assert.equal(
      resolveWaitingServiceWorker({ state: "activated" }, null),
      null,
    );
    assert.equal(resolveWaitingServiceWorker(null, null), null);
  });
});

describe("planUpdateReload", () => {
  it("asks for SKIP_WAITING while a worker is still installed", () => {
    const waiting = { state: "installed" };
    assert.deepEqual(planUpdateReload(waiting, null), {
      mode: "skip-waiting",
      waiting,
    });
  });

  it("reloads when install already activated the waiting worker", () => {
    assert.deepEqual(planUpdateReload({ state: "activated" }, null), {
      mode: "reload",
    });
    assert.deepEqual(planUpdateReload({ state: "redundant" }, null), {
      mode: "reload",
    });
  });
});
