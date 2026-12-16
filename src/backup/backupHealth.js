// A binary completeness result only describes the references in a payload;
// it cannot establish that an unexpectedly empty database was backed up.
export function getFullBackupBlockReason(cases, rescue) {
  if (!Array.isArray(cases)) return "Full backup blocked: could not read the saved case collection.";
  if (cases.length > 0) return "";
  return rescue?.available && rescue.caseCount > 0
    ? "Full backup blocked: IndexedDB has no cases, but a Rescue Snapshot exists. Download the Rescue Snapshot or restore a known good backup first."
    : "Full backup blocked: no saved cases were found. Check Storage Diagnostics before relying on a backup.";
}

export function normalizeFullBackupMeta(meta) {
  if (!meta || typeof meta !== "object") return null;
  if (meta.exportType === "FULL_BACKUP_ALL" && meta.caseCount === 0) {
    return { ...meta, complete: false, empty: true };
  }
  return meta;
}

export function canWriteRescueSnapshot(sourceCases, databaseCaseCount, previousSnapshot, databaseImageCount) {
  if (!Array.isArray(sourceCases) || sourceCases.length === 0 || !Number.isInteger(databaseCaseCount) || databaseCaseCount !== sourceCases.length) return false;
  // A structure-only recovery must not replace the only prior snapshot that
  // still describes the attachment inventory. Keep it until binaries return.
  if (previousSnapshot?.available && previousSnapshot.imageCount > 0 && databaseImageCount === 0) return false;
  return true;
}
