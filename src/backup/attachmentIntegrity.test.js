import test from "node:test";
import assert from "node:assert/strict";
import { inspectAttachmentDataUrl, attachmentSha256 } from "./attachmentIntegrity.js";
import { buildFullBackupAllPayload, restoreFullBackupCase } from "./fullBackup.js";
import { preflightBackupPayload, validateBackupBinaryIntegrity } from "./importPreflight.js";
import { buildImportPreview } from "./importPreview.js";
import { createRestoreSession } from "./restoreSession.js";

const original = "data:application/octet-stream;base64,YWJj";
const changed = "data:application/octet-stream;base64,YWJk";
const att = (id = "A") => ({ id, size: 3, storage: { type: "indexeddb", imageId: "file" } });
const caseItem = (revision = 7) => ({ id: "case", name: "Synthetic", revision, evidence: [{ id: "record", attachments: [att()] }] });
const exportBackup = (dataUrl = original) => buildFullBackupAllPayload({ cases: [caseItem()] }, { getImageById: async () => ({ dataUrl }) });

test("valid binary transport checks exact length and hashes original bytes", async () => {
  assert.equal(inspectAttachmentDataUrl(original, { size: 3 }).byteLength, 3);
  assert.equal(await attachmentSha256(original), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(inspectAttachmentDataUrl("data:application/octet-stream;base64,").byteLength, 0);
  assert.throws(() => inspectAttachmentDataUrl(original, { size: 4 }), /length/);
  for (const invalid of ["not a data URL", "data:x;base64,AA", "data:x;base64,AB==", "data:x;base64,AA=A", "data:x;base64,AA?="]) {
    assert.throws(() => inspectAttachmentDataUrl(invalid), /payload/);
  }
});

test("malformed or truncated data can never be reported as a complete backup", async () => {
  for (const dataUrl of ["truthy but invalid", "data:application/octet-stream;base64,YQ=="]) {
    const payload = await exportBackup(dataUrl);
    assert.equal(payload.binaryData.complete, false);
    assert.equal(payload.binaryData.included, 0);
    assert.equal(payload.binaryData.missing, 1);
    assert.equal(payload.binaryData.failed, 1);
    assert.equal(payload.data.cases[0].evidence[0].attachments[0].backupDataUrl, undefined);
  }
});

test("new backup reads shared original once and records digests on all references", async () => {
  const first = caseItem();
  first.evidence[0].availability = { digital: { files: [att("B")] } };
  let reads = 0;
  const payload = await buildFullBackupAllPayload({ cases: [first], quickCaptures: [{ id: "capture", attachments: [att("C")] }] }, { getImageById: async () => { reads++; return { dataUrl: original }; } });
  assert.equal(reads, 1);
  assert.equal(payload.attachmentIntegrity, "sha256-v1");
  assert.equal(payload.binaryData.included, 3);
  const preflight = preflightBackupPayload(payload);
  assert.equal(preflight.ok, true);
  assert.equal((await validateBackupBinaryIntegrity(payload, preflight)).ok, true);
});

test("same-length changed bytes or omitted required digest fail before restore", async () => {
  const payload = await exportBackup();
  const attachment = payload.data.cases[0].evidence[0].attachments[0];
  attachment.backupDataUrl = changed;
  const preflight = preflightBackupPayload(payload);
  assert.equal(preflight.ok, true);
  assert.match((await validateBackupBinaryIntegrity(payload, preflight)).reason, /checksum verification failed/i);
  const session = createRestoreSession({ deferWrites: true, generateId: () => "fresh" }, payload.data.cases);
  const errors = console.error;
  console.error = () => {};
  try {
    await assert.rejects(restoreFullBackupCase(payload.data.cases[0], { restoreSession: session, requireCompleteBinaries: true }), /Complete backup restore/);
    assert.equal(session.stagedImages().length, 0);
  } finally { console.error = errors; await session.cleanup(); }
  delete attachment.backupSha256;
  assert.match(preflightBackupPayload(payload).reason, /missing its required checksum/);
});

test("legacy valid binaries remain importable; falsely complete backups with missing bytes do not", async () => {
  const payload = await exportBackup();
  delete payload.attachmentIntegrity;
  const attachment = payload.data.cases[0].evidence[0].attachments[0];
  delete attachment.backupSha256;
  assert.equal(preflightBackupPayload(payload).ok, true);
  assert.equal((await validateBackupBinaryIntegrity(payload, preflightBackupPayload(payload))).ok, true);
  delete attachment.backupDataUrl;
  assert.match(preflightBackupPayload(payload).reason, /missing attachment binaries/);
  payload.binaryData.complete = false;
  payload.includesBinaryData = false;
  assert.equal(preflightBackupPayload(payload).ok, true);
});

test("older or unversioned imports cannot replace a current case, but can restore into an empty workspace", async () => {
  const payload = await exportBackup();
  const current = caseItem(9);
  current.description = "Newer information";
  assert.equal(buildImportPreview(payload, { cases: [current] }).ok, false);
  assert.match(preflightBackupPayload(payload, { existingCases: [current] }).reason, /older or unversioned/);
  assert.equal(preflightBackupPayload(payload, { existingCases: [] }).ok, true);
  delete payload.data.cases[0].revision;
  assert.equal(preflightBackupPayload(payload, { existingCases: [current] }).ok, false);
  assert.equal(preflightBackupPayload({ cases: [payload.data.cases[0]] }, { existingCases: [current] }).ok, false);
  assert.equal(preflightBackupPayload(payload, { existingCases: [] }).ok, true);
});
