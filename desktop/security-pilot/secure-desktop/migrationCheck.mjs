// Read-only local preflight. The only output is a fixed aggregate report:
// no filenames, IDs, case text, byte payloads, errors, or credentials.
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { verifySavedBackup } from "../../../src/backup/verifySavedBackup.js";
import { attachmentEntriesIn } from "../../../src/backup/attachmentIntegrity.js";
import { buildAttachmentInventory } from "../../../src/storage/attachmentInventory.js";

export const MAX_BACKUP_BYTES = 450 * 1024 * 1024;
const COLLECTIONS = ["incidents", "evidence", "documents", "ledger", "strategy", "watchItems", "tasks", "parties", "issues", "goals"];
const stableId = value => typeof value === "string" && !!value.trim() && !value.includes("\0");
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const uniqueIds = items => Array.isArray(items) && items.every(item => object(item) && stableId(item.id)) && new Set(items.map(item => item.id)).size === items.length;
const blocked = reason => ({ outcome:"blocked", reason, readOnly:true, imported:false });

// This is not a migration or a proof that a future import will succeed.
// It checks transport integrity plus the current isolated migration's known
// constraints, without constructing a DB, retaining payloads or saving files.
export async function inspectMigrationPayload(payload) {
  try {
    if (!object(payload) || payload.exportType !== "FULL_BACKUP_ALL") return blocked("FULL_APP_BACKUP_REQUIRED");
    const verified = await verifySavedBackup(payload);
    if (!verified.ok) return blocked("BACKUP_INTEGRITY_FAILED");
    if (verified.empty) return blocked("EMPTY_BACKUP");
    if (!verified.checksumManifest) return blocked("CHECKSUM_BACKUP_REQUIRED");
    const data = payload.data;
    const cases = data.cases, captures = data.quickCaptures ?? [], folders = payload.appData?.folders ?? data.folders ?? [];
    const sequenceMeta = payload.appData?.sequenceGroupMeta ?? data.sequenceGroupMeta ?? {};
    if (data.legacyEvidence != null && (!Array.isArray(data.legacyEvidence) || data.legacyEvidence.length)) return blocked("LEGACY_EVIDENCE_REVIEW");
    for (const key of ["folders","sequenceGroupMeta"]) {
      if (Object.hasOwn(payload.appData || {},key) && Object.hasOwn(data,key) && !isDeepStrictEqual(payload.appData[key],data[key])) return blocked("WORKSPACE_STRUCTURE_REVIEW");
    }
    if (!uniqueIds(cases) || !uniqueIds(captures) || !uniqueIds(folders) || !object(sequenceMeta)) return blocked("WORKSPACE_STRUCTURE_REVIEW");
    for (const item of cases) for (const key of COLLECTIONS) {
      if (Object.hasOwn(item,key) && !uniqueIds(item[key])) return blocked("RECORD_IDENTITY_REVIEW");
    }
    const ids = new Set();
    for (const source of [...cases,...captures]) for (const {attachment} of attachmentEntriesIn(source)) {
      if (typeof attachment.backupDataUrl === "string") {
        const id = attachment.storage?.imageId || attachment.imageId;
        if (!stableId(id)) return blocked("UNBOUND_ORIGINAL_REVIEW");
        ids.add(id);
      }
    }
    const scan = buildAttachmentInventory({cases,quickCaptures:captures,imageIds:[...ids]});
    const {summary} = scan;
    if (summary.missingStorageIds || verified.attachments.unbound) return blocked("UNBOUND_ORIGINAL_REVIEW");
    if (ids.size !== verified.attachments.uniquePayloadCount ||
        summary.expectedReferences !== verified.attachments.expected ||
        summary.availableReferences !== verified.attachments.included ||
        summary.missingReferences !== verified.attachments.missing) return blocked("ATTACHMENT_COUNTS_REVIEW");
    // All missing exceptions must have stable, unambiguous owner and file IDs.
    const exceptionKeys = new Set();
    for (const row of scan.missingReferences) {
      if (![row.caseId,row.recordId,row.attachmentId,row.imageId].every(stableId)) return blocked("MISSING_REFERENCE_IDENTITY_REVIEW");
      const key = JSON.stringify([row.caseId,row.recordType,row.recordId,row.attachmentId,row.imageId,row.location]);
      if (exceptionKeys.has(key)) return blocked("MISSING_REFERENCE_IDENTITY_REVIEW");
      exceptionKeys.add(key);
    }
    const missingByCollection = Object.fromEntries([...COLLECTIONS,"case","quick-capture"].map(key=>[key,0]));
    for (const row of scan.missingReferences) {
      if (!Object.hasOwn(missingByCollection,row.recordType)) return blocked("MISSING_REFERENCE_IDENTITY_REVIEW");
      missingByCollection[row.recordType]++;
    }
    return {
      outcome: verified.incomplete ? "review-required" : "checks-passed",
      reason: verified.incomplete ? "INCOMPLETE_BACKUP_REVIEW" : null,
      readOnly:true, imported:false, checksumManifest:true, payloadIntegrity:verified.payloadIntegrity,
      caseCount:cases.length, folderCount:folders.length, quickCaptureCount:captures.length,
      unversionedCases:cases.filter(item=>!Number.isSafeInteger(item.revision)||item.revision<1).length,
      recordCounts:Object.fromEntries(COLLECTIONS.map(key=>[key,cases.reduce((count,item)=>count+(item[key]?.length||0),0)])),
      attachments:{ expected:summary.expectedReferences, available:summary.availableReferences, missing:summary.missingReferences,
        missingUniqueBinaries:summary.missingUniqueBinaries, uniquePayloads:ids.size, verifiedUniquePayloads:verified.attachments.verifiedUniquePayloads,
        referenceCount:verified.attachments.referenceCount, missingByCollection },
    };
  } catch { return blocked("BACKUP_CHECK_FAILED"); }
}

// Native file selection only. Read a bounded size from an open read-only
// descriptor, check that it hasn't grown/changed, and do not write anywhere.
export async function loadMigrationSource(path) {
  let handle;
  try {
    handle = await open(path,"r");
    const before = await handle.stat();
    if (!before.isFile() || before.size <= 0 || before.size > MAX_BACKUP_BYTES) return {report:blocked("FILE_SIZE_OR_TYPE")};
    const bytes = Buffer.allocUnsafe(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,Math.min(4*1024*1024,bytes.length-offset),offset);
      if (!bytesRead) return {report:blocked("FILE_CHANGED")};
      offset += bytesRead;
    }
    const tail = await handle.read(Buffer.alloc(1),0,1,offset);
    const after = await handle.stat();
    if (tail.bytesRead || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) return {report:blocked("FILE_CHANGED")};
    const fileSha256 = createHash("sha256").update(bytes).digest("hex");
    let payload;
    try { payload = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)); }
    catch { return {report:blocked("INVALID_JSON")}; }
    const result = await inspectMigrationPayload(payload);
    return {report:{...result, fileBytes:before.size, fileSha256},payload:result.outcome==="blocked"?undefined:payload};
  } catch { return {report:blocked("FILE_READ_FAILED")}; }
  finally { await handle?.close().catch(()=>{}); }
}

// Only this projection is exposed by the welcome-screen preflight.
export async function inspectMigrationFile(path) {
  return (await loadMigrationSource(path)).report;
}
