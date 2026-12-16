import { attachmentSha256, inspectAttachmentDataUrl } from "./attachmentIntegrity.js";
import { createRestoreSession } from "./restoreSession.js";

function createBinaryDataStats() {
  return {
    expected: 0,
    included: 0,
    missing: 0,
    failed: 0,
    missingReferences: [],
  };
}

function finalizeBinaryDataStats(stats) {
  return {
    expected: stats.expected,
    included: stats.included,
    missing: stats.missing,
    failed: stats.failed,
    complete: stats.missing === 0,
    missingReferences: stats.missingReferences,
  };
}

function recordMissingBinary(stats, att, imageId, reason) {
  stats.missing += 1;
  if (reason === "failed") stats.failed += 1;
  stats.missingReferences.push({
    attachmentId: att?.id || "",
    name: att?.name || "",
    imageId,
    reason,
  });
}

// One read and one sequential hash per unique binary in a backup. Preserve
// reference-level counts for compatibility with the existing backup contract.
function createBackupBinaryReader(getImageById) {
  const cache = new Map();
  let queue = Promise.resolve();
  return (imageId) => {
    if (!cache.has(imageId)) {
      const reading = queue.then(async () => {
        const stored = await getImageById(imageId);
        if (!stored?.dataUrl) return null;
        return { dataUrl: stored.dataUrl, sha256: await attachmentSha256(stored.dataUrl) };
      });
      cache.set(imageId, reading);
      queue = reading.catch(() => {});
    }
    return cache.get(imageId);
  };
}

export async function buildFullBackupAttachment(att, { getImageById, binaryDataStats, readBackupBinary } = {}) {
  if (!att) return att;
  const cloned = { ...att };
  // Never reuse stale backup-only bytes or a previous digest.
  delete cloned.backupDataUrl;
  delete cloned.backupSha256;
  const imageId = att.storage?.imageId || att.imageId;
  if (!imageId && att.storage?.type === "indexeddb") {
    if (binaryDataStats) {
      binaryDataStats.expected += 1;
      recordMissingBinary(binaryDataStats, att, "", "missing-storage-id");
    }
    return cloned;
  }
  if (imageId) {
    if (binaryDataStats) binaryDataStats.expected += 1;
    try {
      const stored = await (readBackupBinary || createBackupBinaryReader(getImageById))(imageId);
      if (stored) {
        inspectAttachmentDataUrl(stored.dataUrl, att);
        cloned.backupDataUrl = stored.dataUrl;
        cloned.backupSha256 = stored.sha256;
        if (binaryDataStats) binaryDataStats.included += 1;
      } else if (binaryDataStats) {
        recordMissingBinary(binaryDataStats, att, imageId, "missing");
      }
    } catch (error) {
      if (binaryDataStats) {
        recordMissingBinary(binaryDataStats, att, imageId, "failed");
      } else {
        throw error;
      }
    }
  }
  return cloned;
}

export async function buildFullBackupRecord(record, deps = {}) {
  if (!record) return record;

  const cloned = { ...record };

  cloned.attachments = await Promise.all(
    (record.attachments || []).map((att) => buildFullBackupAttachment(att, deps))
  );

  if (record.availability?.digital?.files) {
    cloned.availability = {
      ...record.availability,
      digital: {
        ...record.availability.digital,
        files: await Promise.all(
          (record.availability.digital.files || []).map((att) => buildFullBackupAttachment(att, deps))
        ),
      },
    };
  }

  return cloned;
}

export async function buildFullBackupCase(caseItem, deps = {}) {
  if (!caseItem) return caseItem;

  const cloned = { ...caseItem };

  cloned.evidence = await Promise.all(
    (caseItem.evidence || []).map((record) => buildFullBackupRecord(record, deps))
  );

  cloned.incidents = await Promise.all(
    (caseItem.incidents || []).map((record) => buildFullBackupRecord(record, deps))
  );

  cloned.tasks = await Promise.all(
    (caseItem.tasks || []).map((record) => buildFullBackupRecord(record, deps))
  );

  cloned.strategy = await Promise.all(
    (caseItem.strategy || []).map((record) => buildFullBackupRecord(record, deps))
  );

  cloned.watchItems = await Promise.all(
    (caseItem.watchItems || []).map((record) => buildFullBackupRecord(record, deps))
  );

  cloned.documents = await Promise.all(
    (caseItem.documents || []).map((doc) => buildFullBackupRecord(doc, deps))
  );

  return cloned;
}

export async function buildFullBackupQuickCapture(capture, deps = {}) {
  if (!capture) return capture;

  const cloned = { ...capture };

  cloned.attachments = await Promise.all(
    (capture.attachments || []).map((att) => buildFullBackupAttachment(att, deps))
  );

  return cloned;
}

export async function restoreFullBackupAttachment(att, ownerId, deps = {}) {
  const { restoreStats, requireCompleteBinaries = false } = deps;
  if (!att) return att;

  const cloned = { ...att };
  const binaryReference = att.storage?.imageId || att.imageId;
  const recordFailure = (error) => {
    if (restoreStats && Array.isArray(restoreStats.failedAttachments)) {
      restoreStats.failedAttachments.push({
        ownerId: ownerId || "",
        attachmentId: att?.id || "",
        name: att?.name || "",
      });
    }
    // A failed restore must never move backup-only bytes into canonical case
    // data. The original backup remains the recovery source for partial imports.
    delete cloned.backupDataUrl;
    delete cloned.backupSha256;
    if (requireCompleteBinaries) {
      const failure = new Error(`Complete backup restore could not restore required attachment binary: ${att?.id || binaryReference || "unknown attachment"}.`);
      failure.cause = error;
      throw failure;
    }
  };

  const session = deps.restoreSession || createRestoreSession(deps, [{ attachments: [att] }]);
  if (!session.hasPayload(att)) {
    if (binaryReference) {
      recordFailure(new Error("Backup payload does not contain the referenced attachment binary."));
    }
    return cloned;
  }

  try {
    const imageId = await session.restore(att, ownerId);

    cloned.storage = {
      ...(cloned.storage || {}),
      type: "indexeddb",
      imageId,
    };
    if (Object.hasOwn(cloned, "imageId")) cloned.imageId = imageId;
    // Remove backupDataUrl after restoring to keep the attachment clean
    delete cloned.backupDataUrl;
    delete cloned.backupSha256;
  } catch (err) {
    recordFailure(err);
    console.error("Failed to restore attachment to IndexedDB", att?.id, err);
  }

  return cloned;
}

export async function restoreFullBackupRecord(record, deps = {}) {
  deps = { ...deps, restoreSession: deps.restoreSession || createRestoreSession(deps, [record]) };
  if (!record) return record;

  const cloned = { ...record };
  const ownerId = record.id || deps.generateId();

  if (Object.hasOwn(record, "attachments")) {
    cloned.attachments = await Promise.all(
      (record.attachments || []).map((att) => restoreFullBackupAttachment(att, ownerId, deps))
    );
  }

  if (record.availability?.digital?.files) {
    cloned.availability = {
      ...record.availability,
      digital: {
        ...record.availability.digital,
        files: await Promise.all(
          (record.availability.digital.files || []).map((att) =>
            restoreFullBackupAttachment(att, ownerId, deps)
          )
        ),
      },
    };
  }

  return cloned;
}

export async function restoreFullBackupDocument(doc, deps = {}) {
  return restoreFullBackupRecord(doc, deps);
}

export async function restoreFullBackupCase(caseItem, deps = {}) {
  deps = { ...deps, restoreSession: deps.restoreSession || createRestoreSession(deps, [caseItem]) };
  if (!caseItem) return caseItem;

  const cloned = { ...caseItem };
  const scopedDeps = deps;

  if (Object.hasOwn(caseItem, "evidence")) cloned.evidence = await Promise.all((caseItem.evidence || []).map((record) => restoreFullBackupRecord(record, scopedDeps)));
  if (Object.hasOwn(caseItem, "incidents")) cloned.incidents = await Promise.all((caseItem.incidents || []).map((record) => restoreFullBackupRecord(record, scopedDeps)));
  if (Object.hasOwn(caseItem, "tasks")) cloned.tasks = await Promise.all((caseItem.tasks || []).map((record) => restoreFullBackupRecord(record, scopedDeps)));
  if (Object.hasOwn(caseItem, "strategy")) cloned.strategy = await Promise.all((caseItem.strategy || []).map((record) => restoreFullBackupRecord(record, scopedDeps)));
  if (Object.hasOwn(caseItem, "watchItems")) cloned.watchItems = await Promise.all((caseItem.watchItems || []).map((record) => restoreFullBackupRecord(record, scopedDeps)));
  if (Object.hasOwn(caseItem, "documents")) cloned.documents = await Promise.all((caseItem.documents || []).map((doc) => restoreFullBackupDocument(doc, scopedDeps)));

  return cloned;
}

export async function restoreFullBackupQuickCapture(capture, deps = {}) {
  deps = { ...deps, restoreSession: deps.restoreSession || createRestoreSession(deps, [capture]) };
  if (!capture) return capture;

  const cloned = { ...capture };
  const ownerId = capture.id || deps.generateId();

  if (Object.hasOwn(capture, "attachments")) {
    cloned.attachments = await Promise.all(
      (capture.attachments || []).map((att) => restoreFullBackupAttachment(att, ownerId, deps))
    );
  }

  return cloned;
}

export async function buildFullBackupAllPayload({
  cases = [],
  quickCaptures = [],
  folders = [],
  sequenceGroupMeta = {},
  selectedCaseId = null,
  activeTab = "overview",
} = {}, deps = {}) {
  const binaryDataStats = createBinaryDataStats();
  const backupFolders = Array.isArray(folders) ? folders : [];
  const backupDeps = { ...deps, binaryDataStats, readBackupBinary: createBackupBinaryReader(deps.getImageById) };
  const backupCases = await Promise.all((cases || []).map((caseItem) => buildFullBackupCase(caseItem, backupDeps)));
  const backupQuickCaptures = await Promise.all((quickCaptures || []).map((capture) => buildFullBackupQuickCapture(capture, backupDeps)));
  const binaryData = finalizeBinaryDataStats(binaryDataStats);

  return {
    app: "proveit",
    contractVersion: "2.0",
    attachmentIntegrity: "sha256-v1",
    exportType: "FULL_BACKUP_ALL",
    exportedAt: new Date().toISOString(),
    importable: true,
    includesBinaryData: binaryData.complete,
    binaryData,
    metadata: {
      caseCount: backupCases.length,
      quickCaptureCount: backupQuickCaptures.length,
      folderCount: backupFolders.length,
    },
    appData: {
      folders: backupFolders,
      sequenceGroupMeta,
    },
    data: {
      cases: backupCases,
      quickCaptures: backupQuickCaptures,
      folders: backupFolders,
      selectedCaseId,
      activeTab,
    },
  };
}

export async function buildFullBackupCasePayload({
  caseItem,
  selectedCaseId = null,
  activeTab = "overview",
} = {}, deps = {}) {
  if (!caseItem) {
    throw new Error("caseItem is required for FULL_BACKUP_CASE");
  }

  const binaryDataStats = createBinaryDataStats();
  const backupCase = await buildFullBackupCase(caseItem, { ...deps, binaryDataStats, readBackupBinary: createBackupBinaryReader(deps.getImageById) });
  const finalBinaryData = finalizeBinaryDataStats(binaryDataStats);

  return {
    app: "proveit",
    contractVersion: "2.0",
    attachmentIntegrity: "sha256-v1",
    exportType: "FULL_BACKUP_CASE",
    exportedAt: new Date().toISOString(),
    importable: true,
    includesBinaryData: finalBinaryData.complete,
    binaryData: finalBinaryData,
    data: {
      cases: [backupCase],
      selectedCaseId: selectedCaseId ?? caseItem.id,
      activeTab,
    },
  };
}
