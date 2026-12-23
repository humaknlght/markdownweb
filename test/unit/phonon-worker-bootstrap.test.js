import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { phononWorkerBootstrapSource } from "../../src/app/speech/phonon-bootstrap.js";

describe("phononWorkerBootstrapSource", () => {
  it("emits a module import of the absolute vendor worker URL", () => {
    const href = "https://127.0.0.1:3456/vendor/phonon-tts/worker.js";
    assert.equal(
      phononWorkerBootstrapSource(href),
      `import ${JSON.stringify(href)};\n`,
    );
  });
});
