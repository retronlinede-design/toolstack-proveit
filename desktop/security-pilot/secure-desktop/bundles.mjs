// Encrypted generations only, under a generated synthetic workspace.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, lstatSync, realpathSync, mkdirSync, openSync, closeSync,
  fsyncSync, writeFileSync, readFileSync, copyFileSync, renameSync, rmSync, readdirSync, constants } from "node:fs";
import { join, basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { assert, unlockEnvelope } from "../securityPrimitives.mjs";
import { createEncryptedWorkspaceAdapter, WORKSPACE_KEY_FORMAT } from "../encryptedWorkspaceProvider.mjs";
import { CASE_ID } from "./caseWorkspace.mjs";
import { collectEmbeddedCaseImageIds } from "../../../src/storage/attachmentInventory.js";

export const DB = "workspace.sqlite";
export const PASSWORD = "password-key.age";
export const RECOVERY = "recovery-key.age";
export const READY = "workspace-ready.json";
export const MARKER = ".synthetic-vault";
export const PREFIX = "proveit-synthetic-encrypted-workspace-";
const BUNDLE_FORMAT = "PROVEIT-06A-SYNTHETIC-GENERATION-v1";
const MANIFEST = "complete.json";
const FILES = [DB, PASSWORD, RECOVERY];

export function flush(file) {
  const fd = openSync(file, "r+");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
export function writeExclusive(file, content) {
  writeFileSync(file, content, { flag: "wx", mode: 0o600 });
  flush(file);
}
export function regularFile(file, max = 256 * 1024 * 1024) {
  const stat = lstatSync(file);
  assert(stat.isFile() && !stat.isSymbolicLink() && realpathSync(file) === file && stat.size <= max, "Expected bounded regular synthetic file.");
  return stat;
}
async function hashFile(file) {
  const stat = regularFile(file);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return { size: stat.size, sha256: hash.digest("hex") };
}
export async function describe(vault) {
  const verification = vault.verify();
  const cases = await vault.repository.getAllCases();
  const images = [];
  const ids = [...new Set(cases.flatMap(item=>[...collectEmbeddedCaseImageIds(item)]))].sort();
  for (const id of ids) {
    const original = await vault.repository.getImageById(id);
    assert(typeof original?.dataUrl === "string", "Missing original.");
    images.push({ id, sha256: createHash("sha256").update(original.dataUrl).digest("hex") });
  }
  return { verification, cases, workspace: vault.readWorkspace(), images };
}
export const logicalDigest = ({cases,workspace,images}) => createHash("sha256").update(JSON.stringify({cases,workspace,images})).digest("hex");
async function verifyBundleContents(path, pending = false) {
  const stat = lstatSync(path);
  const pattern = pending ? /^pending-[0-9a-f-]{36}$/ : /^generation-[0-9a-f-]{36}$/;
  assert(stat.isDirectory() && !stat.isSymbolicLink() && realpathSync(path) === path && pattern.test(basename(path)), "Invalid generation directory.");
  // A generation must not contain unexpected journal, WAL or other sidecar files.
  assert(readdirSync(path).sort().join(",") === [...FILES, MANIFEST].sort().join(","), "Unexpected generation files.");
  regularFile(join(path, MANIFEST), 32_768);
  const manifest = JSON.parse(readFileSync(join(path, MANIFEST), "utf8"));
  assert(manifest.format === BUNDLE_FORMAT && Object.keys(manifest.files).sort().join(",") === [...FILES].sort().join(","), "Invalid generation manifest.");
  assert(manifest.logicalSha256 === undefined || /^[a-f0-9]{64}$/.test(manifest.logicalSha256), "Invalid logical backup digest.");
  for (const name of FILES) {
    if (name !== DB) regularFile(join(path, name), 65_536);
    assert(isDeepStrictEqual(await hashFile(join(path, name)), manifest.files[name]), "Generation copy integrity mismatch.");
  }
  return manifest;
}
export const verifyBundle = path => verifyBundleContents(path);
export async function copyBundleFiles(source, target, manifest) {
  for (const name of FILES) {
    copyFileSync(join(source,name),join(target,name),constants.COPYFILE_EXCL);
    flush(join(target,name));
    assert(isDeepStrictEqual(await hashFile(join(target,name)),manifest.files[name]),"Copied generation hash differs.");
  }
}
export async function copyPortableBundle(source,parent) {
  const manifest=await verifyBundle(source);
  assert(manifest.logicalSha256,"Portable backup requires a logical digest.");
  const id=randomUUID(), staging=join(parent,"pending-"+id), target=join(parent,"generation-"+id);
  mkdirSync(staging,{mode:0o700});
  try {
    await copyBundleFiles(source,staging,manifest);
    writeExclusive(join(staging,MANIFEST),JSON.stringify(manifest));
    await verifyBundleContents(staging,true);
    assert(!existsSync(target),"Backup destination exists.");
    renameSync(staging,target);
    await verifyBundle(target);
    return {path:target,bytes:manifest.files[DB].size};
  } catch(error) {
    rmSync(staging,{recursive:true,force:true});
    throw error;
  }
}
export async function inspectPortableBundle(path,keyPayload) {
  const manifest=await verifyBundle(path);
  const target=createEncryptedWorkspaceAdapter(keyPayload).createDirectory();
  let reopened;
  try {
    await copyBundleFiles(path,target.root,manifest);
    reopened=createEncryptedWorkspaceAdapter(keyPayload).open(target.databasePath);
    const checked=await describe(reopened);
    if(manifest.logicalSha256)assert(logicalDigest(checked)===manifest.logicalSha256,"Backup logical digest differs.");
    return {checked,manifest};
  } finally {reopened?.close();rmSync(target.root,{recursive:true,force:true});}
}
export async function createBundle(vault, paths, keyPayload) {
  const snapshot = await describe(vault);
  assert(snapshot.verification.complete, "Create a complete generated case first.");
  const id = randomUUID();
  const staging = join(paths.checkpointDirectory, "pending-" + id);
  const target = join(paths.checkpointDirectory, "generation-" + id);
  mkdirSync(staging, { mode: 0o700 });
  try {
    const checkpoint = await vault.createCheckpoint(staging);
    assert(isDeepStrictEqual(checkpoint.verification, snapshot.verification), "Checkpoint counts differ.");
    renameSync(checkpoint.path, join(staging, DB));
    for (const name of [PASSWORD, RECOVERY]) {
      regularFile(join(paths.root, name), 65_536);
      copyFileSync(join(paths.root, name), join(staging, name), constants.COPYFILE_EXCL);
      flush(join(staging, name));
    }
    const files = {};
    for (const name of FILES) files[name] = await hashFile(join(staging, name));
    const verify = createEncryptedWorkspaceAdapter(keyPayload,{workspaceRoot:paths.root}).verify(join(staging, DB));
    assert(isDeepStrictEqual(verify, snapshot.verification), "Checkpoint readback differs.");
    writeExclusive(join(staging, MANIFEST), JSON.stringify({ format: BUNDLE_FORMAT, files, logicalSha256: logicalDigest(snapshot) }));
    await verifyBundleContents(staging, true);
    assert(!existsSync(target), "Generation already exists.");
    renameSync(staging, target);
    try { await verifyBundle(target); }
    catch (error) {
      // Quarantine only this just-published failed generation when possible.
      try { renameSync(target, join(paths.checkpointDirectory, "rejected-" + id)); } catch { /* never delete earlier generations */ }
      throw error;
    }
    return { path: target, revision: snapshot.cases.find(c=>c.id===CASE_ID)?.revision ?? null, caseRevisions:snapshot.cases.map(c=>({id:c.id,revision:c.revision})), workspaceRevision:snapshot.workspace.revision, bytes: files[DB].size };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}
export async function restoreCheck({ path, keyPayload, activeVault, credentials }) {
  // Independently recover the DB key from the copied envelope, not from active
  // session state. Copy and verify before opening. Never modify source generation.
  const before = await describe(activeVault);
  const manifest = await verifyBundle(path);
  const adapter = createEncryptedWorkspaceAdapter(keyPayload);
  const expected = manifest.logicalSha256 === undefined ? (await inspectPortableBundle(path,keyPayload)).checked.verification : null;
  const target = adapter.createDirectory();
  let restored;
  try {
    for (const name of FILES) {
      copyFileSync(join(path, name), join(target.root, name), constants.COPYFILE_EXCL);
      flush(join(target.root, name));
      assert(isDeepStrictEqual(await hashFile(join(target.root, name)), manifest.files[name]), "Copied generation hash differs.");
    }
    const envelope = typeof credentials.password === "string" ? PASSWORD : RECOVERY;
    const recovered = await unlockEnvelope(join(target.root, envelope), credentials, WORKSPACE_KEY_FORMAT);
    assert(recovered.vaultId === keyPayload.vaultId, "Generation belongs to a different vault.");
    const recoveredAdapter = createEncryptedWorkspaceAdapter(recovered);
    restored = recoveredAdapter.open(target.databasePath);
    const checked = await describe(restored);
    assert(!expected || isDeepStrictEqual(checked.verification, expected), "Restored database verification differs.");
    const logicalMatch = manifest.logicalSha256 !== undefined;
    if(logicalMatch) assert(logicalDigest(checked) === manifest.logicalSha256, "Restored records or all-original digest differs.");
    assert(isDeepStrictEqual(await describe(activeVault), before), "Active workspace changed.");
    return { verified: true, revision: checked.cases.find(c=>c.id===CASE_ID)?.revision ?? null, workspaceRevision:checked.workspace.revision, originalsVerified: checked.images.length, caseCount:checked.cases.length, caseRevisions:checked.cases.map(c=>({id:c.id,revision:c.revision})), logicalMatch };
  } finally {
    restored?.close();
    rmSync(target.root, { recursive: true, force: true });
  }
}
