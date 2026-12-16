import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { buildFullBackupAllPayload } from "../src/backup/fullBackup.js";

const supported = Number(process.versions.node.split(".")[0]) >= 24;
const module = supported ? await import("./syntheticVault.mjs") : null;
const sqlite = supported ? await import("node:sqlite") : null;
const mode = "synthetic-development";
const opts = { mode };
const image = (id, value = "abc") => ({ id, dataUrl: "data:application/octet-stream;base64," + Buffer.from(value).toString("base64") });
const attachment = (id, imageId, size = 3) => ({ id, name: "Synthetic attachment", size, storage: { type: "indexeddb", imageId } });
const entry = (id, attachments = []) => ({ id, title: "Synthetic record", attachments });
const clean = value => JSON.parse(JSON.stringify(value, (key, item) => ["backupDataUrl", "backupSha256"].includes(key) ? undefined : item));
function fixture(t) {
  const paths = module.createSyntheticVaultDirectory();
  let vault = module.openSyntheticVault(paths.databasePath, opts);
  t.after(() => { vault.close(); rmSync(paths.root, { recursive: true, force: true }); });
  return { ...paths, get vault() { return vault; }, reopen() { vault.close(); vault = module.openSyntheticVault(paths.databasePath, opts); return vault; } };
}

test("synthetic storage: atomic case, originals, metadata, revisions and idempotent retry survive reopen", { skip: !supported }, async t => {
  const f = fixture(t);
  const original = { id: "case-a", name: "Synthetic case", tasks: [entry("retired-task", [attachment("att-a", "image-a")])] };
  const command = {
    cases: [original], images: [image("image-a"), image("image-b")],
    workspace: { ...f.vault.readWorkspace(), folders: [{ id: "folder-a", name: "Synthetic" }], quickCaptures: [{ id: "capture-a", caseId: original.id, attachments: [attachment("att-b", "image-b")] }] },
    expectedWorkspaceRevision: 0, commandId: "initial-write",
  };
  const receipt = await f.vault.commitWorkspace(command);
  assert.deepEqual(receipt.caseRevisions, [{ id: original.id, revision: 1 }]);
  assert.equal(receipt.workspaceRevision, 1);
  assert.equal((await f.vault.commitWorkspace(command)).replayed, true);
  assert.equal(f.vault.verify().commandCount, 1);
  await assert.rejects(() => f.vault.commitWorkspace({ ...command, cases: [{ ...original, name: "Another" }] }), /Command ID conflict/);
  const v = f.reopen();
  const [stored] = await v.repository.getAllCases();
  assert.equal(stored.revision, 1);
  assert.deepEqual(stored.tasks, original.tasks);
  assert.equal(v.readWorkspace().quickCaptures[0].id, "capture-a");
  assert.equal(v.readWorkspace().folders[0].id, "folder-a");
  assert.deepEqual(await v.repository.getImageById("image-a"), image("image-a"));
  assert.equal(v.verify().imageCount, 2);
  assert.equal(v.verify().uniqueBlobCount, 1);
  const updated = { ...stored, name: "Updated" };
  await v.repository.saveCase(updated);
  assert.equal(updated.revision, 2);
  await assert.rejects(() => v.repository.saveCase(stored), /revision/i);
  await assert.rejects(() => v.commitWorkspace({ workspace: v.readWorkspace(), expectedWorkspaceRevision: 0 }), /Workspace revision conflict/);
  await assert.rejects(() => v.repository.addImage(image("image-a", "different")), /already exists/);
  await v.repository.saveImage(image("image-a"));
  assert.equal((await v.repository.getImageById("image-a")).dataUrl, image("image-a").dataUrl);
  await v.repository.deleteCase(original.id);
  await v.repository.deleteImages(["image-a", "image-b"]);
  assert.equal(v.verify().imageCount, 2);
  assert.equal(v.verify().caseCount, 0);
});

test("synthetic storage: incomplete command rolls back every staged write and receipt", { skip: !supported }, async t => {
  const { vault } = fixture(t);
  await vault.repository.saveCase({ id: "existing", name: "Synthetic original" });
  const before = vault.verify();
  await assert.rejects(() => vault.commitWorkspace({
    cases: [{ id: "new", name: "Synthetic", documents: [entry("doc", [attachment("att", "nonexistent")])] }],
    images: [image("staged")],
    workspace: { ...vault.readWorkspace(), folders: [{ id: "new-folder" }] },
    expectedWorkspaceRevision: 0, commandId: "failed-command",
  }), /untracked missing/);
  assert.deepEqual(vault.verify(), before);
  assert.equal(await vault.repository.getImageById("staged"), undefined);
  assert.equal(vault.readWorkspace().folders.length, 0);
  assert.equal((await vault.repository.getAllCases()).length, 1);
});

async function generatedBackup({ fileCount = 2, references = 4, size = 3, caseCount = 2 } = {}) {
  const files = new Map(Array.from({ length: fileCount }, (_, i) => {
    const data = Buffer.alloc(size, i + 1);
    return ["image-" + i, { dataUrl: "data:application/octet-stream;base64," + data.toString("base64") }];
  }));
  const cases = Array.from({ length: caseCount }, (_, i) => ({ id: "synthetic-case-" + i, name: "Synthetic case " + i, revision: i + 7, documents: [], tasks: [], incidents: [] }));
  for (let i = 0; i < references - 1; i++) cases[i % caseCount].documents.push(entry("doc-" + i, [attachment("att-" + i, "image-" + i % fileCount, size)]));
  cases[0].tasks.push(entry("archived-task", [attachment("missing-att", "missing-original", size)]));
  const workspace = {
    cases, folders: Array.from({ length: 4 }, (_, i) => ({ id: "folder-" + i, name: "Synthetic folder " + i })),
    quickCaptures: [{ id: "capture", caseId: cases[0].id, attachments: [] }],
    sequenceGroupMeta: { sample: { label: "Synthetic sequence" } }, selectedCaseId: cases[0].id, activeTab: "documents",
  };
  return { payload: await buildFullBackupAllPayload(workspace, { getImageById: async id => files.get(id) }), files };
}

test("synthetic storage: exact backup migration preserves hidden tasks and explicitly accepts only known missing originals", { skip: !supported }, async t => {
  const f = fixture(t);
  const { payload, files } = await generatedBackup();
  await assert.rejects(() => f.vault.migrateFullBackup(payload), /not explicitly reconciled/);
  assert.equal(f.vault.verify().caseCount, 0);
  assert.equal(f.vault.verify().imageCount, 0);
  assert.equal(f.vault.verify().commandCount, 0);
  const options = { acceptMissingImageIds: ["missing-original"], commandId: "migration" };
  const receipt = await f.vault.migrateFullBackup(payload, options);
  assert.equal(receipt.recordCounts.tasks, 1);
  assert.equal(receipt.originalImageCount, 2);
  assert.equal(receipt.missingReferences, 1);
  assert.deepEqual(await f.vault.repository.getAllCases(), clean(payload.data.cases));
  assert.deepEqual(f.vault.readWorkspace().folders, payload.appData.folders);
  assert.deepEqual(f.vault.readWorkspace().quickCaptures, payload.data.quickCaptures);
  assert.deepEqual(f.vault.readWorkspace().sequenceGroupMeta, payload.appData.sequenceGroupMeta);
  assert.equal(f.vault.readWorkspace().activeTab, "documents");
  assert.equal(f.vault.verify().complete, false);
  assert.equal((await f.vault.migrateFullBackup(payload, options)).replayed, true);
  await assert.rejects(() => f.vault.migrateFullBackup(payload, { ...options, commandId: "new-migration" }), /empty, unused/);
  for (const [id, file] of files) assert.equal((await f.vault.repository.getImageById(id)).dataUrl, file.dataUrl);
  const inventory = await f.vault.repository.readAttachmentInventory();
  assert.equal(inventory.missingReferences[0].recordType, "tasks");
  assert.equal(inventory.missingReferences[0].imageId, "missing-original");
  const [stored] = await f.vault.repository.getAllCases();
  await f.vault.repository.saveCase({ ...stored, name: "Synthetic updated" });
  await assert.rejects(() => f.vault.repository.addImage(image("missing-original")), /reviewed recovery/);
});

test("synthetic storage: independent checkpoint reopens and corruption is rejected without changing source", { skip: !supported }, async t => {
  const f = fixture(t);
  const { payload, files } = await generatedBackup();
  await f.vault.migrateFullBackup(payload, { acceptMissingImageIds: ["missing-original"] });
  const checkpoint = await f.vault.createCheckpoint(f.checkpointDirectory);
  assert.equal(checkpoint.verification.verified, true);
  assert.equal(checkpoint.verification.complete, false);
  const restoredPath = join(f.root, "restored.sqlite");
  copyFileSync(checkpoint.path, restoredPath);
  const restored = module.openSyntheticVault(restoredPath, opts);
  try {
    assert.deepEqual(await restored.repository.getAllCases(), await f.vault.repository.getAllCases());
    assert.deepEqual(restored.readWorkspace(), f.vault.readWorkspace());
    for (const [id, file] of files) assert.equal((await restored.repository.getImageById(id)).dataUrl, file.dataUrl);
  } finally { restored.close(); }
  for (const [sql, message] of [
    ["UPDATE blobs SET bytes=x'000000'", /original checksum/],
    ["UPDATE cases SET payload='{}'", /case checksum/],
    ["UPDATE workspace SET payload='{}'", /workspace checksum/],
  ]) {
    const bad = join(f.root, "corrupt.sqlite");
    copyFileSync(checkpoint.path, bad);
    const db = new sqlite.DatabaseSync(bad);
    db.exec(sql); db.close();
    assert.throws(() => module.verifySyntheticVault(bad, opts), message);
    rmSync(bad, { force: true });
  }
  assert.deepEqual(f.vault.verify(), checkpoint.verification);
  assert.throws(() => module.verifySyntheticVault(checkpoint.path), /synthetic-development/);
  const other = join(f.root, "other.sqlite");
  const db = new sqlite.DatabaseSync(other);
  db.exec("CREATE TABLE unrelated(id TEXT)"); db.close();
  assert.throws(() => module.openSyntheticVault(other, opts), /Not a supported/);
  const unchanged = new sqlite.DatabaseSync(other, { readOnly: true });
  try { assert.equal(unchanged.prepare("SELECT name FROM sqlite_master WHERE type='table'").get().name, "unrelated"); } finally { unchanged.close(); }
});

test("synthetic storage: abrupt process termination preserves committed state, discards uncommitted changes", { skip: !supported }, async t => {
  const f = fixture(t);
  f.vault.close();
  const path = JSON.stringify(f.databasePath);
  const script = `import {openSyntheticVault} from ${JSON.stringify(new URL("./syntheticVault.mjs", import.meta.url).href)}; const v=openSyntheticVault(${path},{mode:"synthetic-development"}); await v.repository.saveCase({id:"committed",name:"Synthetic"}); process.exit(0);`;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const crash = spawnSync(process.execPath, ["--input-type=module", "-e", `import {DatabaseSync} from "node:sqlite"; const db=new DatabaseSync(${path}); db.exec("BEGIN IMMEDIATE; DELETE FROM cases;"); process.exit(23);`], { encoding: "utf8" });
  assert.equal(crash.status, 23, crash.stderr);
  const v = f.reopen();
  assert.equal((await v.repository.getAllCases())[0].id, "committed");
  assert.equal(v.verify().commandCount, 1);
});

test("synthetic storage: optional 81-file scale checkpoint and reopen", { skip: !supported || process.env.PROVEIT_SCALE_TEST !== "1" }, async t => {
  const f = fixture(t);
  const start = performance.now();
  const { payload, files } = await generatedBackup({ fileCount: 81, references: 158, size: 1_500_000, caseCount: 10 });
  await f.vault.migrateFullBackup(payload, { acceptMissingImageIds: ["missing-original"] });
  const checkpoint = await f.vault.createCheckpoint(f.checkpointDirectory);
  const restored = module.openSyntheticVault(checkpoint.path, opts);
  try {
    assert.equal(restored.verify().caseCount, 10);
    assert.equal(restored.verify().imageCount, 81);
    assert.equal(restored.verify().uniqueBlobCount, 81);
    assert.equal(restored.verify().currentMissingReferences, 1);
    assert.deepEqual(await restored.repository.getAllCases(), clean(payload.data.cases));
    assert.deepEqual(restored.readWorkspace().folders, payload.data.folders);
    for (const [id, file] of files) assert.equal((await restored.repository.getImageById(id)).dataUrl, file.dataUrl);
    t.diagnostic(JSON.stringify({ originalBytes: 81 * 1_500_000, references: 158, checkpointBytes: statSync(checkpoint.path).size, elapsedMs: Math.round(performance.now() - start) }));
  } finally { restored.close(); }
});
