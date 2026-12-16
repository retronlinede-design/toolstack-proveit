import { attachmentSourceId as sourceId, attachmentsIn, inspectBackupAttachments, inspectAttachmentDataUrl, attachmentSha256 } from "./attachmentIntegrity.js";

export function createRestoreSession({ addImage, generateId, deleteImages, deferWrites = false } = {}, sources = []) {
  const { payloads } = inspectBackupAttachments(sources);
  const pending = new Map();
  const created = new Set();
  const committed = new Set();
  const staged = new Map();
  let closed = false;

  // Hash each unique original once, in a bounded-memory sequence.
  let hashQueue = Promise.resolve();

  return {
    hasPayload(attachment) {
      return Object.hasOwn(attachment, "backupDataUrl") || payloads.has(sourceId(attachment) || attachment);
    },
    async restore(attachment, ownerId) {
      if (closed) throw new Error("Restore session is closed.");
      const key = sourceId(attachment) || attachment;
      const payload = payloads.get(key) || { dataUrl: attachment.backupDataUrl, sha256: attachment.backupSha256 };
      const { dataUrl, sha256 } = payload;
      inspectAttachmentDataUrl(dataUrl, attachment);
      if (!pending.has(key)) {
        // The promise is registered before any asynchronous write completes.
        pending.set(key, (async () => {
          if (sha256) {
            const verification = hashQueue.then(async () => {
              if (await attachmentSha256(dataUrl) !== sha256) throw new Error("Attachment checksum verification failed.");
            });
            hashQueue = verification.catch(() => {});
            await verification;
          }
          for (let attempt = 0; attempt < 10; attempt += 1) {
            const id = generateId();
            if (deferWrites) {
              const image = { id, evidenceId: ownerId || null, dataUrl, createdAt: attachment.createdAt || new Date().toISOString() };
              if (staged.has(id)) continue;
              staged.set(id, image);
              created.add(id);
              return id;
            }
            try {
              await addImage({ id, evidenceId: ownerId || null, dataUrl, createdAt: attachment.createdAt || new Date().toISOString() });
              created.add(id);
              return id;
            } catch (error) {
              // Atomic add rejects even a concurrent collision; never fall back to put.
              if (error?.name !== "ConstraintError") throw error;
            }
          }
          throw new Error("Could not allocate a fresh restore image ID.");
        })());
      }
      return pending.get(key);
    },
    commit(value) {
      for (const attachment of attachmentsIn(value)) {
        const id = attachment?.storage?.imageId;
        if (created.has(id)) committed.add(id);
      }
    },
    stagedImages() {
      return [...staged.values()];
    },
    async cleanup() {
      closed = true;
      // Promise.all in callers may reject while other binary writes are in flight.
      await Promise.allSettled([...pending.values()]);
      // Deferred images only exist in memory until the caller's single
      // IndexedDB transaction commits, so there is nothing to compensate here.
      if (deferWrites) return;
      const disposable = [...created].filter((id) => !committed.has(id));
      if (disposable.length) await deleteImages(disposable);
      for (const id of disposable) created.delete(id);
    },
  };
}
