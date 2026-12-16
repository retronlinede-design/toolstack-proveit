import { attachmentEntriesIn, inspectAttachmentDataUrl } from "./attachmentIntegrity.js";
import {
  preflightBackupPayload,
  validateBackupBinaryIntegrity,
  validateBackupReportLibraryIntegrity,
  validateBackupIntelligenceLibraryIntegrity,
} from "./importPreflight.js";

const failure = (reason) => ({ ok: false, reason });

// Verification examines the selected file alone. It never uses live cases as
// merge targets, never calls a repository or saves bytes, and never invokes
// the restore session. Older backups may be verified even when stale for import.
export async function verifySavedBackup(payload, { missingReferences = [] } = {}) {
  const preflight = preflightBackupPayload(payload);
  if (!preflight.ok) return failure(preflight.reason);
  if (!preflight.isFullBackup) return failure("This file is not a recognized full backup. A case export or GPT delta cannot be verified as a full backup.");
  const binary = await validateBackupBinaryIntegrity(payload, preflight);
  if (!binary.ok) return failure(binary.reason);
  const report = await validateBackupReportLibraryIntegrity(preflight.data);
  if (!report.ok) return failure(report.reason);
  const intelligence = await validateBackupIntelligenceLibraryIntegrity(preflight.data);
  if (!intelligence.ok) return failure(intelligence.reason);

  const actual = binary.summary;
  const caseCount = preflight.data.cases.length;
  const quickCaptureCount = preflight.shouldImportQuickCaptures ? (preflight.data.quickCaptures?.length || 0) : 0;
  const folders = payload.appData?.folders || preflight.data.appData?.folders || preflight.data.folders;
  const folderCount = preflight.shouldImportQuickCaptures && Array.isArray(folders) ? folders.length : 0;
  const declared = payload.binaryData || {};
  const checksumManifest = payload.attachmentIntegrity === "sha256-v1";
  // A modern exporter must truthfully account for the actual stored references.
  // Legacy files can be inspected but cannot be upgraded to verified originals.
  if (checksumManifest) {
    if (!Number.isSafeInteger(declared.expected) || declared.expected !== actual.expected ||
        declared.included !== actual.included || declared.missing !== actual.missing ||
        declared.complete !== (actual.missing === 0 && actual.unbound === 0) ||
        payload.includesBinaryData !== declared.complete) {
      return failure("Backup attachment counts do not match its checksum manifest.");
    }
    if (preflight.exportType === "FULL_BACKUP_ALL" &&
        (payload.metadata?.caseCount !== caseCount ||
         payload.metadata?.quickCaptureCount !== quickCaptureCount ||
         payload.metadata?.folderCount !== folderCount)) {
      return failure("Backup workspace counts do not match its recorded metadata.");
    }
  }
  const empty = caseCount === 0;
  const incomplete = empty || actual.missing > 0 || actual.unbound > 0 ||
    declared.complete === false || (declared.missing || 0) > 0 || (declared.failed || 0) > 0;
  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    scope: preflight.exportType === "FULL_BACKUP_CASE" ? "selected-case" : "full-app",
    caseCount, quickCaptureCount, folderCount, empty, incomplete,
    checksumManifest,
    payloadIntegrity: checksumManifest ? "sha256-verified" : "legacy-transport-checked",
    attachments: actual,
    recoveryMatches: compareMissingReferences(preflight, missingReferences),
    restoreTested: false,
  };
}

// Exact identity match only. An older copy is a recovery candidate, not an
// instruction to overwrite or restore anything. This also handles duplicate
// references to the same stored binary without counting them as distinct files.
function compareMissingReferences(preflight, missingReferences) {
  const sources = [
    ...preflight.data.cases.map(item => ({ item, caseId: item.id, root: "case" })),
    ...(preflight.shouldImportQuickCaptures ? (preflight.data.quickCaptures || []).map(item => ({ item, caseId: item.caseId, root: "quick-capture" })) : []),
  ];
  const entries = sources.flatMap(({ item, caseId, root }) =>
    attachmentEntriesIn(item, root).map(entry => ({ ...entry, caseId })));
  const payloadsById = new Map(entries.filter(({ attachment }) => typeof attachment.backupDataUrl === "string")
    .map(({ attachment }) => [attachment.storage?.imageId || attachment.imageId, attachment.backupDataUrl]).filter(([id]) => Boolean(id)));
  const candidates = entries.filter(({ attachment }) => payloadsById.has(attachment.storage?.imageId || attachment.imageId));
  const matches = [];
  for (const reference of missingReferences) {
    if (!reference.imageId || !reference.caseId || !reference.recordId || !reference.attachmentId) continue;
    if (candidates.some(({ attachment, caseId, record, collection, location }) =>
      caseId === reference.caseId && record?.id === reference.recordId && collection === reference.recordType &&
      location === reference.location && attachment.id === reference.attachmentId &&
      (attachment.storage?.imageId || attachment.imageId) === reference.imageId &&
      (!reference.fileName || !attachment.name || reference.fileName === attachment.name) &&
      (!(reference.fileSize > 0) || !(attachment.size > 0) || reference.fileSize === attachment.size))) {
      try {
        inspectAttachmentDataUrl(payloadsById.get(reference.imageId), { size: reference.fileSize });
        matches.push(reference);
      } catch { /* an unmatching byte length is not a recovery candidate */ }
    }
  }
  return {
    checkedMissingReferences: missingReferences.length,
    matchingReferences: matches.length,
    matchingUniqueFiles: new Set(matches.map(item => item.imageId)).size,
  };
}

export async function verifySavedBackupFile(file, options = {}) {
  if (!file || typeof file.text !== "function") return failure("Select a saved ProveIt JSON backup.");
  try {
    const text = await file.text();
    return await verifySavedBackup(JSON.parse(text), options);
  } catch (error) {
    return failure(error?.name === "SyntaxError" ? "The selected file is not valid JSON." : "Could not read or verify the selected backup.");
  }
}
