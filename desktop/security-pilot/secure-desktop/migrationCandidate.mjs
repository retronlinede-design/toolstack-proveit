// One-way migration into new durable encrypted candidate and a separate
// verified generation. No existing workspace, source file or backup is written.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { createReadStream, mkdirSync, rmSync, realpathSync, lstatSync, readFileSync, copyFileSync, constants, existsSync } from "node:fs";
import { basename, dirname, join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { isDeepStrictEqual as equal } from "node:util";
import { buildAttachmentInventory, collectEmbeddedCaseImageIds } from "../../../src/storage/attachmentInventory.js";
import { attachmentEntriesIn } from "../../../src/backup/attachmentIntegrity.js";
import { assert, createKeyEnvelopes, unlockEnvelope } from "../securityPrimitives.mjs";
import { loadMigrationSource } from "./migrationCheck.mjs";
import { createCandidateAdapter, CANDIDATE_KEY_FORMAT, CANDIDATE_PREFIX, CANDIDATE_MARKER, CANDIDATE_MARKER_TEXT } from "./migrationVaultProvider.mjs";
import { DB, PASSWORD, RECOVERY, writeExclusive, flush } from "./bundles.mjs";
const BACKUP_PREFIX="proveit-encrypted-backup-";
export const CANDIDATE_READY="migration-ready.json";
export const BACKUP_READY="migration-backup.json";
const digest=value=>createHash("sha256").update(value).digest("hex");
const clean=value=>JSON.parse(JSON.stringify(value,(key,item)=>["backupDataUrl","backupSha256"].includes(key)?undefined:item));
const within=(base,path)=>{const rel=relative(base,path);return !isAbsolute(rel)&&rel!==".."&&!rel.startsWith("../")&&!rel.startsWith("..\\");};
const missingKey=row=>JSON.stringify([row.caseId,row.recordType,row.recordId,row.attachmentId,row.imageId,row.location]);
const sortedMissing=rows=>rows.map(missingKey).sort();
const safeText=value=>String(value||"").replace(/[\x00-\x1f\x7f]/g," ").slice(0,200);

export function selectedParent(path) {
  const parent=realpathSync(path);
  assert(lstatSync(parent).isDirectory()&&!within(realpathSync(tmpdir()),parent),"Choose a permanent directory.");
  for(let p=parent;;p=dirname(p)) {
    assert(![CANDIDATE_PREFIX,BACKUP_PREFIX,"proveit-synthetic-encrypted-workspace-","proveit-encrypted-working-"].some(prefix=>basename(p).startsWith(prefix)),"Choose a folder outside existing vaults and backup generations.");
    if(dirname(p)===p)break;
  }
  return parent;
}
export function parents(workspace,backup) {
  const w=selectedParent(workspace),b=selectedParent(backup);
  assert(!within(w,b)&&!within(b,w),"Choose separate nonnested workspace and backup folders.");
  return [w,b];
}
function sourceInventory(payload) {
  const cases=payload.data.cases,quickCaptures=payload.data.quickCaptures||[];
  const originals=new Map();
  for(const entry of [...cases,...quickCaptures].flatMap(item=>attachmentEntriesIn(item))) {
    const {attachment}=entry;
    if(typeof attachment.backupDataUrl==="string") {
      const id=attachment.storage?.imageId||attachment.imageId;
      if(!originals.has(id))originals.set(id,digest(attachment.backupDataUrl));
    }
  }
  const inventory=buildAttachmentInventory({cases,quickCaptures,imageIds:[...originals.keys()]});
  return {originals,missing:inventory.missingReferences};
}
async function verifiedSource(path,sha) {
  const {report,payload}=await loadMigrationSource(path);
  assert(payload&&report.fileSha256===sha&&report.unversionedCases===0,"Backup changed or is not supported. Repeat the check.");
  const source=sourceInventory(payload);
  assert(source.missing.length===report.attachments.missing&&source.originals.size===report.attachments.uniquePayloads,"Source inventory differs.");
  assert(report.outcome==="checks-passed"||(report.outcome==="review-required"&&source.missing.length>0&&source.missing.length<=20),"Missing originals require additional review.");
  return {report,payload,...source};
}

// Trusted native confirmation receives private missing-reference metadata only,
// not the renderer or copied diagnostics. Approval is bound to the exact source
// fingerprint and exact missing owner/file identities, not counts alone.
export async function prepareCandidateMigration({sourcePath,sourceSha256,password,confirm,chooseDestination}) {
  assert(typeof password==="string"&&password.length>=12&&password.length<=160,"New passphrase required.");
  const {report,missing}=await verifiedSource(sourcePath,sourceSha256);
  const approved=await confirm({report,missing:missing.map(row=>({
    collection:row.recordType,locked:row.caseLocked,
    fileName:row.caseLocked?"Protected reference":safeText(row.fileName),
    recordTitle:row.caseLocked?"Protected record":safeText(row.recordTitle),
    // IDs are not supplied to the renderer or user clipboard.
    attachmentId:safeText(row.attachmentId),imageId:safeText(row.imageId),
  }))});
  if(!approved)return null;
  const w=await chooseDestination("migration-workspace");
  if(!w)return null;
  const b=await chooseDestination("migration-backup");
  if(!b)return null;
  const [workspaceParent,backupParent]=parents(w,b);
  const key={format:CANDIDATE_KEY_FORMAT,vaultId:randomUUID(),databaseKey:randomBytes(32).toString("hex")};
  const recoveryIdentity=await generateIdentity();
  const envelopes=await createKeyEnvelopes(key,password,await identityToRecipient(recoveryIdentity),CANDIDATE_KEY_FORMAT);
  return {sourcePath,sourceSha256,approvedMissing:sortedMissing(missing),workspaceParent,backupParent,key,envelopes,recoveryIdentity,password};
}

export async function describe(vault) {
  const verification=vault.verify();
  const cases=await vault.repository.getAllCases(),workspace=vault.readWorkspace();
  const ids=[...new Set([...cases,...workspace.quickCaptures].flatMap(item=>[...collectEmbeddedCaseImageIds(item)]))].sort();
  const images=[];
  for(const id of ids) {
    const original=await vault.repository.getImageById(id);
    if(original)images.push([id,digest(original.dataUrl)]);
  }
  const scan=await vault.repository.readAttachmentInventory();
  assert(images.length===verification.imageCount,"Candidate original inventory differs.");
  return {verification,cases,workspace,images,missing:sortedMissing(scan.missingReferences)};
}
export const logicalDigest=snapshot=>digest(JSON.stringify(snapshot));
function compareSource(source,snapshot) {
  const data=source.payload.data, byId=new Map(snapshot.cases.map(item=>[item.id,item]));
  assert(byId.size===data.cases.length&&data.cases.every(item=>equal(byId.get(item.id),clean(item))),"Source case payloads differ.");
  const state=snapshot.workspace;
  assert(equal(state.folders,clean(source.payload.appData?.folders||data.folders||[]))&&
    equal(state.quickCaptures,clean(data.quickCaptures||[]))&&
    equal(state.sequenceGroupMeta,clean(source.payload.appData?.sequenceGroupMeta||data.sequenceGroupMeta||{}))&&
    state.selectedCaseId===(data.selectedCaseId??null)&&state.activeTab===(data.activeTab??"overview"),"Source workspace metadata differs.");
  assert(snapshot.images.length===source.originals.size&&snapshot.images.every(([id,sha])=>source.originals.get(id)===sha),"Source original hashes differ.");
  assert(equal(snapshot.missing,sortedMissing(source.missing)),"Source missing references differ.");
  assert(equal(snapshot.verification.recordCounts,source.report.recordCounts),"Source record counts differ.");
}
export async function hashFile(path) {
  const hash=createHash("sha256"), before=lstatSync(path);
  assert(before.isFile()&&!before.isSymbolicLink(),"Invalid candidate backup file.");
  for await(const chunk of createReadStream(path))hash.update(chunk);
  const after=lstatSync(path);
  assert(before.size===after.size&&before.mtimeMs===after.mtimeMs,"Backup file changed during verification.");
  return {size:after.size,sha256:hash.digest("hex")};
}
const copy=(from,to)=>{copyFileSync(from,to,constants.COPYFILE_EXCL);flush(to);};
const sameKey=(actual,expected)=>assert(equal(actual,expected),"Independent envelope verification failed.");

export async function migrateCandidate(plan) {
  const [workspaceParent,backupParent]=parents(plan.workspaceParent,plan.backupParent);
  const source=await verifiedSource(plan.sourcePath,plan.sourceSha256);
  assert(equal(sortedMissing(source.missing),plan.approvedMissing),"Missing-reference approval differs.");
  const root=join(workspaceParent,CANDIDATE_PREFIX+randomUUID()),backupRoot=join(backupParent,BACKUP_PREFIX+randomUUID());
  let madeRoot=false,madeBackup=false,published=false,vault,phase="candidate";
  try {
    mkdirSync(root,{mode:0o700});madeRoot=true;
    writeExclusive(join(root,CANDIDATE_MARKER),CANDIDATE_MARKER_TEXT);
    const checkpointParent=join(root,"checkpoints");mkdirSync(checkpointParent,{mode:0o700});
    writeExclusive(join(root,PASSWORD),plan.envelopes.password);writeExclusive(join(root,RECOVERY),plan.envelopes.recovery);
    sameKey(await unlockEnvelope(join(root,PASSWORD),{password:plan.password},CANDIDATE_KEY_FORMAT),plan.key);
    sameKey(await unlockEnvelope(join(root,RECOVERY),{recoveryIdentity:plan.recoveryIdentity},CANDIDATE_KEY_FORMAT),plan.key);
    const adapter=createCandidateAdapter(plan.key,root);
    vault=adapter.create(join(root,DB));
    await vault.migrateFullBackup(source.payload,{acceptMissingImageIds:[...new Set(source.missing.map(row=>row.imageId))],commandId:"initial-migration-"+randomUUID()});
    const snapshot=await describe(vault);
    compareSource(source,snapshot);
    const sha=logicalDigest(snapshot);
    vault.close();vault=undefined;
    const reopenedKey=await unlockEnvelope(join(root,PASSWORD),{password:plan.password},CANDIDATE_KEY_FORMAT);
    vault=createCandidateAdapter(reopenedKey,root).open(join(root,DB));
    assert(logicalDigest(await describe(vault))===sha,"Candidate reopen differs.");
    phase="backup";
    const checkpoint=await vault.createCheckpoint(checkpointParent);
    assert(equal(checkpoint.verification,snapshot.verification),"Candidate checkpoint verification differs.");
    mkdirSync(backupRoot,{mode:0o700});madeBackup=true;
    const files={};
    for(const [name,from] of [[DB,checkpoint.path],[PASSWORD,join(root,PASSWORD)],[RECOVERY,join(root,RECOVERY)]]) {
      const to=join(backupRoot,name);
      copy(from,to);files[name]=await hashFile(to);
      assert(equal(files[name],await hashFile(from)),"Candidate backup copy differs.");
    }
    // Independent copy, unlocked using the backup's own password and recovery
    // envelope, not relying on the active database connection.
    const backupKey=await unlockEnvelope(join(backupRoot,PASSWORD),{password:plan.password},CANDIDATE_KEY_FORMAT);
    sameKey(await unlockEnvelope(join(backupRoot,RECOVERY),{recoveryIdentity:plan.recoveryIdentity},CANDIDATE_KEY_FORMAT),backupKey);
    const restorePath=join(checkpointParent,"verify-"+randomUUID()+".sqlite");
    copy(join(backupRoot,DB),restorePath);
    assert(equal(await hashFile(restorePath),files[DB]),"Independent copy differs.");
    let restored;
    try {
      restored=createCandidateAdapter(backupKey,root).open(restorePath);
      const readback=await describe(restored);
      assert(logicalDigest(readback)===sha,"Independent backup logical mismatch.");
      compareSource(source,readback);
    }finally{restored?.close();}
    for(const path of [restorePath,checkpoint.path])for(const extra of ["","-wal","-shm"])rmSync(path+extra,{force:true});
    assert(logicalDigest(await describe(vault))===sha,"Active candidate changed during backup.");
    vault.close();vault=undefined;
    const manifest={format:"PROVEIT-MIGRATION-BACKUP-v1",files,sourceSha256:source.report.fileSha256,logicalSha256:sha};
    writeExclusive(join(backupRoot,BACKUP_READY),JSON.stringify(manifest));
    // Final ciphertext hashes and manifest re-read before marking candidate ready.
    assert(equal(JSON.parse(readFileSync(join(backupRoot,BACKUP_READY),"utf8")),manifest),"Backup manifest differs.");
    for(const name of [DB,PASSWORD,RECOVERY])assert(equal(await hashFile(join(backupRoot,name)),files[name]),"Published backup differs.");
    phase="publication";
    writeExclusive(join(root,CANDIDATE_READY),JSON.stringify({format:"PROVEIT-MIGRATION-CANDIDATE-v1",sourceSha256:source.report.fileSha256,logicalSha256:sha}));
    published=true;
    return {
      result:{imported:true,encrypted:true,candidateOnly:true,sourceNotWritten:true,sourceSha256:source.report.fileSha256,
        caseCount:snapshot.verification.caseCount,folderCount:snapshot.verification.folderCount,quickCaptureCount:snapshot.verification.quickCaptureCount,
        recordCounts:snapshot.verification.recordCounts,originalCount:snapshot.verification.imageCount,
        missingReferences:snapshot.verification.currentMissingReferences,exactSourceMatch:true,reopenedVerified:true,
        backup:{verified:true,logicalMatch:true,independentUnlock:true,passwordAndRecoveryEnvelopesVerified:true,bytes:files[DB].size},
        workspaceRevision:snapshot.verification.workspaceRevision,logicalSha256:sha},
      workspacePath:root,backupPath:backupRoot,
    };
  }catch{throw Object.assign(new Error("Migration verification failed."),{phase});}
  finally {
    vault?.close();
    // Only directories allocated by this invocation, and only if not published.
    // Once a complete backup exists, retain it even if publication of the
    // candidate marker subsequently fails.
    if(!published&&madeBackup&&!existsSync(join(backupRoot,BACKUP_READY)))rmSync(backupRoot,{recursive:true,force:true});
    if(!published&&madeRoot)rmSync(root,{recursive:true,force:true});
  }
}
