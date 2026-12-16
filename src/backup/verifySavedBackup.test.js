import test from "node:test";
import assert from "node:assert/strict";
import { buildFullBackupAllPayload, buildFullBackupCasePayload } from "./fullBackup.js";
import { verifySavedBackup, verifySavedBackupFile } from "./verifySavedBackup.js";
import { buildAttachmentInventory, visibleMissingAttachmentReport } from "../storage/attachmentInventory.js";

const fileBytes = "data:application/pdf;base64,YWJj";
const file = { id: "att", name: "file.pdf", size: 3, storage: { type: "indexeddb", imageId: "image" } };
const caseItem = { id: "case", name: "Synthetic", revision: 3, documents: [{ id: "doc", attachments: [file] }] };
const make = async (dataUrl = fileBytes, cases = [caseItem]) => buildFullBackupAllPayload({ cases, folders: [{ id: "folder", name: "Folder" }] }, { getImageById: async () => ({ dataUrl }) });

test("valid saved file is independently checked without access to a live workspace", async () => {
  const payload = await make();
  const result = await verifySavedBackupFile({ name: "backup.json", text: async () => JSON.stringify(payload) });
  assert.equal(result.ok, true);
  assert.equal(result.caseCount, 1);
  assert.equal(result.folderCount, 1);
  assert.equal(result.incomplete, false);
  assert.equal(result.attachments.expected, 1);
  assert.equal(result.attachments.included, 1);
  assert.equal(result.attachments.verifiedUniquePayloads, 1);
  assert.equal(result.restoreTested, false);
  assert.doesNotMatch(JSON.stringify(result), /backupDataUrl|Synthetic|file.pdf|image"/);
});

test("checksum alteration, false manifest counts, empty backup and invalid JSON are distinguished", async () => {
  const altered = await make();
  altered.data.cases[0].documents[0].attachments[0].backupDataUrl = "data:application/pdf;base64,YWJk";
  assert.match((await verifySavedBackup(altered)).reason, /checksum verification failed/i);
  const counts = await make();
  counts.binaryData.expected = 20;
  assert.match((await verifySavedBackup(counts)).reason, /counts/);
  const workspaceCounts = await make();
  workspaceCounts.metadata.caseCount = 99;
  assert.match((await verifySavedBackup(workspaceCounts)).reason, /workspace counts/);
  const empty = await verifySavedBackup(await make(fileBytes, []));
  assert.equal(empty.empty, true);
  assert.equal(empty.incomplete, true);
  assert.equal((await verifySavedBackupFile({ text: async () => "not JSON" })).ok, false);
});

test("partial backup is readable but not complete; legacy checksums are not invented", async () => {
  const partial = await make(null);
  const verified = await verifySavedBackup(partial);
  assert.equal(verified.ok, true);
  assert.equal(verified.incomplete, true);
  assert.equal(verified.attachments.missing, 1);
  const legacy = await make();
  delete legacy.attachmentIntegrity;
  delete legacy.data.cases[0].documents[0].attachments[0].backupSha256;
  const legacyResult = await verifySavedBackup(legacy);
  assert.equal(legacyResult.ok, true);
  assert.equal(legacyResult.checksumManifest, false);
  assert.equal(legacyResult.payloadIntegrity, "legacy-transport-checked");
  assert.equal(legacyResult.attachments.verifiedUniquePayloads, 0);
});

test("selected-case backup is clearly scoped and generic exports cannot claim full verification", async () => {
  const payload = await buildFullBackupCasePayload({ caseItem }, { getImageById: async () => ({ dataUrl: fileBytes }) });
  assert.equal((await verifySavedBackup(payload)).scope, "selected-case");
  assert.equal((await verifySavedBackup({ cases: [caseItem] })).ok, false);
});

test("file-only recovery comparison finds exact missing reference without modifying case records", async () => {
  const live = { ...caseItem, revision: 99 };
  const missing = visibleMissingAttachmentReport(buildAttachmentInventory({ cases: [live] })).missingReferences;
  const before = structuredClone(live);
  const result = await verifySavedBackup(await make(), { missingReferences: missing });
  assert.equal(result.recoveryMatches.matchingReferences, 1);
  assert.equal(result.recoveryMatches.matchingUniqueFiles, 1);
  assert.deepEqual(live, before);
  const wrong = await verifySavedBackup(await make(), { missingReferences: [{ ...missing[0], attachmentId: "other" }] });
  assert.equal(wrong.recoveryMatches.matchingReferences, 0);
  const wrongSize = await verifySavedBackup(await make(), { missingReferences: [{ ...missing[0], fileSize: 999 }] });
  assert.equal(wrongSize.recoveryMatches.matchingReferences, 0);
  const incomplete = await verifySavedBackup(await make(null), { missingReferences: missing });
  assert.equal(incomplete.recoveryMatches.matchingReferences, 0);
});

test("unbound IndexedDB originals are counted missing in new backup verification", async () => {
  const payload = await make(fileBytes, [{ id: "case", name: "Case", documents: [{ id: "doc", attachments: [{ id: "att", storage: { type: "indexeddb" } }] }] }]);
  assert.equal(payload.binaryData.complete, false);
  const result = await verifySavedBackup(payload);
  assert.equal(result.ok, true);
  assert.equal(result.attachments.unbound, 1);
  assert.equal(result.incomplete, true);
});
