import { getCaseRevision } from "../domain/caseRevision.js";
import { inspectBackupAttachments, verifyBackupAttachmentHashes } from "./attachmentIntegrity.js";
import { classifyReportLibrary, validateReportLibraryIntegrity } from "../report/reportLibrary.js";
import { classifyIntelligenceLibrary, validateIntelligenceLibraryIntegrity } from "../caseIntelligence/intelligenceLibrary.js";

const CASE_COLLECTIONS = ["incidents", "evidence", "documents", "ledger", "strategy", "watchItems", "tasks", "parties", "issues"];
const SUPPORTED_EXPORT_TYPES = new Set(["FULL_BACKUP_ALL", "FULL_BACKUP_CASE"]);
const SUPPORTED_CONTRACT_VERSION = "2.0";

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function invalid(message) {
  return { ok: false, reason: message };
}

function validateCaseShape(caseItem, index, existingCaseIds) {
  const label = `cases[${index}]`;
  if (!isObject(caseItem)) return `${label} must be an object.`;
  if (!text(caseItem.id)) return `${label}.id is required.`;
  if (!existingCaseIds.has(text(caseItem.id)) && !text(caseItem.name) && !text(caseItem.title)) return `${label} must include a name or title when creating a case.`;
  for (const collection of CASE_COLLECTIONS) {
    if (!Object.hasOwn(caseItem, collection)) continue;
    if (!Array.isArray(caseItem[collection])) return `${label}.${collection} must be an array when supplied.`;
    for (const [recordIndex, record] of caseItem[collection].entries()) {
      if (!isObject(record) || !text(record.id)) return `${label}.${collection}[${recordIndex}].id is required.`;
    }
  }
  if (Object.hasOwn(caseItem, "reportLibrary")) {
    const reportLibrary = classifyReportLibrary(caseItem.reportLibrary, { caseId: text(caseItem.id), allowPartial: true });
    if (reportLibrary.kind === "unsupported") return `${label}.reportLibrary uses an unsupported future schema version.`;
    if (!reportLibrary.valid) return `${label}.reportLibrary is invalid: ${reportLibrary.errors.join(" ")}`;
  }
  if (Object.hasOwn(caseItem, "intelligenceLibrary")) {
    const intelligenceLibrary = classifyIntelligenceLibrary(caseItem.intelligenceLibrary, { caseId: text(caseItem.id) });
    if (intelligenceLibrary.kind === "unsupported") return `${label}.intelligenceLibrary uses an unsupported future schema version.`;
    if (!intelligenceLibrary.valid) return `${label}.intelligenceLibrary is invalid: ${intelligenceLibrary.errors.join(" ")}`;
  }
  return "";
}

export function preflightBackupPayload(payload, { existingCaseIds = [], existingCases = [] } = {}) {
  if (!isObject(payload)) return invalid("Invalid import file: expected a JSON object.");
  if (payload.exportType === "CASE_REASONING_EXPORT" || payload.importable === false) return invalid("This is a reasoning export and not an importable backup.");

  const exportType = text(payload.exportType);
  const app = text(payload.app);
  const contractVersion = text(payload.contractVersion);
  const legacyVersion = text(payload.version);
  if (app && app !== "proveit") return invalid("Unsupported import app.");
  if (exportType) {
    if (!SUPPORTED_EXPORT_TYPES.has(exportType)) return invalid("Unsupported ProveIt export type.");
    if (app !== "proveit" || contractVersion !== SUPPORTED_CONTRACT_VERSION) return invalid(`Unsupported ProveIt backup contract version: ${contractVersion || "missing"}.`);
  } else if (app || contractVersion) {
    return invalid("Unsupported or incomplete ProveIt backup envelope.");
  } else {
    if (legacyVersion && legacyVersion !== "2.1-full-backup") return invalid(`Unsupported legacy backup version: ${legacyVersion}.`);
    if (payload.type && payload.type !== "FULL_BACKUP") return invalid(`Unsupported legacy backup type: ${text(payload.type) || "invalid"}.`);
  }

  const data = Object.hasOwn(payload, "data") ? payload.data : payload;
  if (!isObject(data) || !Array.isArray(data.cases)) return invalid("Invalid import file: data.cases must be an array.");
  if (exportType === "FULL_BACKUP_CASE" && data.cases.length !== 1) return invalid("Invalid full case backup. Expected exactly one case.");
  if (Object.hasOwn(data, "quickCaptures") && !Array.isArray(data.quickCaptures)) return invalid("Invalid import file: data.quickCaptures must be an array when supplied.");
  if (Object.hasOwn(data, "folders") && !Array.isArray(data.folders)) return invalid("Invalid import file: data.folders must be an array when supplied.");

  const existing = new Set([...existingCaseIds, ...existingCases.map((item) => item?.id)].map(String));
  const caseIds = new Set();
  for (const [index, caseItem] of data.cases.entries()) {
    const error = validateCaseShape(caseItem, index, existing);
    if (error) return invalid(`Invalid import file: ${error}`);
    const id = text(caseItem.id);
    if (caseIds.has(id)) return invalid(`Invalid import file: duplicate case id ${id}.`);
    caseIds.add(id);
  }

  const isFullBackup = Boolean(exportType) || legacyVersion === "2.1-full-backup" || payload.includesBinaryData === true;
  const shouldImportQuickCaptures = exportType !== "FULL_BACKUP_CASE";
  const currentById = new Map(existingCases.map((item) => [item.id, item]));
  for (const incoming of data.cases) {
    const currentRevision = getCaseRevision(currentById.get(incoming.id));
    const incomingRevision = getCaseRevision(incoming);
    if (currentRevision != null && (incomingRevision == null || incomingRevision < currentRevision)) {
      return invalid("This file contains an older or unversioned copy of an existing case. Import blocked to protect newer case data. Retain the backup for recovery; do not clear your current data.");
    }
  }
  if (isFullBackup) {
    if (payload.attachmentIntegrity && payload.attachmentIntegrity !== "sha256-v1") return invalid("Unsupported attachment integrity format.");
    try {
      inspectBackupAttachments(backupAttachmentSources(data, shouldImportQuickCaptures), completeBinariesOption(payload));
    } catch (error) {
      return invalid(`Invalid backup attachments: ${error.message}`);
    }
  }
  return { ok: true, data, exportType: exportType || null, isFullBackup, shouldImportQuickCaptures };
}

export function validateStoredCaseForNormalization(caseItem) {
  if (!isObject(caseItem) || !text(caseItem.id)) return invalid("Stored case is missing an id.");
  if (!text(caseItem.name) && !text(caseItem.title)) return invalid(`Stored case ${caseItem.id} is missing a name or title.`);
  const shapeError = validateCaseShape(caseItem, 0, new Set([text(caseItem.id)]));
  if (shapeError) return invalid(`Stored case ${caseItem.id} is malformed: ${shapeError}`);
  return { ok: true };
}

// Web Crypto checksum verification is asynchronous. Call this after the
// synchronous envelope/shape preflight and before any restore side effect.
export async function validateBackupReportLibraryIntegrity(data) {
  for (const [index, caseItem] of (Array.isArray(data?.cases) ? data.cases : []).entries()) {
    if (!Object.hasOwn(caseItem || {}, "reportLibrary")) continue;
    const result = await validateReportLibraryIntegrity(caseItem.reportLibrary, { caseId: text(caseItem.id), allowPartial: true });
    if (!result.valid) return invalid(`Invalid import file: cases[${index}].reportLibrary failed integrity validation: ${result.errors.join(" ")}`);
  }
  return { ok: true };
}

export async function validateBackupIntelligenceLibraryIntegrity(data) {
  for (const [index, caseItem] of (Array.isArray(data?.cases) ? data.cases : []).entries()) {
    if (!Object.hasOwn(caseItem || {}, "intelligenceLibrary")) continue;
    const result = await validateIntelligenceLibraryIntegrity(caseItem.intelligenceLibrary, { caseId: text(caseItem.id) });
    if (!result.valid) return invalid(`Invalid import file: cases[${index}].intelligenceLibrary failed integrity validation: ${result.errors.join(" ")}`);
  }
  return { ok: true };
}

function backupAttachmentSources(data, includeQuickCaptures) {
  return [...data.cases, ...(includeQuickCaptures ? data.quickCaptures || [] : [])];
}

function completeBinariesOption(payload) {
  return {
    requireCompleteBinaries: payload?.binaryData?.complete === true || payload?.includesBinaryData === true,
    requireChecksums: payload?.attachmentIntegrity === "sha256-v1",
  };
}

// Checksums are an additive extension to v2; legacy backups can be restored
// after transport validation but do not have historical digest verification.
export async function validateBackupBinaryIntegrity(payload, preflight) {
  if (!preflight.isFullBackup) return { ok: true };
  try {
    const summary = await verifyBackupAttachmentHashes(backupAttachmentSources(preflight.data, preflight.shouldImportQuickCaptures), completeBinariesOption(payload));
    return { ok: true, summary };
  } catch (error) {
    return invalid(`Invalid backup attachments: ${error.message}`);
  }
}
