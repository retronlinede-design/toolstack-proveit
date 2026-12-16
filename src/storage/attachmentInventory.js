import { attachmentEntriesIn, attachmentsIn } from "../backup/attachmentIntegrity.js";

// A presence check over image keys, not a byte-health check. The inventory
// intentionally contains no binary data, lock PIN, record narrative or notes.
export function buildAttachmentInventory({ cases = [], quickCaptures = [], imageIds = [], quickCapturesAvailable = true } = {}) {
  const saved = new Set(imageIds);
  const referenced = new Set();
  const missingIds = new Set();
  const missingReferences = [];
  let expectedReferences = 0;
  let missingStorageIds = 0;
  let availableReferences = 0;
  const casesById = new Map(cases.map(item => [item.id, item]));
  const check = (source, caseItem, rootCollection) => {
    for (const { attachment, record, collection, location } of attachmentEntriesIn(source, rootCollection)) {
      const storageId = attachment.storage?.imageId || attachment.imageId;
      const isUnbound = !storageId && attachment.storage?.type === "indexeddb";
      if (!storageId && !isUnbound) continue;
      expectedReferences++;
      if (storageId) {
        referenced.add(storageId);
        if (saved.has(storageId)) {
          availableReferences++;
          continue;
        }
        missingIds.add(storageId);
      } else {
        missingStorageIds++;
      }
      missingReferences.push({
        caseId: caseItem?.id || source.caseId || "",
        caseName: caseItem?.name || caseItem?.title || "",
        caseLocked: !caseItem || /^\d{4,6}$/.test(String(caseItem.privacyLock?.pin || "")),
        recordType: collection,
        recordId: record?.id || "",
        recordTitle: record?.title || record?.name || "",
        attachmentId: attachment.id || "",
        fileName: attachment.name || "",
        fileSize: Number.isSafeInteger(attachment.size) ? attachment.size : null,
        imageId: storageId || "",
        location,
        reason: isUnbound ? "missing-storage-id" : "missing-binary",
      });
    }
  };
  for (const caseItem of cases) check(caseItem, caseItem, "case");
  for (const capture of quickCaptures) check(capture, casesById.get(capture.caseId), "quick-capture");
  return {
    checkedAt: new Date().toISOString(),
    summary: {
      caseCount: cases.length,
      quickCaptureCount: quickCapturesAvailable ? quickCaptures.length : null,
      quickCapturesAvailable,
      expectedReferences,
      availableReferences,
      missingReferences: missingReferences.length,
      missingUniqueBinaries: missingIds.size,
      missingStorageIds,
      uniqueReferencedBinaries: referenced.size,
      storedBinaryKeys: saved.size,
    },
    missingReferences,
  };
}

// Redact locked-case metadata at copy/display time. The ordinary diagnostics
// report only receives summary counts, never this list.
export function visibleMissingAttachmentReport(inventory, unlockedCaseIds = [], currentCaseAccess = null) {
  const unlocked = new Set(unlockedCaseIds);
  const access = Array.isArray(currentCaseAccess) ? new Map(currentCaseAccess.map(item => [item.id, item.locked])) : null;
  const visible = [];
  let hiddenLockedReferences = 0;
  for (const row of inventory?.missingReferences || []) {
    // Also honor case locking/deletion that occurred after the scan.
    if ((access && !access.has(row.caseId)) ||
        ((row.caseLocked || access?.get(row.caseId)) && !unlocked.has(row.caseId))) {
      hiddenLockedReferences++;
      continue;
    }
    const { caseLocked: _caseLocked, ...reference } = row;
    void _caseLocked;
    visible.push(reference);
  }
  return { checkedAt: inventory?.checkedAt ?? null, summary: inventory?.summary ?? null, hiddenLockedReferences, missingReferences: visible };
}

export function collectEmbeddedCaseImageIds(caseItem) {
  const imageIds = new Set();
  for (const attachment of attachmentsIn(caseItem)) {
    const imageId = attachment?.storage?.imageId || attachment?.imageId;
    if (imageId) imageIds.add(imageId);
  }
  return imageIds;
}
