// Generated records only. Never accepts personal records, paths or credentials.
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { generateIdentity, identityToRecipient } from "age-encryption";
import Database from "better-sqlite3-multiple-ciphers";
import { createReadStream, existsSync, mkdirSync, openSync, closeSync, fsyncSync, writeFileSync,
  readFileSync, readSync, writeSync, copyFileSync, renameSync, rmSync, statSync, constants, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { buildFullBackupAllPayload } from "../../src/backup/fullBackup.js";
import { assert, createKeyEnvelopes, unlockEnvelope } from "./securityPrimitives.mjs";
import { createEncryptedWorkspaceAdapter, WORKSPACE_KEY_FORMAT } from "./encryptedWorkspaceProvider.mjs";

const MARKER = "PROVEIT-GENERATED-05B-RECORD-AND-ORIGINAL";
const DB_FILE = "vault.sqlite";
const PASSWORD_FILE = "password-key.age";
const RECOVERY_FILE = "recovery-key.age";
const COMPLETE = "complete.json";
const FILES = Object.freeze([DB_FILE, PASSWORD_FILE, RECOVERY_FILE]);
const FORMAT = "PROVEIT-05B-SYNTHETIC-CHECKPOINT-v1";
const newKey = () => randomBytes(32).toString("hex");
const clean = value => JSON.parse(JSON.stringify(value, (key, item) => ["backupDataUrl", "backupSha256"].includes(key) ? undefined : item));
const eq = (a, b, message) => assert(isDeepStrictEqual(a, b), message);
function dir(parent, name) {
  const path = join(parent, name); mkdirSync(path, { mode: 0o700 }); return path;
}
function flush(path) {
  const fd = openSync(path, "r+"); try { fsyncSync(fd); } finally { closeSync(fd); }
}
function writeExclusive(path, bytes) {
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 }); flush(path);
}
async function hashFile(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function assertNoSecrets(path, secrets) {
  const needles = secrets.map(secret => Buffer.from(secret));
  const tailLength = Math.max(...needles.map(b => b.length)) - 1;
  let tail = Buffer.alloc(0);
  for await (const chunk of createReadStream(path)) {
    const bytes = Buffer.concat([tail, chunk]);
    for (const needle of needles) assert(!bytes.includes(needle), "A generated plaintext marker or test secret was found on disk.");
    tail = bytes.subarray(Math.max(0, bytes.length - tailLength));
  }
}
async function reject(operation, message, expected = null) {
  let failed = false;
  try { await operation(); } catch (error) { failed = !expected || expected.test(String(error?.message || "")); }
  assert(failed, message);
}
function attachment(id, imageId, size) {
  return { id, name: MARKER + "-attachment-" + id + ".bin", size, storage: { type: "indexeddb", imageId } };
}

async function generateFullBackup(scale) {
  const fileCount = scale ? 81 : 2;
  const references = scale ? 158 : 4;
  const caseCount = scale ? 10 : 2;
  const size = scale ? 1_500_000 : 128;
  const files = new Map(Array.from({ length: fileCount }, (_, i) => {
    const bytes = Buffer.alloc(size, i + 1);
    Buffer.from(MARKER + "-original-" + i).copy(bytes);
    return ["generated-image-" + i, { dataUrl: "data:application/octet-stream;base64," + bytes.toString("base64") }];
  }));
  const cases = Array.from({ length: caseCount }, (_, i) => {
    const id = "generated-case-" + String(i).padStart(2, "0");
    const incidentId = id + "-incident", partyId = id + "-party", issueId = id + "-issue";
    const entry = (kind, extra = {}) => ({ id: id + "-" + kind, title: MARKER + "-" + kind, attachments: [], ...extra });
    return { id, name: MARKER + "-case-" + i, revision: i + 7, documents: [], tasks: [],
      incidents: [entry("incident", { linkedPartyIds: [partyId], issueIds: [issueId] })],
      evidence: [entry("evidence", { linkedIncidentIds: [incidentId] })],
      strategy: [entry("strategy", { linkedIncidentIds: [incidentId] })],
      watchItems: [entry("watch")], ledger: [entry("ledger")], parties: [entry("party")],
      issues: [entry("issue")], goals: [entry("goal")], legacyCustomField: { untouched: true, source: MARKER } };
  });
  for (let n = 0; n < references - 2; n++) {
    cases[n % caseCount].documents.push({
      id: "generated-document-" + n, title: MARKER + "-doc-" + n,
      linkedIncidentIds: [cases[n % caseCount].incidents[0].id],
      attachments: [attachment("generated-att-" + n, "generated-image-" + n % fileCount, size)],
    });
  }
  cases[0].tasks.push({ id: "generated-retired-task", title: MARKER + "-retired-task",
    status: "done", linkedIncidentIds: [cases[0].incidents[0].id],
    attachments: [attachment("generated-missing-att", "generated-missing-original", size)] });
  const workspace = {
    cases, folders: Array.from({ length: 4 }, (_, i) => ({ id: "generated-folder-" + i, name: MARKER + "-folder-" + i })),
    quickCaptures: [{ id: "generated-capture", caseId: cases[0].id, attachments: [attachment("generated-capture-att", "generated-image-0", size)] }],
    sequenceGroupMeta: { sample: { label: MARKER + "-sequence" } }, selectedCaseId: cases[0].id, activeTab: "documents",
  };
  return { payload: await buildFullBackupAllPayload(workspace, { getImageById: async id => files.get(id) }), files, references, caseCount };
}
async function compareWorkspace(vault, expectedCases, expectedState, expectedFiles) {
  eq(await vault.repository.getAllCases(), expectedCases, "Restored case and legacy record payloads do not match.");
  eq(vault.readWorkspace(), expectedState, "Restored workspace metadata does not match.");
  for (const [id, file] of expectedFiles) assert((await vault.repository.getImageById(id))?.dataUrl === file.dataUrl, "Original content changed or disappeared.");
  const inventory = await vault.repository.readAttachmentInventory();
  assert(inventory.missingReferences.length === 1 && inventory.missingReferences[0].recordType === "tasks" &&
    inventory.missingReferences[0].imageId === "generated-missing-original", "Known missing Task original was not preserved.");
}
async function createBundle(vault, directory, envelopes) {
  const id = randomUUID(), staging = dir(directory, "pending-" + id), target = join(directory, "generation-" + id);
  try {
    const checkpoint = await vault.createCheckpoint(staging);
    assert(checkpoint.verification.encrypted === true && checkpoint.verification.verified === true, "Encrypted checkpoint verification failed.");
    renameSync(checkpoint.path, join(staging, DB_FILE));
    writeExclusive(join(staging, PASSWORD_FILE), envelopes.password);
    writeExclusive(join(staging, RECOVERY_FILE), envelopes.recovery);
    const entries = {};
    for (const name of FILES) {
      const file = join(staging, name); entries[name] = { size: statSync(file).size, sha256: await hashFile(file) };
    }
    writeExclusive(join(staging, COMPLETE), JSON.stringify({ format: FORMAT, files: entries }));
    assert(!existsSync(target), "Checkpoint generation exists.");
    renameSync(staging, target);
    return { path: target, verification: checkpoint.verification, databaseBytes: entries[DB_FILE].size };
  } catch (error) { rmSync(staging, { recursive: true, force: true }); throw error; }
}
async function verifyBundle(path) {
  const manifest = JSON.parse(readFileSync(join(path, COMPLETE), "utf8"));
  assert(manifest.format === FORMAT && Object.keys(manifest.files).sort().join(",") === [...FILES].sort().join(","), "Incomplete encrypted backup manifest.");
  for (const name of FILES) {
    const expected = manifest.files[name], file = join(path, name);
    assert(expected && statSync(file).size === expected.size && await hashFile(file) === expected.sha256, "Encrypted backup copy integrity mismatch.");
  }
}
async function preparePortableCopy(source, credentials, roots) {
  await verifyBundle(source);
  const envelope = typeof credentials.password === "string" ? PASSWORD_FILE : RECOVERY_FILE;
  const keyPayload = await unlockEnvelope(join(source, envelope), credentials, WORKSPACE_KEY_FORMAT);
  const paths = createEncryptedWorkspaceAdapter(keyPayload).createDirectory();
  roots.push(paths.root);
  const copied = dir(paths.root, "portable-bundle");
  for (const name of [...FILES, COMPLETE]) {
    const target = join(copied, name); copyFileSync(join(source, name), target, constants.COPYFILE_EXCL); flush(target);
  }
  await verifyBundle(copied);
  const recoveredPayload = await unlockEnvelope(join(copied, envelope), credentials, WORKSPACE_KEY_FORMAT);
  eq(recoveredPayload, keyPayload, "Copied key envelope did not recover the same workspace key.");
  copyFileSync(join(copied, DB_FILE), paths.databasePath, constants.COPYFILE_EXCL); flush(paths.databasePath);
  return createEncryptedWorkspaceAdapter(recoveredPayload).open(paths.databasePath);
}
async function rejectsUnauthorized(path, keyPayload) {
  const originalHash = await hashFile(path);
  let unkeyed, rejected = false;
  try {
    unkeyed = new Database(path, { readonly: true, fileMustExist: true });
    unkeyed.prepare("SELECT payload FROM cases").get();
  } catch (error) { rejected = /SQLITE_(NOTADB|CORRUPT|IOERR)/.test(error?.code || ""); }
  finally { unkeyed?.close(); }
  assert(rejected, "Unkeyed native connection read an encrypted workspace.");
  await reject(() => createEncryptedWorkspaceAdapter({ ...keyPayload, databaseKey: newKey() }).verify(path), "Wrong key was accepted.");
  await reject(() => createEncryptedWorkspaceAdapter({ ...keyPayload, vaultId: randomUUID() }).verify(path), "Wrong vault identity was accepted.");
  assert(await hashFile(path) === originalHash, "Rejected unlock changed database ciphertext.");
}
export async function runEncryptedWorkspacePilot({ scale = false, onProgress = () => {} } = {}) {
  const roots = [], passes = [];
  const pass = label => { passes.push(label); onProgress(label); };
  const keyPayload = { format: WORKSPACE_KEY_FORMAT, vaultId: randomUUID(), databaseKey: newKey() };
  const password = newKey(), recoveryIdentity = await generateIdentity();
  const recipient = await identityToRecipient(recoveryIdentity);
  const wrongIdentity = await generateIdentity();
  const envelopes = await createKeyEnvelopes(keyPayload, password, recipient, WORKSPACE_KEY_FORMAT);
  const adapter = createEncryptedWorkspaceAdapter(keyPayload);
  const paths = adapter.createDirectory();
  roots.push(paths.root);
  const secrets = [MARKER, keyPayload.databaseKey, password, recoveryIdentity];
  let vault;
  try {
    writeExclusive(join(paths.root, PASSWORD_FILE), envelopes.password);
    writeExclusive(join(paths.root, RECOVERY_FILE), envelopes.recovery);
    await reject(() => unlockEnvelope(join(paths.root, PASSWORD_FILE), { password: newKey() }, WORKSPACE_KEY_FORMAT), "Wrong password was accepted.");
    await reject(() => unlockEnvelope(join(paths.root, RECOVERY_FILE), { recoveryIdentity: wrongIdentity }, WORKSPACE_KEY_FORMAT), "Wrong recovery key was accepted.");
    const unlocked = await unlockEnvelope(join(paths.root, PASSWORD_FILE), { password }, WORKSPACE_KEY_FORMAT);
    eq(unlocked, keyPayload, "Password envelope does not unlock expected vault key.");
    await reject(() => adapter.open(paths.databasePath), "Missing active database was silently recreated.", /does not exist/);
    vault = adapter.create(paths.databasePath);
    await reject(() => adapter.create(paths.databasePath), "Existing database could be recreated.", /replace/);
    pass("Encrypted repository requires explicit creation and valid unlock credentials");
    const fixture = await generateFullBackup(scale);
    if (!scale) {
      await reject(() => vault.migrateFullBackup(fixture.payload), "Missing original import was accepted silently.", /not explicitly reconciled/);
      const empty = vault.verify();
      assert(empty.caseCount === 0 && empty.imageCount === 0 && empty.commandCount === 0, "Rejected migration wrote data.");
    }
    const migrationOptions = { acceptMissingImageIds: ["generated-missing-original"], commandId: "generated-migration" };
    const receipt = await vault.migrateFullBackup(fixture.payload, migrationOptions);
    const imported = vault.verify();
    assert(imported.encrypted && imported.caseCount === fixture.caseCount && imported.folderCount === 4 &&
      imported.imageCount === fixture.files.size && imported.uniqueBlobCount === fixture.files.size &&
      imported.currentMissingReferences === 1 && !imported.complete && receipt.recordCounts.tasks === 1, "Migration counts differ.");
    const expectedCases = clean(fixture.payload.data.cases);
    const originalWorkspace = vault.readWorkspace();
    eq(originalWorkspace.folders, fixture.payload.appData.folders, "Folder data changed.");
    eq(originalWorkspace.quickCaptures, clean(fixture.payload.data.quickCaptures), "Quick-capture data changed.");
    eq(originalWorkspace.sequenceGroupMeta, fixture.payload.appData.sequenceGroupMeta, "Sequence metadata changed.");
    assert(originalWorkspace.selectedCaseId === fixture.payload.data.selectedCaseId && originalWorkspace.activeTab === fixture.payload.data.activeTab, "Workspace selection changed.");
    await compareWorkspace(vault, expectedCases, originalWorkspace, fixture.files);
    const inventory = await vault.repository.readAttachmentInventory();
    assert(inventory.summary.expectedReferences === fixture.references && inventory.summary.availableReferences === fixture.references - 1, "Attachment reference counts changed.");
    if (!scale) assert((await vault.migrateFullBackup(fixture.payload, migrationOptions)).replayed === true, "Migration retry was not idempotent.");
    pass("Full backup migration reconciled every case, record, original, folder and known missing reference");
    const first = expectedCases[0], before = vault.verify();
    const staged = { id: "generated-rollback-image", dataUrl: "data:application/octet-stream;base64,YWJj" };
    await reject(() => vault.commitWorkspace({
      cases: [{ ...first, documents: [...first.documents, { id: "generated-bad-doc", title: "Synthetic rejected", attachments: [attachment("bad-ref", "nonexistent", 3)] }] }],
      images: [staged], commandId: "generated-rejected-save",
    }), "New missing original accepted.", /untracked missing/);
    eq(vault.verify(), before, "Failed command modified workspace.");
    assert(await vault.repository.getImageById(staged.id) === undefined, "Failed command retained staged original.");
    await reject(() => vault.repository.addImage({ id: "generated-missing-original", dataUrl: staged.dataUrl }), "Known missing binary overwritten without review.", /reviewed recovery/);
    const update = { cases: [{ ...first, name: MARKER + "-updated" }], commandId: "generated-valid-update" };
    const committed = await vault.commitWorkspace(update);
    assert(committed.caseRevisions[0].revision === first.revision + 1 && (await vault.commitWorkspace(update)).replayed, "Case revision or idempotent retry failed.");
    await reject(() => vault.repository.saveCase(first), "Stale case update was accepted.", /revision/i);
    const checkpointCases = await vault.repository.getAllCases(), checkpointState = vault.readWorkspace(), checkpointVerification = vault.verify();
    pass("Shared revision guards, idempotent commands and atomic rollback work under encryption");
    for (const name of readdirSync(paths.root).filter(n => ["workspace.sqlite", "workspace.sqlite-wal", "workspace.sqlite-shm", PASSWORD_FILE, RECOVERY_FILE].includes(n))) await assertNoSecrets(join(paths.root, name), secrets);
    assert(existsSync(paths.databasePath + "-wal") && statSync(paths.databasePath + "-wal").size > 32, "Active encrypted WAL was not exercised.");
    vault.close(); vault = undefined;
    await rejectsUnauthorized(paths.databasePath, keyPayload);
    vault = createEncryptedWorkspaceAdapter(unlocked).open(paths.databasePath);
    await compareWorkspace(vault, checkpointCases, checkpointState, fixture.files);
    pass("Full encrypted database and WAL have no generated plaintext markers; correct unlock reopens all records");
    const bundle = await createBundle(vault, paths.checkpointDirectory, envelopes);
    await verifyBundle(bundle.path);
    eq(bundle.verification, checkpointVerification, "Checkpoint verification differs.");
    for (const name of FILES) await assertNoSecrets(join(bundle.path, name), secrets);
    await rejectsUnauthorized(join(bundle.path, DB_FILE), keyPayload);
    const newer = { ...checkpointCases[0], name: MARKER + "-newer" };
    await vault.repository.saveCase(newer);
    const latestCases = await vault.repository.getAllCases(), latestState = vault.readWorkspace(), latestStats = vault.verify();
    pass("Encrypted checkpoint bundle verified and a newer case revision committed");
    for (const credentials of [{ recoveryIdentity }, { password }]) {
      const recovered = await preparePortableCopy(bundle.path, credentials, roots);
      try {
        await compareWorkspace(recovered, checkpointCases, checkpointState, fixture.files);
        eq(recovered.verify(), checkpointVerification, "Restored generation verification differs.");
      } finally { recovered.close(); }
    }
    await compareWorkspace(vault, latestCases, latestState, fixture.files);
    eq(vault.verify(), latestStats, "Independent restore changed active encrypted workspace.");
    pass("Portable encrypted generation restores by independent recovery key and password without replacing newer work");
    const bad = join(paths.root, "generated-corrupt-copy.sqlite");
    copyFileSync(join(bundle.path, DB_FILE), bad, constants.COPYFILE_EXCL);
    const fd = openSync(bad, "r+");
    try {
      const offset = Math.floor(statSync(bad).size / 2), damaged = Buffer.alloc(1);
      assert(readSync(fd, damaged, 0, 1, offset) === 1, "Could not read corruption target.");
      damaged[0] ^= 0x20;
      assert(writeSync(fd, damaged, 0, 1, offset) === 1, "Could not damage corruption target.");
      fsyncSync(fd);
    } finally { closeSync(fd); }
    await reject(() => adapter.verify(bad), "Corrupted encrypted checkpoint was accepted.");
    const verdict = vault.verify();
    eq(verdict, latestStats, "Failed recovery affected active vault.");
    pass("Corrupted encrypted database rejected; active vault still verified");
    return { passed: true, syntheticOnly: true, encrypted: true, caseCount: verdict.caseCount,
      folders: verdict.folderCount, originals: verdict.imageCount, expectedReferences: fixture.references,
      availableReferences: fixture.references - 1, missingReferences: verdict.currentMissingReferences,
      checkpointCaseRevision: checkpointCases[0].revision, activeCaseRevision: newer.revision,
      checkpointBytes: bundle.databaseBytes, tests: passes };
  } finally {
    vault?.close();
    for (const root of roots.reverse()) rmSync(root, { recursive: true, force: true });
  }
}
