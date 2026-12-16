// Case persistence policy shared by browser and synthetic SQLite adapters.
// Does not open databases, access localStorage, or log case information.
import { collectEmbeddedCaseImageIds } from "./attachmentInventory.js";
import { getCaseRevision, INITIAL_CASE_REVISION } from "../domain/caseRevision.js";
import { classifyReportLibrary, reportLibraryValuesEqual, validateReportLibraryIntegrity } from "../report/reportLibrary.js";
import { classifyIntelligenceLibrary, validateIntelligenceLibraryIntegrity } from "../caseIntelligence/intelligenceLibrary.js";

export const CORE_CASE_ARRAY_FIELDS = ["incidents", "evidence", "documents", "ledger", "strategy", "watchItems", "tasks", "goals"];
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

function hasReportLibrary(caseItem) {
  return Object.hasOwn(caseItem || {}, "reportLibrary");
}

export function hasIntelligenceLibrary(caseItem) {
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

export function preserveExistingIntelligenceLibrary(existingCase, caseItem, options = {}) {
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

export function assertIntelligenceLibraryCompatibility(existingCase, candidateCase, options = {}) {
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

export async function validateCaseReportLibraryForWrite(caseItem) {
  if (!hasReportLibrary(caseItem)) return;
  const result = await validateReportLibraryIntegrity(caseItem.reportLibrary, { caseId: caseItem.id || "" });
  if (result.kind === "unsupported") return;
  if (!result.valid) throw new Error(`Case report library is invalid: ${result.errors.join(" ")}`);
}

export async function validateCaseIntelligenceLibraryForWrite(caseItem, { allowUnsupported = false } = {}) {
  if (!hasIntelligenceLibrary(caseItem)) return;
  const result = await validateIntelligenceLibraryIntegrity(caseItem.intelligenceLibrary, { caseId: caseItem.id || "" });
  if (result.kind === "unsupported" && allowUnsupported) return;
  if (result.kind === "unsupported") throw new Error("Unsupported intelligence library cannot be introduced or written until it is migrated.");
  if (!result.valid) throw new Error(`Case intelligence library is invalid: ${result.errors.join(" ")}`);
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

export function hasMaterialCaseChange(existingCase, incomingCase) {
  return JSON.stringify(stableCaseValue(existingCase)) !== JSON.stringify(stableCaseValue(incomingCase));
}

export function getCommittedCaseRevision(existingCase, incomingCase) {
  const existingRevision = getCaseRevision(existingCase);
  if (existingRevision == null) return getCaseRevision(incomingCase) || INITIAL_CASE_REVISION;
  return existingRevision + (hasMaterialCaseChange(existingCase, incomingCase) ? 1 : 0);
}

export function prepareCaseCommit(existingCase, caseItem, options = {}, hooks = {}) {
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
  const details = { caseId: candidateCase?.id || "", beforeCounts, afterCounts, suspiciousShrink, override: options.allowSuspiciousOverwrite === true };
  hooks.onAttempt?.(operation, details);
  if (suspiciousShrink) {
    hooks.onSuspiciousOverwrite?.(operation, details, existingCase);
    if (!details.override) throw new Error("Blocked suspicious ProveIt case overwrite: incoming case would erase non-empty core data arrays.");
  }
  const previousImageIds = collectEmbeddedCaseImageIds(existingCase);
  const committedImageIds = collectEmbeddedCaseImageIds(candidateCase);
  const revision = getCommittedCaseRevision(existingCase, candidateCase);
  if (!Number.isSafeInteger(revision)) throw new Error("Case revision cannot be safely advanced.");
  return {
    committedCase: { ...candidateCase, revision },
    candidateImageIds: [...previousImageIds].filter((imageId) => !committedImageIds.has(imageId)),
  };
}

// A restore merge may introduce a higher imported revision, but the
// concurrency expectation must be compared to the actual local baseline.
export function prepareRestoredCase(current, caseItem, options = {}, hooks = {}, baseline = null) {
  if (!baseline) return prepareCaseCommit(current, caseItem, options, hooks);
  const expected = baseline.get(caseItem.id);
  if (Boolean(current) !== Boolean(expected) ||
      getCaseRevision(current) !== getCaseRevision(expected) ||
      (current && hasMaterialCaseChange(expected, current))) {
    throw new CaseRevisionConflictError({
      caseId: caseItem.id, expectedRevision: getCaseRevision(expected),
      actualRevision: getCaseRevision(current), operation: options.operation || "restore",
    });
  }
  if (!current) return prepareCaseCommit(current, caseItem, options, hooks);
  const prepared = prepareCaseCommit(current, { ...caseItem, revision: getCaseRevision(current) }, options, hooks);
  const importedRevision = getCaseRevision(caseItem);
  if (importedRevision != null && importedRevision > (getCaseRevision(current) || 0)) {
    if (importedRevision === Number.MAX_SAFE_INTEGER) throw new Error("Imported case revision cannot be safely advanced.");
    prepared.committedCase.revision = importedRevision + 1;
  }
  return prepared;
}
