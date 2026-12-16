import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { deleteDB, openDB } from "idb";
import { DB_NAME, DB_VERSION, STORE_NAMES } from "./dbConstants.js";

test("database creation is diagnosed when a previous rescue snapshot survives; existing data is not cleared", async () => {
  const values = new Map([["toolstack.proveit.v1.rescueSnapshot", '{"type":"PROVEIT_RESCUE_SNAPSHOT","caseCount":10}']]);
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const module = await import("./db.js");
  const db = await module.dbPromise;
  try {
    assert.equal(db.version, DB_VERSION);
    assert.deepEqual(Array.from(db.objectStoreNames).sort(), Object.values(STORE_NAMES).sort());
    assert.equal(module.getDbLifecycleDiagnostics().upgrade.oldVersion, 0);
    assert.equal(module.getDbLifecycleDiagnostics().upgrade.rescueSnapshotPresent, true);
    assert.ok(module.getDbLifecycleDiagnostics().openedAt);
    await db.put(STORE_NAMES.cases, { id: "synthetic-case" });
    await db.put(STORE_NAMES.images, { id: "synthetic-attachment", caseId: "synthetic-case" });
    const reopened = await openDB(DB_NAME, DB_VERSION);
    try {
      assert.equal(await reopened.count(STORE_NAMES.cases), 1);
      assert.equal(await reopened.count(STORE_NAMES.images), 1);
      assert.equal(values.get("toolstack.proveit.v1.rescueSnapshot"), '{"type":"PROVEIT_RESCUE_SNAPSHOT","caseCount":10}');
    } finally { reopened.close(); }
  } finally { db.close(); await deleteDB(DB_NAME); }
});
