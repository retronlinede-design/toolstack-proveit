// Real migrated data in a NEW marked writable copy, never the source candidate.
// All renderer requests are bounded native intents; no general repository IPC.
import { randomUUID } from "node:crypto";
import { realpathSync,lstatSync,readFileSync,readdirSync,mkdirSync,rmSync,copyFileSync,constants } from "node:fs";
import { basename,dirname,join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { assert,unlockEnvelope } from "../securityPrimitives.mjs";
import { createWorkingAdapter,CANDIDATE_KEY_FORMAT,WORKING_PREFIX,WORKING_MARKER,WORKING_MARKER_TEXT } from "./migrationVaultProvider.mjs";
import { describe,logicalDigest,hashFile,selectedParent,parents } from "./migrationCandidate.mjs";
import { verifyCandidateBackup,previewOriginal } from "./candidateReader.mjs";
import { DB,PASSWORD,RECOVERY,writeExclusive,flush } from "./bundles.mjs";
import { WRITER_LOCK,initializeWriterLock,acquireWriterLock } from "./workingWriterLock.mjs";
import { liveCaseView } from "./liveRecords.mjs";
import { normalizeStoredCase } from "../../../src/domain/caseNormalization.js";

export const isLiveWorking=paths=>paths?.marker?.purpose==="live";
export const WORKING_BACKUP_PREFIX="proveit-encrypted-working-backup-";
export const WORKING_READY="working-ready.json",WORKING_BACKUP_READY="working-backup.json";
const WORKSPACE_FORMAT="PROVEIT-WORKING-WORKSPACE-v1",BACKUP_FORMAT="PROVEIT-WORKING-BACKUP-v1";
const UUID="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SHA=/^[0-9a-f]{64}$/;
const FILES=[DB,PASSWORD,RECOVERY],MAX_DB=1024*1024*1024;
const TITLE="Generated STORAGE-10A validation — not actual evidence";
const UPDATED="Generated STORAGE-10A validation — reviewed";
const ORIGINAL="data:text/plain;base64,"+Buffer.from("PROVEIT-10A GENERATED VALIDATION ORIGINAL — NOT REAL EVIDENCE\n").toString("base64");
const fail=code=>{throw Object.assign(new Error(code),{code});};
const file=(root,name,max,empty=false)=>{
  const path=join(root,name),info=lstatSync(path);
  assert(info.isFile()&&!info.isSymbolicLink()&&realpathSync(path)===path&&(empty||info.size>0)&&info.size<=max,"Invalid working file.");
  return path;
};
const exact=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===[...keys].sort().join(",");
const purposeValid=(value,keys)=>exact(value,keys)||(exact(value,[...keys,"purpose"])&&value.purpose==="live");
const uuid=value=>typeof value==="string"&&new RegExp("^"+UUID+"$").test(value);
const entry=value=>exact(value,["size","sha256"])&&Number.isSafeInteger(value.size)&&value.size>0&&SHA.test(value.sha256);
const json=(root,name)=>JSON.parse(readFileSync(file(root,name,65536),"utf8"));
function realRoot(selected,prefix){
  const root=realpathSync(selected);
  assert(lstatSync(root).isDirectory()&&new RegExp("^"+prefix+UUID+"$").test(basename(root)),"Invalid working directory.");
  selectedParent(dirname(root)); // local permanent parent, outside other vaults
  return root;
}
const keyFile=credentials=>typeof credentials.password==="string"?PASSWORD:RECOVERY;
const readKey=(folder,credentials)=>unlockEnvelope(join(folder,keyFile(credentials)),credentials,CANDIDATE_KEY_FORMAT);
const copy=async(from,to,expected)=>{
  copyFileSync(from,to,constants.COPYFILE_EXCL);flush(to);
  const actual=await hashFile(to);
  assert(equal(actual,expected),"Copied encrypted file differs.");
  return actual;
};
function safeRemove(path){for(const suffix of ["","-wal","-shm","-journal"])rmSync(path+suffix,{force:true});}
export const workingErrors=Object.freeze({
  WORKING_LIVE_ONLY:"This action is unavailable for the selected workspace type.",
  WORKING_SOURCE:"W01 · Select a complete verified encrypted backup of the correct type.",
  WORKING_CREDENTIAL:"W02 · The selected key envelope could not be unlocked.",
  WORKING_DESTINATION:"W03 · Select a new permanent parent folder outside existing workspaces and backups.",
  WORKING_COPY:"W04 · The new encrypted copy could not be written or verified.",
  WORKING_VERIFY:"W05 · The encrypted data did not pass integrity verification.",
  WORKING_FOLDER:"W06 · Select the exact completed encrypted working-copy folder.",
  WORKING_BUSY:"W07 · This working copy is already open in another session. Close that session first.",
  WORKING_LOCKED:"Unlock the working copy first.",
  WORKING_CLOSE_FIRST:"Close the current working copy before changing workspaces.",
  WORKING_VALIDATION:"W08 · Validation save or readback could not be confirmed. Reopen the working copy before retrying.",
  WORKING_CHECKPOINT:"W09 · A separate verified working-copy backup could not be published.",
  WORKING_CLEANUP:"W10 · An incomplete newly created folder could not be fully cleaned up. Do not use it.",
});
export function workingPaths(selected){
  const root=realRoot(selected,WORKING_PREFIX);
  assert(readFileSync(file(root,WORKING_MARKER,1024),"utf8")===WORKING_MARKER_TEXT,"Working marker differs.");
  const marker=json(root,WORKING_READY);
  assert(purposeValid(marker,["format","workspaceId","validationId","sourceSha256","baselineLogicalSha256","initialLogicalSha256","envelopes"])&&marker.format===WORKSPACE_FORMAT&&uuid(marker.workspaceId)&&basename(root)===WORKING_PREFIX+marker.workspaceId&&uuid(marker.validationId)
    &&[marker.sourceSha256,marker.baselineLogicalSha256,marker.initialLogicalSha256].every(x=>SHA.test(x))&&exact(marker.envelopes,[PASSWORD,RECOVERY]),"Working directory not ready.");
  for(const name of FILES)file(root,name,name===DB?MAX_DB:65536);
  for(const name of [PASSWORD,RECOVERY])assert(entry(marker.envelopes[name]),"Invalid envelope fingerprint.");
  file(root,WRITER_LOCK,1024*1024);
  const checkpoints=join(root,"checkpoints");
  assert(lstatSync(checkpoints).isDirectory()&&realpathSync(checkpoints)===checkpoints,"Invalid checkpoint directory.");
  // A working copy may have committed WAL pages after an abrupt exit.
  // Never delete or bypass the WAL: SQLite replays it after the writer guard.
  for(const name of [DB,WRITER_LOCK])for(const suffix of ["-wal","-shm","-journal"]){
    try{file(root,name+suffix,MAX_DB,true);}catch(error){if(error?.code!=="ENOENT")throw error;}
  }
  return {root,marker,checkpoints};
}
export async function verifyWorkingBackup(selected){
  const root=realRoot(selected,WORKING_BACKUP_PREFIX);
  assert(equal(readdirSync(root).sort(),[...FILES,WORKING_BACKUP_READY].sort()),"Unexpected working backup files.");
  const manifest=json(root,WORKING_BACKUP_READY);
  assert(purposeValid(manifest,["format","files","sourceSha256","baselineLogicalSha256","logicalSha256","validationId","sourceWorkspaceId"])&&manifest.format===BACKUP_FORMAT
    &&[manifest.sourceSha256,manifest.baselineLogicalSha256,manifest.logicalSha256].every(x=>SHA.test(x))&&uuid(manifest.validationId)&&uuid(manifest.sourceWorkspaceId)&&exact(manifest.files,FILES),"Invalid working backup manifest.");
  for(const name of FILES)assert(entry(manifest.files[name])&&equal(await hashFile(file(root,name,name===DB?MAX_DB:65536)),manifest.files[name]),"Working backup checksum differs.");
  return {root,manifest};
}
async function inspectCopy(root,path,key,expectedDigest){
  const vault=createWorkingAdapter(key,root).openReadOnly(path);
  try{
    const snapshot=await describe(vault);
    assert(snapshot.verification.encrypted&&snapshot.verification.syntheticOnly===false&&logicalDigest(snapshot)===expectedDigest,"Working logical digest differs.");
    return snapshot;
  }finally{vault.close();}
}
export async function createWorkingCopy({selected,destination,credentials,kind="migration",purpose="validation"}){
  let phase="SOURCE",root,allocated=false;
  try{
    assert(["migration","working"].includes(kind),"Unknown source kind.");
    const verify=kind==="migration"?verifyCandidateBackup:verifyWorkingBackup;
    const source=await verify(selected),manifest=source.manifest;
    phase="CREDENTIAL";
    const key=await readKey(source.root,credentials);
    phase="DESTINATION";
    const parent=selectedParent(destination),workspaceId=randomUUID();
    root=join(parent,WORKING_PREFIX+workspaceId);
    mkdirSync(root,{mode:0o700});allocated=true;
    phase="COPY";
    writeExclusive(join(root,WORKING_MARKER),WORKING_MARKER_TEXT);
    mkdirSync(join(root,"checkpoints"),{mode:0o700});
    for(const name of FILES)await copy(join(source.root,name),join(root,name),manifest.files[name]);
    const copiedKey=await readKey(root,credentials);
    assert(equal(copiedKey,key),"Copied key differs.");
    phase="VERIFY";
    const snapshot=await inspectCopy(root,join(root,DB),copiedKey,manifest.logicalSha256);
    const validationId=kind==="migration"?randomUUID():manifest.validationId;
    const live=kind==="migration"?purpose==="live":manifest.purpose==="live";
    if(live)assert(!snapshot.cases.some(x=>x.id.startsWith("generated-storage-10a-")),"Validation copy cannot be promoted.");
    if(kind==="migration")assert(!snapshot.cases.some(x=>x.id==="generated-storage-10a-"+validationId),"Validation ID collision.");
    initializeWriterLock(root,copiedKey,workspaceId);
    for(const name of FILES)assert(equal(await hashFile(join(root,name)),manifest.files[name]),"New copy changed during verification.");
    assert(equal((await verify(source.root)).manifest,manifest),"Source backup changed.");
    const marker={format:WORKSPACE_FORMAT,workspaceId,validationId,...(live?{purpose:"live"}:{}),sourceSha256:manifest.sourceSha256,
      baselineLogicalSha256:kind==="migration"?manifest.logicalSha256:manifest.baselineLogicalSha256,initialLogicalSha256:manifest.logicalSha256,
      envelopes:{[PASSWORD]:manifest.files[PASSWORD],[RECOVERY]:manifest.files[RECOVERY]}};
    writeExclusive(join(root,WORKING_READY),JSON.stringify(marker));
    return {paths:workingPaths(root),placement:{kind:kind==="migration"?"migration-copy":"independent-working-recovery",verified:true,logicalMatch:true,method:typeof credentials.password==="string"?"password":"recovery"}};
  }catch{
    try{if(allocated)rmSync(root,{recursive:true,force:true});}
    catch{fail("WORKING_CLEANUP");}
    fail("WORKING_"+phase);
  }
}
async function verifyEnvelopes(paths){
  for(const name of [PASSWORD,RECOVERY])assert(equal(await hashFile(join(paths.root,name)),paths.marker.envelopes[name]),"Working key envelope changed.");
}
export async function openWorkingCopy(selected,credentials){
  let paths,key,guard,vault;
  try{paths=workingPaths(selected);await verifyEnvelopes(paths);}
  catch{fail("WORKING_FOLDER");}
  try{key=await readKey(paths.root,credentials);}catch{fail("WORKING_CREDENTIAL");}
  try{
    guard=acquireWriterLock(paths.root,key,paths.marker.workspaceId);
    vault=createWorkingAdapter(key,paths.root).open(join(paths.root,DB));
    const snapshot=await describe(vault);
    assert(snapshot.verification.encrypted&&snapshot.verification.syntheticOnly===false,"Working vault not verified.");
    if(isLiveWorking(paths))assert(!snapshot.cases.some(x=>x.id.startsWith("generated-storage-10a-")),"Validation data cannot be opened live.");
    return {paths,key,guard,vault,snapshot};
  }catch(error){
    try{vault?.close();}finally{guard?.close();}
    fail(error?.code==="WORKING_BUSY"?"WORKING_BUSY":"WORKING_VERIFY");
  }
}
export function closeWorkingCopy(session){
  if(session){try{session.vault.close();}finally{session.guard.close();}}
}
function validationIds(marker){
  const id=marker.validationId;
  return {caseId:"generated-storage-10a-"+id,incidentId:"generated-10a-incident-"+id,evidenceId:"generated-10a-evidence-"+id,imageId:"generated-10a-original-"+id};
}
function validationSummary(session){
  const ids=validationIds(session.paths.marker),item=session.snapshot.cases.find(x=>x.id===ids.caseId);
  if(!item)return null;
  const incident=item.incidents?.find(x=>x.id===ids.incidentId);
  assert(item.name===TITLE&&[TITLE,UPDATED].includes(incident?.title)&&item.evidence?.some(x=>x.id===ids.evidenceId)&&session.snapshot.images.some(([id])=>id===ids.imageId),"Validation case differs.");
  return {revision:item.revision,reviewed:incident.title===UPDATED,originalPresent:true};
}
// The first writable stage deliberately uses a single generated validation
// case on the real encrypted copy, not the user's migrated case records.
export async function saveWorkingValidation(session,edit=false){
  if(isLiveWorking(session.paths))fail("WORKING_LIVE_ONLY");
  const {vault,paths}=session,previous=session.snapshot,ids=validationIds(paths.marker);
  const existing=previous.cases.find(x=>x.id===ids.caseId);
  if(edit&&!existing)fail("WORKING_VALIDATION");
  if(existing){const state=validationSummary(session);if(!edit||state.reviewed)return state;}
  const attachment={id:"generated-10a-attachment-"+paths.marker.validationId,name:"generated-validation.txt",type:"text/plain",
    size:Buffer.from(ORIGINAL.split(",")[1],"base64").length,storage:{type:"indexeddb",imageId:ids.imageId}};
  const common={date:"2026-01-15",eventDate:"2026-01-15",createdAt:"2026-01-15T09:00:00.000Z"};
  const changed=existing?{...existing,incidents:existing.incidents.map(x=>x.id===ids.incidentId?{...x,title:UPDATED}:x)}:
    normalizeStoredCase({id:ids.caseId,name:TITLE,revision:1,incidents:[{...common,id:ids.incidentId,title:TITLE,description:"Generated validation record, not a real incident.",linkedEvidenceIds:[ids.evidenceId]}],
      evidence:[{...common,id:ids.evidenceId,title:"Generated validation original",description:"Generated file, not actual evidence.",linkedIncidentIds:[ids.incidentId],attachments:[attachment]}]});
  await vault.commitWorkspace({cases:[changed],images:existing?[]:[{id:ids.imageId,dataUrl:ORIGINAL,evidenceId:ids.evidenceId}],
    expectedCases:existing?[existing]:[],workspace:previous.workspace,expectedWorkspaceRevision:previous.workspace.revision,commandId:randomUUID()});
  const snapshot=await describe(vault);
  assert(equal(previous.cases.filter(x=>x.id!==ids.caseId),snapshot.cases.filter(x=>x.id!==ids.caseId)),"An existing case changed.");
  assert(equal(previous.images.filter(([id])=>id!==ids.imageId),snapshot.images.filter(([id])=>id!==ids.imageId)),"An existing original changed.");
  assert(equal(previous.missing,snapshot.missing),"Missing-reference inventory changed.");
  assert(equal({...previous.workspace,revision:snapshot.workspace.revision},snapshot.workspace),"Workspace metadata changed.");
  assert((await vault.repository.getImageById(ids.imageId))?.dataUrl===ORIGINAL,"Validation original readback differs.");
  session.snapshot=snapshot;
  const summary=validationSummary(session);
  assert(summary?.revision===(existing?existing.revision+1:1)&&summary.reviewed===edit,"Validation revision differs.");
  return summary;
}
export async function checkpointWorkingCopy(session,destination,credentials){
  const {paths,key,vault}=session;
  let backupRoot,checkpoint,restorePath,made=false,published=false,phase="CREDENTIAL";
  try{
    await verifyEnvelopes(paths);
    assert(equal(await readKey(paths.root,credentials),key),"Wrong checkpoint verification credential.");
    phase="DESTINATION";
    const [,parent]=parents(dirname(paths.root),destination);
    backupRoot=join(parent,WORKING_BACKUP_PREFIX+randomUUID());
    mkdirSync(backupRoot,{mode:0o700});made=true;
    phase="CHECKPOINT";
    const current=await describe(vault),digest=logicalDigest(current);
    checkpoint=await vault.createCheckpoint(paths.checkpoints);
    assert(equal(checkpoint.verification,current.verification),"SQLite checkpoint differs.");
    const files={[DB]:await copy(checkpoint.path,join(backupRoot,DB),await hashFile(checkpoint.path))};
    for(const name of [PASSWORD,RECOVERY])files[name]=await copy(join(paths.root,name),join(backupRoot,name),paths.marker.envelopes[name]);
    // Independent encrypted restoration from the backup's own envelope.
    const backupKey=await readKey(backupRoot,credentials);
    assert(equal(backupKey,key),"Backup unlocked with different database key.");
    restorePath=join(paths.checkpoints,"verify-"+randomUUID()+".sqlite");
    await copy(join(backupRoot,DB),restorePath,files[DB]);
    await inspectCopy(paths.root,restorePath,backupKey,digest);
    assert(logicalDigest(await describe(vault))===digest,"Active workspace changed during checkpoint.");
    const manifest={format:BACKUP_FORMAT,files,...(isLiveWorking(paths)?{purpose:"live"}:{}),sourceSha256:paths.marker.sourceSha256,baselineLogicalSha256:paths.marker.baselineLogicalSha256,
      logicalSha256:digest,validationId:paths.marker.validationId,sourceWorkspaceId:paths.marker.workspaceId};
    writeExclusive(join(backupRoot,WORKING_BACKUP_READY),JSON.stringify(manifest));
    await verifyWorkingBackup(backupRoot);
    published=true;
    session.snapshot=current;
    return {path:backupRoot,verified:true,logicalMatch:true,independentUnlock:true,method:typeof credentials.password==="string"?"password":"recovery",logicalSha256:digest,workspaceRevision:current.workspace.revision,bytes:files[DB].size};
  }catch{fail("WORKING_"+phase);}
  finally{
    try{if(restorePath)safeRemove(restorePath);if(checkpoint)safeRemove(checkpoint.path);if(made&&!published)rmSync(backupRoot,{recursive:true,force:true});}
    catch{fail("WORKING_CLEANUP");}
  }
}
export function workingSummary(session,placement,backup){
  const {snapshot,paths}=session,info=snapshot.verification,digest=logicalDigest(snapshot);
  return {workingCopy:true,liveWorkspace:isLiveWorking(paths),encrypted:true,verified:true,writerLocked:true,sourceSha256:paths.marker.sourceSha256,baselineLogicalSha256:paths.marker.baselineLogicalSha256,
    logicalSha256:digest,initialCopyMatch:digest===paths.marker.initialLogicalSha256,caseCount:info.caseCount,folderCount:info.folderCount,quickCaptureCount:info.quickCaptureCount,
    recordCounts:info.recordCounts,originalCount:info.imageCount,missingReferences:info.currentMissingReferences,workspaceRevision:info.workspaceRevision,
    validation:validationSummary(session),placement:placement||null,
    backup:backup?{...backup,path:undefined,current:backup.logicalSha256===digest}:null};
}
export async function workingReadView(session,action,...args){
  assert(session,"Working copy locked.");
  const {snapshot,vault}=session;
  if(action==="snapshot"&&!args.length){
    const state=snapshot.workspace;
    return {syntheticOnly:false,readOnly:!isLiveWorking(session.paths),liveWorkspace:isLiveWorking(session.paths),cases:isLiveWorking(session.paths)?snapshot.cases.map(item=>liveCaseView(item,state)):structuredClone(snapshot.cases),
      workspace:{folders:structuredClone(state.folders),quickCaptures:structuredClone(state.quickCaptures),sequenceGroupMeta:structuredClone(state.sequenceGroupMeta),selectedCaseId:state.selectedCaseId,activeTab:state.activeTab},
      images:snapshot.images.map(([id])=>({id})),diagnostics:await vault.repository.getStorageDiagnostics(),inventory:await vault.repository.readAttachmentInventory()};
  }
  if(action==="original"&&args.length===1&&typeof args[0]==="string"&&args[0].length<=512&&snapshot.images.some(([id])=>id===args[0]))return {image:previewOriginal(await vault.repository.getImageById(args[0]))};
  fail("INVALID_REQUEST");
}
