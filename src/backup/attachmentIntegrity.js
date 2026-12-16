// ProveIt originals are stored as FileReader base64 data URLs. This checks
// transport integrity, not the truth/authenticity or safety of file contents.
export function inspectAttachmentDataUrl(dataUrl, attachment = {}) {
  if (typeof dataUrl !== "string") throw new Error("Attachment payload is not a data URL.");
  const comma = dataUrl.indexOf(",");
  if (comma < 0 || !/^data:[^,\r\n]*;base64$/i.test(dataUrl.slice(0, comma))) {
    throw new Error("Attachment payload is not a base64 data URL.");
  }
  const bytes = dataUrl.slice(comma + 1);
  const padding = bytes.endsWith("==") ? 2 : bytes.endsWith("=") ? 1 : 0;
  const content = bytes.slice(0, bytes.length - padding);
  if (bytes.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(content) ||
      (padding && bytes.length < 4)) {
    throw new Error("Attachment payload contains invalid base64.");
  }
  // Reject noncanonical/truncated final groups as well as illegal characters.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  if ((padding === 2 && alphabet.indexOf(content.at(-1)) % 16 !== 0) ||
      (padding === 1 && alphabet.indexOf(content.at(-1)) % 4 !== 0)) {
    throw new Error("Attachment payload contains invalid base64 padding.");
  }
  const byteLength = bytes.length / 4 * 3 - padding;
  // Older normalized records can have zero/absent size as an unknown size.
  if (Number.isSafeInteger(attachment.size) && attachment.size > 0 && attachment.size !== byteLength) {
    throw new Error("Attachment payload length does not match the recorded file size.");
  }
  return { bytes, byteLength };
}

export async function attachmentSha256(dataUrl, attachment = {}) {
  const { bytes, byteLength } = inspectAttachmentDataUrl(dataUrl, attachment);
  // Decode in small chunks to avoid allocating a second full-size binary string.
  const decoded = new Uint8Array(byteLength);
  const chunkLength = 65536;
  let offset = 0;
  for (let index = 0; index < bytes.length; index += chunkLength) {
    const chunk = atob(bytes.slice(index, index + chunkLength));
    for (let i = 0; i < chunk.length; i++) decoded[offset++] = chunk.charCodeAt(i);
  }
  const digest = await crypto.subtle.digest("SHA-256", decoded);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const attachmentSourceId = (attachment) => attachment?.storage?.imageId || attachment?.imageId || attachment?.id;

// A single traversal supplies both the binary references and their owners.
// Do not scan arbitrary strings or unrelated metadata as file references.
export function attachmentEntriesIn(value, collection = "root") {
  const entries = [];
  for (const [location, list] of [
    ["attachments", value?.attachments],
    ["availability.digital.files", value?.availability?.digital?.files],
  ]) {
    if (Array.isArray(list)) {
      for (const attachment of list) {
        if (attachment && typeof attachment === "object") entries.push({ attachment, record: value, collection, location });
      }
    }
  }
  for (const recordCollection of ["evidence", "incidents", "tasks", "strategy", "watchItems", "documents"]) {
    if (Array.isArray(value?.[recordCollection])) {
      for (const record of value[recordCollection]) entries.push(...attachmentEntriesIn(record, recordCollection));
    }
  }
  return entries;
}

export function attachmentsIn(value) {
  return attachmentEntriesIn(value).map(({ attachment }) => attachment);
}

// Index and validate all inline payloads before any restore writes. Older
// backups without digests remain supported; they cannot prove original bytes.
export function inspectBackupAttachments(sources, { requireCompleteBinaries = false, requireChecksums = false } = {}) {
  const attachments = sources.flatMap(attachmentsIn);
  const payloads = new Map();
  for (const attachment of attachments) {
    const key = attachmentSourceId(attachment) || attachment;
    if (Object.hasOwn(attachment, "backupDataUrl")) {
      if (requireChecksums && !Object.hasOwn(attachment, "backupSha256")) throw new Error("Attachment payload is missing its required checksum.");
      inspectAttachmentDataUrl(attachment.backupDataUrl, attachment);
      const previous = payloads.get(key);
      if (previous && previous.dataUrl !== attachment.backupDataUrl) {
        throw new Error("Conflicting backup bytes for one imported image ID.");
      }
      payloads.set(key, { dataUrl: attachment.backupDataUrl, sha256: previous?.sha256 });
    }
  }
  let missing = 0;
  let expected = 0;
  let included = 0;
  let unbound = 0;
  for (const attachment of attachments) {
    const key = attachmentSourceId(attachment) || attachment;
    const payload = payloads.get(key);
    const imageId = attachment.storage?.imageId || attachment.imageId;
    if (imageId) {
      expected++;
      if (payload) included++;
    } else if (attachment.storage?.type === "indexeddb") {
      expected++;
      unbound++;
      if (payload) included++;
    }
    if (!payload) {
      if (Object.hasOwn(attachment, "backupSha256")) throw new Error("Attachment checksum has no payload.");
      if (imageId || attachment.storage?.type === "indexeddb") missing++;
      continue;
    }
    inspectAttachmentDataUrl(payload.dataUrl, attachment);
    if (Object.hasOwn(attachment, "backupSha256")) {
      const digest = attachment.backupSha256;
      if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) throw new Error("Invalid attachment checksum.");
      if (payload.sha256 && payload.sha256 !== digest) throw new Error("Conflicting attachment checksums.");
      payload.sha256 = digest;
    }
  }
  if (requireCompleteBinaries && (missing || unbound)) {
    throw new Error("Backup declares completeness but contains missing attachment binaries.");
  }
  return { payloads, missing, expected, included, unbound, referenceCount: attachments.length };
}

export async function verifyBackupAttachmentHashes(sources, options) {
  const { payloads, ...summary } = inspectBackupAttachments(sources, options);
  let verifiedUniquePayloads = 0;
  // Sequential hashing bounds additional decoded-byte memory to one file.
  for (const { dataUrl, sha256 } of payloads.values()) {
    if (sha256) {
      if (await attachmentSha256(dataUrl) !== sha256) throw new Error("Attachment checksum verification failed. The backup has not been imported.");
      verifiedUniquePayloads++;
    }
  }
  return { ...summary, uniquePayloadCount: payloads.size, verifiedUniquePayloads };
}
