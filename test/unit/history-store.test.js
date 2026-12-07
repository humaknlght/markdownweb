import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import "fake-indexeddb/auto";
import {
  clearHistoryBodies,
  commitHistoryBodies,
  getDraft,
  getHistoryIndex,
  getRev,
  getTip,
  isHistoryIdbAvailable,
  moveDraft,
  revKey,
  setDraft,
  setRev,
  setTip,
} from "../../src/lib/history-store.js";

describe("history-store", () => {
  beforeEach(async () => {
    await clearHistoryBodies();
    // also wipe drafts by overwriting with empty via setDraft then clear
  });

  it("reports IndexedDB availability under fake-indexeddb", () => {
    assert.equal(isHistoryIdbAvailable(), true);
  });

  it("builds rev keys", () => {
    assert.equal(revKey("abc"), "rev:abc");
  });

  it("round-trips drafts by doc key", async () => {
    assert.equal(await setDraft("hello", "doc1"), true);
    const draft = await getDraft("doc1");
    assert.equal(draft.content, "hello");
    assert.equal(draft.docKey, "doc1");
    assert.equal(await getDraft("missing"), null);
  });

  it("drops the legacy single-draft key when writing drafts", async () => {
    /** @param {(store: IDBObjectStore) => IDBRequest} op */
    const kv = async (mode, op) => {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("md-editor-history", 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const req = op(db.transaction("kv", mode).objectStore("kv"));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      } finally {
        db.close();
      }
    };
    await setDraft("seed", "doc1");
    await kv("readwrite", (store) => store.put({ content: "legacy" }, "draft"));
    assert.equal(await setDraft("next", "doc1"), true);
    assert.equal(
      await kv("readonly", (store) => store.get("draft")),
      undefined,
    );
    assert.equal((await getDraft("doc1")).content, "next");
  });

  it("moves a draft between keys", async () => {
    await setDraft("x", "old");
    assert.equal(await moveDraft("old", "new"), true);
    assert.equal((await getDraft("new")).content, "x");
    assert.equal(await getDraft("old"), null);
  });

  it("round-trips tip and revisions", async () => {
    assert.equal(await setTip(5, "tip-content"), true);
    assert.deepEqual(await getTip(), { generation: 5, content: "tip-content" });
    assert.equal(await setRev("id1", { patch: "p" }), true);
    assert.deepEqual(await getRev("id1"), { patch: "p" });
  });

  it("commits tip, index, and rev bodies atomically", async () => {
    const ok = await commitHistoryBodies({
      generation: 1,
      tipContent: "tip",
      revWrites: [{ id: "r1", body: { content: "full" } }],
      pruneIds: [],
      indexEntries: [{ id: "r1" }],
    });
    assert.equal(ok, true);
    assert.deepEqual(await getTip(), { generation: 1, content: "tip" });
    assert.deepEqual(await getRev("r1"), { content: "full" });
    const index = await getHistoryIndex();
    assert.equal(index.generation, 1);
    assert.deepEqual(index.entries, [{ id: "r1" }]);
  });
});
