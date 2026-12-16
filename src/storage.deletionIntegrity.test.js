import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { openDB, deleteDB } from "idb";
import { deleteCaseFromDb, saveCaseToDb } from "./storage.js";

let next = 0;
const att = (id) => ({ id: `att-${id}`, storage: { imageId: id } });
async function withDb(fn) {
  const name = `proveit-delete-integrity-${++next}`;
  const db = await openDB(name, 2, {
    upgrade(database) {
      database.createObjectStore("cases", { keyPath: "id" });
      database.createObjectStore("evidence", { keyPath: "id" }).createIndex("caseId", "caseId");
      database.createObjectStore("images", { keyPath: "id" }).createIndex("evidenceId", "evidenceId");
    },
  });
  const old = globalThis.localStorage;
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  try { await fn(db, values); }
  finally { globalThis.localStorage = old; db.close(); await deleteDB(name); }
}

test("deleting legacy owner preserves a binary still referenced by another case and deletes unique originals", async () => withDb(async (db) => {
  await db.put("cases", { id: "first" });
  await db.put("cases", { id: "second", documents: [{ id: "doc", attachments: [att("shared")] }] });
  await db.put("evidence", { id: "legacy", caseId: "first" });
  await db.put("images", { id: "shared", evidenceId: "legacy", dataUrl: "original" });
  await db.put("images", { id: "unique", evidenceId: "legacy" });
  await deleteCaseFromDb(db, "first");
  assert.equal(await db.get("cases", "first"), undefined);
  assert.equal(await db.get("evidence", "legacy"), undefined);
  assert.equal((await db.get("images", "shared")).dataUrl, "original");
  assert.equal(await db.get("images", "unique"), undefined);
}));

test("ordinary case saves also preserve legacy-owned binaries and persisted quick captures", async () => withDb(async (db, values) => {
  const initial = { id: "first", revision: 1, evidence: [{ id: "record", attachments: [att("legacy"), att("capture"), att("unique")] }] };
  await db.put("cases", initial);
  await db.put("evidence", { id: "legacy-owner", caseId: "second" });
  await db.put("images", { id: "legacy", evidenceId: "legacy-owner" });
  await db.put("images", { id: "capture" });
  await db.put("images", { id: "unique" });
  values.set("toolstack.proveit.v1.captures", JSON.stringify([{ id: "capture", attachments: [att("capture")] }]));
  await saveCaseToDb(db, { ...initial, evidence: [{ id: "record", attachments: [] }] });
  assert.ok(await db.get("images", "legacy"));
  assert.ok(await db.get("images", "capture"));
  assert.equal(await db.get("images", "unique"), undefined);
}));

test("case deletion failure rolls back the case, legacy row and image deletions", async () => withDb(async (db) => {
  await db.put("cases", { id: "first" });
  await db.put("evidence", { id: "legacy", caseId: "first" });
  await db.put("images", { id: "unique", evidenceId: "legacy" });
  const failing = {
    transaction(...args) {
      const tx = db.transaction(...args);
      return {
        objectStore(name) {
          const store = tx.objectStore(name);
          if (name !== "images") return store;
          return new Proxy(store, { get(target, prop, receiver) {
            if (prop === "delete") return async () => { throw new Error("simulated failure"); };
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          } });
        },
        abort: () => tx.abort(),
        get done() { return tx.done; },
      };
    },
  };
  await assert.rejects(deleteCaseFromDb(failing, "first"), /simulated failure/);
  assert.ok(await db.get("cases", "first"));
  assert.ok(await db.get("evidence", "legacy"));
  assert.ok(await db.get("images", "unique"));
}));
