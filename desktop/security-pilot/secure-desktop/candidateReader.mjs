// Independent reopen and recovery for real encrypted migration candidates.
// This path has no generic writes, synthetic record commands or network access.
import { randomUUID,createHash } from "node:crypto";
import { identityToRecipient } from "age-encryption";
import { realpathSync,lstatSync,readFileSync,readdirSync,mkdirSync,rmSync,copyFileSync,constants } from "node:fs";
import { join,basename } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { assert,unlockEnvelope } from "../securityPrimitives.mjs";
import { createCandidateAdapter,CANDIDATE_KEY_FORMAT,CANDIDATE_PREFIX,CANDIDATE_MARKER,CANDIDATE_MARKER_TEXT } from "./migrationVaultProvider.mjs";
import { describe,logicalDigest,hashFile,selectedParent,CANDIDATE_READY,BACKUP_READY } from "./migrationCandidate.mjs";
import { DB,PASSWORD,RECOVERY,writeExclusive,flush } from "./bundles.mjs";
import { inspectAttachmentDataUrl } from "../../../src/backup/attachmentIntegrity.js";
const uuid="[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SHA=/^[0-9a-f]{64}$/;
const MAX_DB=1024*1024*1024;
const FILES=[DB,PASSWORD,RECOVERY];
const fail=code=>{throw Object.assign(new Error(code),{code});};
const file=(root,name,max)=>{
  const path=join(root,name),info=lstatSync(path);
  assert(info.isFile()&&!info.isSymbolicLink()&&realpathSync(path)===path&&info.size>0&&info.size<=max,"Invalid candidate file.");
  return path;
};
const exactKeys=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")===[...keys].sort().join(",");
const content=(root,name,max)=>JSON.parse(readFileSync(file(root,name,max),"utf8"));
function realRoot(selected,prefix){
  const root=realpathSync(selected);
  assert(lstatSync(root).isDirectory()&&new RegExp("^"+prefix+uuid+"$").test(basename(root)),"Invalid migration folder.");
  return root;
}
export function candidatePaths(selected){
  const root=realRoot(selected,CANDIDATE_PREFIX);
  assert(readFileSync(file(root,CANDIDATE_MARKER,1024),"utf8")===CANDIDATE_MARKER_TEXT,"Invalid candidate marker.");
  const marker=content(root,CANDIDATE_READY,4096);
  assert(exactKeys(marker,["format","sourceSha256","logicalSha256"])&&marker.format==="PROVEIT-MIGRATION-CANDIDATE-v1"&&SHA.test(marker.sourceSha256)&&SHA.test(marker.logicalSha256),"Candidate incomplete.");
  for(const name of FILES)file(root,name,name===DB?MAX_DB:65536);
  // A published migration is quiescent; a nonempty WAL is unexpected. Never
  // attempt to replay a journal or silently recover an unknown active writer.
  for(const suffix of ["-wal","-journal"]){
    try{const item=lstatSync(join(root,DB+suffix));assert(item.isFile()&&!item.isSymbolicLink()&&item.size===0,"Candidate has pending writes.");}
    catch(error){if(error?.code!=="ENOENT")throw error;}
  }
  const shm=join(root,DB+"-shm");
  try{const item=lstatSync(shm);assert(item.isFile()&&!item.isSymbolicLink()&&realpathSync(shm)===shm,"Invalid candidate auxiliary file.");}
  catch(error){if(error?.code!=="ENOENT")throw error;}
  return {root,marker};
}
export async function verifyCandidateBackup(selected){
  const root=realRoot(selected,"proveit-encrypted-backup-");
  assert(equal(readdirSync(root).sort(),[...FILES,BACKUP_READY].sort()),"Unexpected backup files.");
  const manifest=content(root,BACKUP_READY,32768);
  assert(exactKeys(manifest,["format","files","sourceSha256","logicalSha256"])&&manifest.format==="PROVEIT-MIGRATION-BACKUP-v1"&&SHA.test(manifest.sourceSha256)&&SHA.test(manifest.logicalSha256)&&exactKeys(manifest.files,FILES),"Invalid candidate backup.");
  for(const name of FILES){
    const path=file(root,name,name===DB?MAX_DB:65536),entry=manifest.files[name];
    assert(exactKeys(entry,["size","sha256"])&&Number.isSafeInteger(entry.size)&&SHA.test(entry.sha256)&&equal(await hashFile(path),entry),"Encrypted backup checksum differs.");
  }
  return {root,manifest};
}
const credentialFile=credentials=>typeof credentials.password==="string"?PASSWORD:RECOVERY;
// Keep diagnosis local and stage-specific. In particular, a valid age identity
// does not prove that the selected envelope was encrypted for that identity.
export const unlockFailureMessages=Object.freeze({
  CANDIDATE_UNLOCK_FAILED_FOLDER:"U01 · Candidate folder or readiness verification failed.",
  CANDIDATE_UNLOCK_FAILED_KEY_FORMAT:"U02 · Recovery key could not be decoded or validated. Check the complete key.",
  CANDIDATE_UNLOCK_FAILED_ENVELOPE:"U03 · Credential could not unlock the selected key envelope. The key may not match this workspace, or the envelope may be damaged.",
  CANDIDATE_UNLOCK_FAILED_OPEN:"U04 · Key envelope unlocked, but the encrypted database could not be opened read-only.",
  CANDIDATE_UNLOCK_FAILED_VERIFY:"U05 · Database opened, but its logical integrity verification failed.",
});
async function openVerified(paths,credentials) {
  let phase="FOLDER",vault;
  try {
    const validated=candidatePaths(paths.root);
    if(typeof credentials.recoveryIdentity==="string"){
      phase="KEY_FORMAT";
      // The pinned age implementation checks the Bech32 checksum, prefix and
      // decoded length. Do not retain or expose the derived public recipient.
      await identityToRecipient(credentials.recoveryIdentity);
    }
    phase="ENVELOPE";
    const key=await unlockEnvelope(join(validated.root,credentialFile(credentials)),credentials,CANDIDATE_KEY_FORMAT);
    phase="OPEN";
    vault=createCandidateAdapter(key,validated.root).openReadOnly(join(validated.root,DB));
    phase="VERIFY";
    const snapshot=await describe(vault);
    assert(snapshot.verification.encrypted&&snapshot.verification.syntheticOnly===false&&logicalDigest(snapshot)===validated.marker.logicalSha256,"Candidate logical digest differs.");
    return {vault,snapshot,paths:validated};
  }catch{
    try{vault?.close();}catch{fail("CANDIDATE_UNLOCK_FAILED");}
    fail("CANDIDATE_UNLOCK_FAILED_"+phase);
  }
}

// Fixed recovery stages are safe to display. No native message, path,
// database contents, key material or stack trace crosses the main boundary.
export const recoveryFailureMessages=Object.freeze({
  CANDIDATE_RECOVERY_FAILED_SOURCE:"R01 · Backup folder or manifest verification failed.",
  CANDIDATE_RECOVERY_FAILED_CREDENTIAL:"R02 · Backup key envelope could not be unlocked.",
  CANDIDATE_RECOVERY_FAILED_DESTINATION:"R03 · New destination could not be created.",
  CANDIDATE_RECOVERY_FAILED_COPY:"R04 · Encrypted file copy, flush or checksum failed.",
  CANDIDATE_RECOVERY_FAILED_COPIED_KEY:"R05 · Copied key envelope verification failed.",
  CANDIDATE_RECOVERY_FAILED_OPEN:"R06 · Copied database could not be opened read-only.",
  CANDIDATE_RECOVERY_FAILED_VERIFY:"R07 · Copied database logical verification failed.",
  CANDIDATE_RECOVERY_FAILED_RECHECK:"R08 · Source backup recheck failed.",
  CANDIDATE_RECOVERY_FAILED_PUBLISH:"R09 · Recovered candidate could not be published.",
  CANDIDATE_RECOVERY_FAILED_READY:"R10 · Recovered candidate readiness check failed.",
  CANDIDATE_RECOVERY_FAILED_CLEANUP:"R11 · Incomplete new recovery directory could not be fully cleaned up. Do not use it.",
});
export async function recoverCandidateBackup({selected,destination,credentials}){
  let phase="SOURCE",root,allocated=false,vault;
  try {
    // Validate source and credentials before allocating a directory. Copy
    // encrypted bytes only; the verified source is never altered.
    const source=await verifyCandidateBackup(selected);
    phase="CREDENTIAL";
    const key=await unlockEnvelope(join(source.root,credentialFile(credentials)),credentials,CANDIDATE_KEY_FORMAT);
    phase="DESTINATION";
    const parent=selectedParent(destination);
    root=join(parent,CANDIDATE_PREFIX+randomUUID());
    mkdirSync(root,{mode:0o700});allocated=true;
    writeExclusive(join(root,CANDIDATE_MARKER),CANDIDATE_MARKER_TEXT);
    mkdirSync(join(root,"checkpoints"),{mode:0o700});
    phase="COPY";
    for(const name of FILES){
      const target=join(root,name);
      copyFileSync(join(source.root,name),target,constants.COPYFILE_EXCL);flush(target);
      assert(equal(await hashFile(target),source.manifest.files[name]),"Recovered encrypted bytes differ.");
    }
    phase="COPIED_KEY";
    const copiedKey=await unlockEnvelope(join(root,credentialFile(credentials)),credentials,CANDIDATE_KEY_FORMAT);
    assert(equal(copiedKey,key),"Recovered key differs.");
    phase="OPEN";
    vault=createCandidateAdapter(copiedKey,root).openReadOnly(join(root,DB));
    phase="VERIFY";
    const snapshot=await describe(vault);
    assert(logicalDigest(snapshot)===source.manifest.logicalSha256,"Independent recovered candidate differs.");
    vault.close();vault=undefined;
    phase="RECHECK";
    assert(equal((await verifyCandidateBackup(source.root)).manifest,source.manifest),"Backup changed during recovery.");
    phase="PUBLISH";
    writeExclusive(join(root,CANDIDATE_READY),JSON.stringify({format:"PROVEIT-MIGRATION-CANDIDATE-v1",sourceSha256:source.manifest.sourceSha256,logicalSha256:source.manifest.logicalSha256}));
    phase="READY";
    return {paths:candidatePaths(root),recovered:{verified:true,logicalMatch:true,method:typeof credentials.password==="string"?"password":"recovery"}};
  }catch{
    try{vault?.close();if(allocated)rmSync(root,{recursive:true,force:true});}
    catch{fail("CANDIDATE_RECOVERY_FAILED_CLEANUP");}
    fail("CANDIDATE_RECOVERY_FAILED_"+phase);
  }
}

// Limit renderer delivery to vetted nonactive raster data and small plain text;
// PDF/Word/other originals remain encrypted, with verified metadata only.
const RASTER=new Set(["image/png","image/jpeg","image/webp","image/gif"]);
function rasterSignature(mime,head){
  if(mime==="image/png")return head.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(mime==="image/jpeg")return head[0]===255&&head[1]===216&&head[2]===255;
  if(mime==="image/gif")return /^GIF8[79]a/.test(head.toString("ascii"));
  return head.subarray(0,4).toString("ascii")==="RIFF"&&head.subarray(8,12).toString("ascii")==="WEBP";
}
export function previewOriginal(entry){
  if(!entry)return undefined;
  const {bytes,byteLength}=inspectAttachmentDataUrl(entry.dataUrl);
  const mime=/^data:([^;,]+);base64,/i.exec(entry.dataUrl)?.[1]?.toLowerCase()||"application/octet-stream";
  const hash=createHash("sha256").update(Buffer.from(bytes,"base64")).digest("hex");
  const head=Buffer.from(bytes.slice(0,32),"base64");
  const allowed=(RASTER.has(mime)&&byteLength<=32*1024*1024&&rasterSignature(mime,head))||(mime==="text/plain"&&byteLength<=1024*1024);
  return {id:entry.id,verified:true,sha256:hash,byteLength,mimeType:mime,previewAvailable:allowed,...(allowed?{dataUrl:entry.dataUrl}:{})};
}

export function createCandidateReader({chooseCandidate=async()=>null,chooseCandidateBackup=async()=>null,chooseDestination=async()=>null}={}){
  let paths,session,recovered,failed=0,blockedUntil=0;
  const requireState=(condition,code)=>{if(!condition)fail(code);};
  function status(){
    if(!paths)return {state:"none"};
    const base={state:session?"unlocked":"locked",workspacePath:paths.root,readOnly:true};
    if(!session)return base;
    const {snapshot}=session,info=snapshot.verification;
    return {...base,summary:{readOnly:true,encrypted:true,verified:true,sourceSha256:paths.marker.sourceSha256,logicalSha256:paths.marker.logicalSha256,
      exactMigrationMatch:true,caseCount:info.caseCount,folderCount:info.folderCount,quickCaptureCount:info.quickCaptureCount,
      recordCounts:info.recordCounts,originalCount:info.imageCount,missingReferences:info.currentMissingReferences,workspaceRevision:info.workspaceRevision,
      recovered:recovered||null}};
  }
  function lock(){session?.vault.close();session=undefined;}
  return Object.freeze({
    status,
    async choose(completedPath){
      requireState(!session,"CANDIDATE_LOCK_FIRST");
      const selected=completedPath??await chooseCandidate();if(!selected)return status();
      try{paths=candidatePaths(selected);}catch{fail("CANDIDATE_FOLDER_FAILED");}
      recovered=undefined;return status();
    },
    async unlock(credentials){
      requireState(paths&&!session,"CANDIDATE_LOCK_FIRST");
      requireState(Date.now()>=blockedUntil,"TRY_LATER");
      try{session=await openVerified(paths,credentials);paths=session.paths;failed=0;blockedUntil=0;return status();}
      catch(error){lock();failed++;if(failed>=3){blockedUntil=Date.now()+15000;failed=0;}fail(Object.hasOwn(unlockFailureMessages,error?.code)?error.code:"CANDIDATE_UNLOCK_FAILED");}
    },
    async recover(credentials){
      requireState(!session,"CANDIDATE_LOCK_FIRST");
      requireState(Date.now()>=blockedUntil,"TRY_LATER");
      const selected=await chooseCandidateBackup();if(!selected)return status();
      const destination=await chooseDestination("migration-recovery");if(!destination)return status();
      try{const result=await recoverCandidateBackup({selected,destination,credentials});paths=result.paths;recovered=result.recovered;failed=0;blockedUntil=0;return status();}
      catch(error){failed++;if(failed>=3){blockedUntil=Date.now()+15000;failed=0;}fail(Object.hasOwn(recoveryFailureMessages,error?.code)?error.code:"CANDIDATE_RECOVERY_FAILED");}
    },
    lock(){lock();return status();},
    close(){lock();paths=undefined;recovered=undefined;},
    async view(action,...args){
      requireState(session,"CANDIDATE_LOCKED");
      if(action==="snapshot"&&!args.length){
        const {snapshot}=session,state=snapshot.workspace;
        return {syntheticOnly:false,readOnly:true,cases:structuredClone(snapshot.cases),
          workspace:{folders:structuredClone(state.folders),quickCaptures:structuredClone(state.quickCaptures),sequenceGroupMeta:structuredClone(state.sequenceGroupMeta),selectedCaseId:state.selectedCaseId,activeTab:state.activeTab},
          images:snapshot.images.map(([id])=>({id})),diagnostics:await session.vault.repository.getStorageDiagnostics(),inventory:await session.vault.repository.readAttachmentInventory()};
      }
      if(action==="original"&&args.length===1&&typeof args[0]==="string"&&args[0].length<=512&&session.snapshot.images.some(([id])=>id===args[0]))return {image:previewOriginal(await session.vault.repository.getImageById(args[0]))};
      fail("INVALID_REQUEST");
    }
  });
}
