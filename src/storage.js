// ProveIt storage architecture
// - cases store is the single source of truth for all case records
// - images store is used only for attachment/file binary storage
// - evidence store is legacy/transitional and is not the canonical source
// - all live case updates must end in saveCase(updatedCase)

import { buildAttachmentInventory, collectEmbeddedCaseImageIds } from "./storage/attachmentInventory.js";
export { collectEmbeddedCaseImageIds } from "./storage/attachmentInventory.js";
import { STORE_NAMES } from "./dbConstants.js";
import { getCaseRevision, INITIAL_CASE_REVISION } from "./domain/caseRevision.js";
import { classifyReportLibrary, reportLibraryValuesEqual, validateReportLibraryIntegrity } from "./report/reportLibrary.js";
import { classifyIntelligenceLibrary, validateIntelligenceLibraryIntegrity } from "./caseIntelligence/intelligenceLibrary.js";

export const CORE_CASE_ARRAY_FIELDS = ["incidents", "evidence", "documents", "ledger", "strategy", "watchItems", "tasks", "goals"];
export const EMERGENCY_BACKUP_PREFIX = "toolstack.proveit.v1.emergencyBackup.";

export class CaseRevisionConflictError extends Error {
  constructor({ caseId, expectedRevision, actualRevision, operation }) {
    super(`Case save conflict: case ${caseId} is at revision ${actualRevision}, but this change was based on revision ${expectedRevision}. Refresh the case and try again.`);
    this.name = "CaseRevisionConflictError";
    this.code = "CASE_REVISION_CONFLICT";
    this.caseId = caseId;
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
    this.operation = operation;
  }
}

function prepareCommittedCase(existingCase, caseItem, options = {}) {
  const candidateCase = preserveExistingIntelligenceLibrary(existingCase, preserveExistingReportLibrary(existingCase, caseItem), options);
  const operation = options.operation || "saveCase";
  const expectedRevision = getCaseRevision(candidateCase);
  const actualRevision = getCaseRevision(existingCase);

  if (actualRevision != null && expectedRevision !== actualRevision) {
    throw new CaseRevisionConflictError({ caseId: candidateCase.id, expectedRevision, actualRevision, operation });
  }

  const beforeCounts = getCaseCoreCounts(existingCase);
  const afterCounts = getCaseCoreCounts(candidateCase);
  const suspiciousShrink = hasSuspiciousCoreArrayShrink(existingCase, candidateCase);
  logDestructiveOperation(operation, { caseId: candidateCase?.id || "", beforeCounts, afterCounts, suspiciousShrink, override: options.allowSuspiciousOverwrite === true });

  if (suspiciousShrink) {
    writeEmergencyBackupSnapshot({
      operation: `${operation}:${options.allowSuspiciousOverwrite === true ? "allowed" : "blocked"}-suspicious-overwrite`,
      cases: existingCase ? [existingCase] : [], caseId: candidateCase.id, beforeCounts, afterCounts,
    });
    if (options.allowSuspiciousOverwrite !== true) {
      const error = new Error("Blocked suspicious ProveIt case overwrite: incoming case would erase non-empty core data arrays.");
      console.warn("[ProveIt persistence] blocked suspicious case overwrite", { operation, caseId: caseItem.id, beforeCounts, afterCounts, stack: getStackTrace() });
      throw error;
    }
  }

  const previousImageIds = collectEmbeddedCaseImageIds(existingCase);
  const committedImageIds = collectEmbeddedCaseImageIds(candidateCase);
  return {
    committedCase: { ...candidateCase, revision: getCommittedCaseRevision(existingCase, candidateCase) },
    candidateImageIds: [...previousImageIds].filter((imageId) => !committedImageIds.has(imageId)),
  };
}

function hasReportLibrary(caseItem) {
  return Object.hasOwn(caseItem || {}, "reportLibrary");
}

function hasIntelligenceLibrary(caseItem) {
  return Object.hasOwn(caseItem || {}, "intelligenceLibrary");
}

function stableLibraryValue(value) {
  if (value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stableLibraryValue);
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableLibraryValue(value[key])]));
}

function intelligenceLibraryValuesEqual(left, right) {
  return JSON.stringify(stableLibraryValue(left)) === JSON.stringify(stableLibraryValue(right));
}

function preserveExistingReportLibrary(existingCase, caseItem) {
  if (!hasReportLibrary(existingCase) || hasReportLibrary(caseItem)) {
    assertReportLibraryCompatibility(existingCase, caseItem);
    return caseItem;
  }
  const preserved = { ...caseItem, reportLibrary: existingCase.reportLibrary };
  assertReportLibraryCompatibility(existingCase, preserved);
  return preserved;
}

function preserveExistingIntelligenceLibrary(existingCase, caseItem, options = {}) {
  if (!hasIntelligenceLibrary(existingCase) || hasIntelligenceLibrary(caseItem)) {
    assertIntelligenceLibraryCompatibility(existingCase, caseItem, options);
    return caseItem;
  }
  const preserved = { ...caseItem, intelligenceLibrary: existingCase.intelligenceLibrary };
  assertIntelligenceLibraryCompatibility(existingCase, preserved, options);
  return preserved;
}

function assertReportLibraryCompatibility(existingCase, candidateCase) {
  const existing = classifyReportLibrary(existingCase?.reportLibrary, { caseId: existingCase?.id || candidateCase?.id || "" });
  const candidate = classifyReportLibrary(candidateCase?.reportLibrary, { caseId: candidateCase?.id || existingCase?.id || "" });
  if (existing.kind === "unsupported" || existing.kind === "malformed") {
    if (!reportLibraryValuesEqual(existingCase?.reportLibrary, candidateCase?.reportLibrary)) {
      throw new Error("Unsupported or malformed report library cannot be changed until it is migrated.");
    }
  }
  if (candidate.kind === "unsupported" && !reportLibraryValuesEqual(existingCase?.reportLibrary, candidateCase?.reportLibrary)) {
    throw new Error("Unsupported report library cannot be introduced or changed.");
  }
}

function assertIntelligenceLibraryCompatibility(existingCase, candidateCase, options = {}) {
  const existing = classifyIntelligenceLibrary(existingCase?.intelligenceLibrary, { caseId: existingCase?.id || candidateCase?.id || "" });
  const candidate = classifyIntelligenceLibrary(candidateCase?.intelligenceLibrary, { caseId: candidateCase?.id || existingCase?.id || "" });
  const changed = !intelligenceLibraryValuesEqual(existingCase?.intelligenceLibrary, candidateCase?.intelligenceLibrary);
  if (existing.kind === "unsupported" || existing.kind === "malformed") {
    if (changed) {
      throw new Error("Unsupported or malformed intelligence library cannot be changed until it is migrated.");
    }
  }
  if (candidate.kind === "unsupported" && changed) {
    throw new Error("Unsupported intelligence library cannot be introduced or changed.");
  }
  if (candidate.kind === "supported" && changed && options.allowIntelligenceLibraryWrite !== true) {
    throw new Error("Intelligence library changes require a controlled write adapter.");
  }
}

async function validateCaseReportLibraryForWrite(caseItem) {
  if (!hasReportLibrary(caseItem)) return;
  const result = await validateReportLibraryIntegrity(caseItem.reportLibrary, { caseId: caseItem.id || "" });
  if (result.kind === "unsupported") return;
  if (!result.valid) throw new Error(`Case report library is invalid: ${result.errors.join(" ")}`);
}

async function validateCaseIntelligenceLibraryForWrite(caseItem, { allowUnsupported = false } = {}) {
  if (!hasIntelligenceLibrary(caseItem)) return;
  const result = await validateIntelligenceLibraryIntegrity(caseItem.intelligenceLibrary, { caseId: caseItem.id || "" });
  if (result.kind === "unsupported" && allowUnsupported) return;
  if (result.kind === "unsupported") throw new Error("Unsupported intelligence library cannot be introduced or written until it is migrated.");
  if (!result.valid) throw new Error(`Case intelligence library is invalid: ${result.errors.join(" ")}`);
}

async function validateExistingIntelligenceLibraryBeforeWrite(db, caseItem, options = {}) {
  if (!caseItem?.id || typeof db?.get !== "function") return;
  const existingCase = await db.get(STORE_NAMES.cases, caseItem.id);
  if (!existingCase) {
    assertIntelligenceLibraryCompatibility(null, caseItem, options);
    await validateCaseIntelligenceLibraryForWrite(caseItem);
    return;
  }
  const candidateCase = preserveExistingIntelligenceLibrary(existingCase, caseItem, options);
  await validateCaseIntelligenceLibraryForWrite(candidateCase, { allowUnsupported: true });
}

const QUICK_CAPTURES_STORAGE_KEY = "toolstack.proveit.v1.captures";

// Quick captures are still stored separately. In the interim, protect their
// persisted references and fail closed (retain binaries) if storage cannot be read.
function getPersistedCaptureImageIds() {
  try {
    const raw = globalThis.localStorage?.getItem(QUICK_CAPTURES_STORAGE_KEY);
    if (!raw) return new Set();
    const captures = JSON.parse(raw);
    if (!Array.isArray(captures)) return null;
    return new Set(captures.flatMap((capture) => [...collectEmbeddedCaseImageIds(capture)]));
  } catch {
    return null;
  }
}

function hasLegacyEvidenceStore(db) {
  return db.objectStoreNames?.contains?.(STORE_NAMES.evidence) === true;
}

function caseImageStoreNames(db) {
  return [STORE_NAMES.cases, STORE_NAMES.images, ...(hasLegacyEvidenceStore(db) ? [STORE_NAMES.evidence] : [])];
}

async function deleteUnreferencedImageCandidates(caseStore, imageStore, candidateImageIds, evidenceStore = null) {
  if (!imageStore || candidateImageIds.size === 0) return;
  const referencedImageIds = getPersistedCaptureImageIds();
  if (!referencedImageIds) return;
  const persistedCases = await caseStore.getAll();
  for (const persistedCase of persistedCases) {
    for (const imageId of collectEmbeddedCaseImageIds(persistedCase)) referencedImageIds.add(imageId);
  }
  const legacyRows = evidenceStore ? await evidenceStore.getAll() : [];
  const legacyIds = new Set(legacyRows.map((row) => row.id));
  for (const row of legacyRows) {
    for (const imageId of collectEmbeddedCaseImageIds(row)) referencedImageIds.add(imageId);
  }
  for (const imageId of candidateImageIds) {
    if (referencedImageIds.has(imageId)) continue;
    if (legacyIds.size > 0) {
      const image = await imageStore.get(imageId);
      if (legacyIds.has(image?.evidenceId)) continue;
    }
    await imageStore.delete(imageId);
  }
}

async function getDb() {
  const { dbPromise } = await import("./db.js");
  return dbPromise;
}

export function getCaseCoreCounts(caseItem = {}) {
  return CORE_CASE_ARRAY_FIELDS.reduce((counts, field) => {
    counts[field] = Array.isArray(caseItem?.[field]) ? caseItem[field].length : 0;
    return counts;
  }, {});
}

export function hasSuspiciousCoreArrayShrink(existingCase, incomingCase) {
  if (!existingCase || !incomingCase?.id) return false;
  return CORE_CASE_ARRAY_FIELDS.some((field) => {
    const existingCount = Array.isArray(existingCase?.[field]) ? existingCase[field].length : 0;
    if (existingCount === 0) return false;
    const incomingCount = Array.isArray(incomingCase?.[field]) ? incomingCase[field].length : 0;
    return incomingCount === 0;
  });
}

function stableCaseValue(value) {
  if (value == null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stableCaseValue);
  return Object.fromEntries(Object.keys(value).sort().filter((key) => key !== "revision").map((key) => [key, stableCaseValue(value[key])]));
}

function hasMaterialCaseChange(existingCase, incomingCase) {
  return JSON.stringify(stableCaseValue(existingCase)) !== JSON.stringify(stableCaseValue(incomingCase));
}

export function getCommittedCaseRevision(existingCase, incomingCase) {
  const existingRevision = getCaseRevision(existingCase);
  if (existingRevision == null) return getCaseRevision(incomingCase) || INITIAL_CASE_REVISION;
  return existingRevision + (hasMaterialCaseChange(existingCase, incomingCase) ? 1 : 0);
}

function getStackTrace() {
  try {
    return new Error().stack || "";
  } catch {
    return "";
  }
}

function logDestructiveOperation(operation, details = {}) {
  console.warn("[ProveIt persistence]", {
    operation,
    ...details,
    stack: getStackTrace(),
  });
}

export function writeEmergencyBackupSnapshot({
  operation = "unknown",
  cases = [],
  beforeCounts = null,
  afterCounts = null,
  caseId = "",
} = {}) {
  const sourceCases = Array.isArray(cases) ? cases : [];
  if (sourceCases.length === 0) return null;

  const timestamp = new Date().toISOString();
  const snapshot = {
    type: "PROVEIT_EMERGENCY_BACKUP",
    operation,
    timestamp,
    caseId,
    caseCount: sourceCases.length,
    beforeCounts,
    afterCounts,
    cases: sourceCases,
  };

  try {
    const key = `${EMERGENCY_BACKUP_PREFIX}${timestamp}.${operation}`;
    localStorage.setItem(key, JSON.stringify(snapshot));
    return { key, snapshot };
  } catch (error) {
    console.warn("[ProveIt persistence] emergency backup failed", {
      operation,
      caseId,
      error,
      stack: getStackTrace(),
    });
    return null;
  }
}

export async function createEmergencyBackupFromDb(operation, { caseId = "", beforeCounts = null, afterCounts = null } = {}) {
  try {
    const cases = await getAllCases();
    return writeEmergencyBackupSnapshot({ operation, cases, caseId, beforeCounts, afterCounts });
  } catch (error) {
    console.warn("[ProveIt persistence] could not read cases for emergency backup", {
      operation,
      caseId,
      error,
      stack: getStackTrace(),
    });
    return null;
  }
}

export async function getAllCases() {
  const db = await getDb();
  return db.getAll(STORE_NAMES.cases);
}

// Read cases and every referenced original under one IndexedDB read-only
// transaction. Hashing and JSON creation happen after the transaction closes.
// Folders and quick captures still live outside IndexedDB until the vault migration.
export async function readBackupSnapshotFromDb(db, { caseId = null, quickCaptures = [] } = {}) {
  const tx = db.transaction([STORE_NAMES.cases, STORE_NAMES.images], "readonly");
  try {
    const caseStore = tx.objectStore(STORE_NAMES.cases);
    const imageStore = tx.objectStore(STORE_NAMES.images);
    const cases = caseId == null ? await caseStore.getAll() : [await caseStore.get(caseId)].filter(Boolean);
    const ids = new Set([...cases, ...quickCaptures].flatMap((item) => [...collectEmbeddedCaseImageIds(item)]));
    const images = new Map(await Promise.all([...ids].map(async (id) => [id, await imageStore.get(id)])));
    await tx.done;
    return { cases, getImageById: async (id) => images.get(id) };
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted or completed */ }
    try { await tx.done; } catch { /* preserve original error */ }
    throw error;
  }
}

export async function readBackupSnapshot(options = {}) {
  return readBackupSnapshotFromDb(await getDb(), options);
}

// Read only case metadata and image keys within the same IndexedDB snapshot.
// No original files are loaded or modified by this presence diagnostic.
export async function readAttachmentInventoryFromDb(db, options = {}) {
  const tx = db.transaction([STORE_NAMES.cases, STORE_NAMES.images], "readonly");
  try {
    const [cases, imageIds] = await Promise.all([
      tx.objectStore(STORE_NAMES.cases).getAll(),
      tx.objectStore(STORE_NAMES.images).getAllKeys(),
    ]);
    await tx.done;
    return buildAttachmentInventory({ ...options, cases, imageIds });
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted or completed */ }
    try { await tx.done; } catch { /* preserve original error */ }
    throw error;
  }
}

export async function readAttachmentInventory() {
  let quickCaptures = [];
  let quickCapturesAvailable = true;
  try {
    const raw = globalThis.localStorage?.getItem(QUICK_CAPTURES_STORAGE_KEY);
    if (raw != null) {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error("Invalid quick capture data");
      quickCaptures = parsed;
    }
  } catch {
    quickCapturesAvailable = false;
  }
  return readAttachmentInventoryFromDb(await getDb(), { quickCaptures, quickCapturesAvailable });
}

export async function saveCaseToDb(db, caseItem, options = {}) {
  await validateCaseReportLibraryForWrite(caseItem);
  await validateCaseIntelligenceLibraryForWrite(caseItem, { allowUnsupported: true });
  await validateExistingIntelligenceLibraryBeforeWrite(db, caseItem, options);
  const save = async (caseStore, imageStore, evidenceStore = null) => {
    const existingCase = caseItem?.id ? await caseStore.get(caseItem.id) : null;
    const { committedCase, candidateImageIds } = prepareCommittedCase(existingCase, caseItem, options);
    await caseStore.put(committedCase);
    await deleteUnreferencedImageCandidates(caseStore, imageStore, new Set(candidateImageIds), evidenceStore);
    return committedCase;
  };

  let committedCase;
  if (typeof db.transaction === "function") {
    const tx = db.transaction(caseImageStoreNames(db), "readwrite");
    try {
      committedCase = await save(
        tx.objectStore(STORE_NAMES.cases),
        tx.objectStore(STORE_NAMES.images),
        hasLegacyEvidenceStore(db) ? tx.objectStore(STORE_NAMES.evidence) : null
      );
      await tx.done;
    } catch (error) {
      // A thrown application-level error after put() does not necessarily abort
      // an IndexedDB transaction. Abort explicitly so the case and binaries
      // always commit or roll back together.
      try { tx.abort(); } catch { /* already completed or aborted */ }
      try { await tx.done; } catch { /* preserve the originating error */ }
      throw error;
    }
  } else {
    // Test doubles retain the same conflict contract; production IndexedDB uses
    // the readwrite transaction above to make the read/check/put atomic.
    committedCase = await save(
      {
        get: (id) => db.get(STORE_NAMES.cases, id),
        getAll: () => db.getAll(STORE_NAMES.cases),
        put: (item) => db.put(STORE_NAMES.cases, item),
      },
      { delete: (id) => db.delete(STORE_NAMES.images, id) }
    );
  }
  // Callers hold the canonical in-memory instance and use it immediately after
  // persistence. Reflect the committed revision without adding another save path.
  Object.assign(caseItem, committedCase);
  return caseItem.id;
}

export async function saveCase(caseItem, options = {}) {
  const db = await getDb();
  return saveCaseToDb(db, caseItem, options);
}

// Full-backup restore uses this boundary after all parsing, attachment remapping,
// and merge preparation has finished. Do not await unrelated work inside the
// transaction: every request below targets the active cases/images transaction.
export async function saveCasesAndImagesToDb(db, caseItems = [], imageItems = [], options = {}) {
  const cases = Array.isArray(caseItems) ? caseItems : [];
  const images = Array.isArray(imageItems) ? imageItems : [];
  const ids = cases.map((caseItem) => caseItem?.id).filter(Boolean);
  if (ids.length !== cases.length || new Set(ids).size !== ids.length) {
    throw new Error("Atomic restore requires each case to have a unique id.");
  }
  if (options.allowIntelligenceLibraryWrite !== true && cases.some((caseItem) => hasIntelligenceLibrary(caseItem))) {
    throw new Error("Intelligence library changes require a controlled write adapter.");
  }
  if (typeof db.transaction !== "function") {
    throw new Error("Atomic restore requires IndexedDB transaction support.");
  }

  // Check cryptographic report integrity before opening IndexedDB work. Web
  // Crypto promises would otherwise risk allowing an IndexedDB transaction to
  // become inactive between requests.
  await Promise.all(cases.map(async (caseItem) => {
    await validateCaseReportLibraryForWrite(caseItem);
    await validateCaseIntelligenceLibraryForWrite(caseItem);
  }));

  const tx = db.transaction(caseImageStoreNames(db), "readwrite");
  try {
    const caseStore = tx.objectStore(STORE_NAMES.cases);
    const imageStore = tx.objectStore(STORE_NAMES.images);
    const existingCases = await Promise.all(cases.map((caseItem) => caseStore.get(caseItem.id)));
    const baseline = Array.isArray(options.expectedCases)
      ? new Map(options.expectedCases.map((item) => [item.id, item]))
      : null;
    const prepared = cases.map((caseItem, index) => {
      const current = existingCases[index];
      if (!baseline) return prepareCommittedCase(current, caseItem, options);
      const expected = baseline.get(caseItem.id);
      if (Boolean(current) !== Boolean(expected) ||
          getCaseRevision(current) !== getCaseRevision(expected) ||
          (current && hasMaterialCaseChange(expected, current))) {
        throw new CaseRevisionConflictError({
          caseId: caseItem.id, expectedRevision: getCaseRevision(expected),
          actualRevision: getCaseRevision(current), operation: options.operation || "restore",
        });
      }
      // The incoming revision describes the imported history, not the
      // optimistic-concurrency expectation at this local write boundary.
      if (!current) return prepareCommittedCase(current, caseItem, options);
      const preparedCase = prepareCommittedCase(current, { ...caseItem, revision: getCaseRevision(current) }, options);
      const importedRevision = getCaseRevision(caseItem);
      if (importedRevision != null && importedRevision > (getCaseRevision(current) || 0)) {
        if (importedRevision === Number.MAX_SAFE_INTEGER) throw new Error("Imported case revision cannot be safely advanced.");
        preparedCase.committedCase.revision = importedRevision + 1;
      }
      return preparedCase;
    });

    // Insert-only attachment writes preserve collision safety. Any failure aborts
    // this transaction before a restored case can become visible.
    for (const imageItem of images) await imageStore.add(imageItem);
    for (const item of prepared) await caseStore.put(item.committedCase);

    const candidateImageIds = new Set(prepared.flatMap((item) => item.candidateImageIds));
    await deleteUnreferencedImageCandidates(caseStore, imageStore, candidateImageIds, hasLegacyEvidenceStore(db) ? tx.objectStore(STORE_NAMES.evidence) : null);
    await tx.done;

    prepared.forEach((item, index) => Object.assign(cases[index], item.committedCase));
    return cases.map((caseItem) => caseItem.id);
  } catch (error) {
    try { tx.abort(); } catch { /* already completed or aborted */ }
    try { await tx.done; } catch { /* preserve the originating error */ }
    throw error;
  }
}

export async function saveCasesAndImages(caseItems = [], imageItems = [], options = {}) {
  return saveCasesAndImagesToDb(await getDb(), caseItems, imageItems, options);
}

async function deleteCaseWithStores(caseStore, evidenceStore, imageStore, caseId) {
  const caseItem = await caseStore.get(caseId);
  const candidates = collectEmbeddedCaseImageIds(caseItem);
  const evidenceItems = await evidenceStore.index("caseId").getAll(caseId);
  for (const item of evidenceItems) {
    for (const id of collectEmbeddedCaseImageIds(item)) candidates.add(id);
    const images = await imageStore.index("evidenceId").getAll(item.id);
    for (const img of images) candidates.add(img.id);
    await evidenceStore.delete(item.id);
  }
  await caseStore.delete(caseId);
  await deleteUnreferencedImageCandidates(caseStore, imageStore, candidates, evidenceStore);
}

export async function deleteCaseFromDb(db, caseId) {
  if (typeof db.transaction !== "function") {
    // Compatibility for isolated test doubles; production requires the
    // real three-store IndexedDB transaction below.
    const store = (name) => ({
      get: (id) => db.get(name, id),
      getAll: () => db.getAll(name),
      delete: (id) => db.delete(name, id),
      index: (key) => ({ getAll: (value) => db.getAllFromIndex(name, key, value) }),
    });
    return deleteCaseWithStores(store(STORE_NAMES.cases), store(STORE_NAMES.evidence), store(STORE_NAMES.images), caseId);
  }
  const tx = db.transaction([STORE_NAMES.cases, STORE_NAMES.evidence, STORE_NAMES.images], "readwrite");
  try {
    await deleteCaseWithStores(tx.objectStore(STORE_NAMES.cases), tx.objectStore(STORE_NAMES.evidence), tx.objectStore(STORE_NAMES.images), caseId);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted or completed */ }
    try { await tx.done; } catch { /* preserve original error */ }
    throw error;
  }
}

export async function deleteCase(caseId) {
  await createEmergencyBackupFromDb("deleteCase:before", { caseId });
  logDestructiveOperation("deleteCase", { caseId });
  const db = await getDb();
  return deleteCaseFromDb(db, caseId);
}

// Legacy/transitional helpers.
// These are not the canonical case record path.
// Embedded case records in the cases store are the source of truth.

export async function getEvidenceByCase(caseId) {
  const db = await getDb();
  return db.getAllFromIndex(STORE_NAMES.evidence, "caseId", caseId);
}

export async function saveEvidence(evidenceItem) {
  const db = await getDb();
  return db.put(STORE_NAMES.evidence, evidenceItem);
}

export async function deleteEvidence(evidenceId) {
  const db = await getDb();
  const tx = db.transaction([STORE_NAMES.cases, STORE_NAMES.evidence, STORE_NAMES.images], "readwrite");
  try {
    const evidenceStore = tx.objectStore(STORE_NAMES.evidence);
    const imageStore = tx.objectStore(STORE_NAMES.images);
    const candidates = collectEmbeddedCaseImageIds(await evidenceStore.get(evidenceId));
    for (const img of await imageStore.index("evidenceId").getAll(evidenceId)) candidates.add(img.id);
    await evidenceStore.delete(evidenceId);
    await deleteUnreferencedImageCandidates(tx.objectStore(STORE_NAMES.cases), imageStore, candidates, evidenceStore);
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted or completed */ }
    try { await tx.done; } catch { /* preserve original error */ }
    throw error;
  }
}

export async function getImagesByEvidence(evidenceId) {
  const db = await getDb();
  return db.getAllFromIndex(STORE_NAMES.images, "evidenceId", evidenceId);
}

export async function saveImage(imageItem) {
  const db = await getDb();
  return db.put(STORE_NAMES.images, imageItem);
}

// Restore must use insert-only semantics, including on an unexpected ID collision.
export async function addImageToDb(db, imageItem) {
  return db.add(STORE_NAMES.images, imageItem);
}

export async function addImage(imageItem) {
  return addImageToDb(await getDb(), imageItem);
}

export async function deleteImage(imageId) {
  return deleteImages([imageId]);
}

// Cleanup callers may supply staged IDs after a save fails. Re-check live
// references inside the same transaction instead of blindly deleting bytes.
export async function deleteImages(imageIds = []) {
  const candidates = new Set((imageIds || []).filter(Boolean));
  if (!candidates.size) return;
  const db = await getDb();
  const tx = db.transaction([STORE_NAMES.cases, STORE_NAMES.evidence, STORE_NAMES.images], "readwrite");
  try {
    await deleteUnreferencedImageCandidates(tx.objectStore(STORE_NAMES.cases), tx.objectStore(STORE_NAMES.images), candidates, tx.objectStore(STORE_NAMES.evidence));
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted or completed */ }
    try { await tx.done; } catch { /* preserve original error */ }
    throw error;
  }
}

export async function getImageById(id) {
  const db = await getDb();
  return db.get(STORE_NAMES.images, id);
}
