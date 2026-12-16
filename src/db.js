import { openDB } from "idb";
import { DB_NAME, DB_VERSION, STORE_NAMES } from "./dbConstants.js";

// Diagnostic metadata only; never clear, recreate, or migrate an existing store
// in response to a read failure. An oldVersion of zero identifies an initial
// database creation, which is unexpected when a rescue snapshot survives.
const lifecycle = { openedAt: null, upgrade: null, blockedAt: null, terminatedAt: null, versionChangeAt: null };
export function getDbLifecycleDiagnostics() {
  return { ...lifecycle, upgrade: lifecycle.upgrade ? { ...lifecycle.upgrade } : null };
}

export const dbPromise = openDB(DB_NAME, DB_VERSION, {
  upgrade(db, oldVersion, newVersion, transaction) {
    let rescueSnapshotPresent = null;
    try {
      rescueSnapshotPresent = globalThis.localStorage?.getItem("toolstack.proveit.v1.rescueSnapshot") != null;
    } catch { /* diagnostic access may be restricted */ }
    lifecycle.upgrade = { oldVersion, newVersion, rescueSnapshotPresent, observedAt: new Date().toISOString() };
    if (!db.objectStoreNames.contains(STORE_NAMES.cases)) {
      db.createObjectStore(STORE_NAMES.cases, { keyPath: "id" });
    }

    let evidenceStore;
    if (!db.objectStoreNames.contains(STORE_NAMES.evidence)) {
      evidenceStore = db.createObjectStore(STORE_NAMES.evidence, { keyPath: "id" });
    } else {
      evidenceStore = transaction.objectStore(STORE_NAMES.evidence);
    }

    if (!evidenceStore.indexNames.contains("caseId")) {
      evidenceStore.createIndex("caseId", "caseId");
    }

    let imageStore;
    if (!db.objectStoreNames.contains(STORE_NAMES.images)) {
      imageStore = db.createObjectStore(STORE_NAMES.images, { keyPath: "id" });
    } else {
      imageStore = transaction.objectStore(STORE_NAMES.images);
    }

    if (!imageStore.indexNames.contains("caseId")) {
      imageStore.createIndex("caseId", "caseId");
    }

    if (!imageStore.indexNames.contains("evidenceId")) {
      imageStore.createIndex("evidenceId", "evidenceId");
    }
  },
  blocked() { lifecycle.blockedAt = new Date().toISOString(); },
  blocking() { lifecycle.versionChangeAt = new Date().toISOString(); },
  terminated() { lifecycle.terminatedAt = new Date().toISOString(); },
}).then((db) => {
  lifecycle.openedAt = new Date().toISOString();
  return db;
});
