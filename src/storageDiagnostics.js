import { localStorage } from "./platform/runtime.js";
import { readBrowserDatabaseDiagnostics } from "./platform/runtime.js";
import { DB_NAME, DB_VERSION, STORE_NAMES } from "./dbConstants.js";
import { readRescueSnapshotSummary } from "./rescueSnapshot.js";

export const QUICK_CAPTURE_STORAGE_KEY = "toolstack.proveit.v1.captures";
export const CASE_FOLDERS_STORAGE_KEY = "toolstack.proveit.v1.folders";

function countQuickCaptures() {
  try {
    const saved = localStorage.getItem(QUICK_CAPTURE_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function countCaseFolders() {
  try {
    const saved = localStorage.getItem(CASE_FOLDERS_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export function getLocalStorageDiagnostics() {
  const rescueSummary = readRescueSnapshotSummary();

  return {
    quickCaptureCount: countQuickCaptures(),
    folderCount: countCaseFolders(),
    rescueSnapshotExists: rescueSummary.exists,
    rescueSnapshotTimestamp: rescueSummary.timestamp,
    rescueSnapshotCaseCount: rescueSummary.caseCount,
    rescueSnapshotFolderCount: rescueSummary.folderCount,
    rescueSnapshotImageCount: rescueSummary.imageCount,
  };
}

export async function getBrowserStorageInfo(storage = globalThis.navigator?.storage) {
  const info = { persistent: null, usageBytes: null, quotaBytes: null, canRequestPersistence: typeof storage?.persist === "function" };
  try { if (typeof storage?.persisted === "function") info.persistent = await storage.persisted(); } catch { /* unavailable */ }
  try {
    if (typeof storage?.estimate === "function") {
      const estimate = await storage.estimate();
      if (Number.isFinite(estimate?.usage)) info.usageBytes = estimate.usage;
      if (Number.isFinite(estimate?.quota)) info.quotaBytes = estimate.quota;
    }
  } catch { /* unavailable */ }
  return info;
}

export async function getStorageDiagnostics({ includeBrowserInfo = false } = {}) {
  const { db, getDbLifecycleDiagnostics } = await readBrowserDatabaseDiagnostics();
  const recordCounts = {};

  for (const storeName of Object.values(STORE_NAMES)) {
    recordCounts[storeName] = db.objectStoreNames.contains(storeName)
      ? await db.count(storeName)
      : null;
  }
  return {
    dbName: DB_NAME,
    dbVersion: db.version ?? DB_VERSION,
    observedAt: new Date().toISOString(),
    origin: globalThis.location?.origin || "",
    databaseLifecycle: getDbLifecycleDiagnostics(),
    ...(includeBrowserInfo ? { browserStorage: await getBrowserStorageInfo() } : {}),
    objectStoreNames: Array.from(db.objectStoreNames),
    recordCounts,
    localStorage: getLocalStorageDiagnostics(),
  };
}

// Never include attachment names, case titles, IDs, records, PIN data or
// rescue payloads in the shareable diagnostics report.
export function buildShareableStorageDiagnostics(diagnostics, backupMeta) {
  // Explicit top-level allowlist avoids accidentally sharing the private
  // attachment inventory or other internal recovery objects.
  const allowed = ["dbName", "dbVersion", "observedAt", "origin", "databaseLifecycle", "browserStorage", "objectStoreNames", "recordCounts", "localStorage", "error"];
  const safe = Object.fromEntries(allowed.filter(key => Object.hasOwn(diagnostics || {}, key)).map(key => [key, diagnostics[key]]));
  const inventory = diagnostics?.attachmentInventory;
  const inventoryFields = ["caseCount", "quickCaptureCount", "quickCapturesAvailable", "expectedReferences", "availableReferences", "missingReferences", "missingUniqueBinaries", "missingStorageIds", "uniqueReferencedBinaries", "storedBinaryKeys"];
  return {
    ...safe,
    ...(inventory ? { attachmentInventory: Object.fromEntries(inventoryFields.filter(key => Number.isSafeInteger(inventory[key]) || typeof inventory[key] === "boolean" || inventory[key] === null).map(key => [key, inventory[key]])) } : {}),
    lastBackup: backupMeta ? {
      timestamp: backupMeta.timestamp ?? null,
      caseCount: backupMeta.caseCount ?? null,
      complete: backupMeta.complete ?? null,
      empty: backupMeta.empty === true,
      binaryData: {
        expected: backupMeta.binaryData?.expected ?? null,
        included: backupMeta.binaryData?.included ?? null,
        missing: backupMeta.binaryData?.missing ?? null,
        failed: backupMeta.binaryData?.failed ?? null,
      },
    } : null,
  };
}
