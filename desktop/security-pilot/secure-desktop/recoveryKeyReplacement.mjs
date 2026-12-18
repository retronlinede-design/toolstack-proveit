// Password-authorized recovery-key replacement for a VERIFIED migration backup.
// The original database and all original envelopes remain untouched. Rewrapping
// the database key is not a database-key rotation or revocation of old copies.
import { randomUUID } from "node:crypto";
import { generateIdentity,identityToRecipient } from "age-encryption";
import { mkdirSync,rmSync,copyFileSync,constants } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { assert,createKeyEnvelopes,unlockEnvelope } from "../securityPrimitives.mjs";
import { createCandidateAdapter,CANDIDATE_KEY_FORMAT,CANDIDATE_PREFIX,CANDIDATE_MARKER,CANDIDATE_MARKER_TEXT } from "./migrationVaultProvider.mjs";
import { describe,logicalDigest,hashFile,parents,CANDIDATE_READY,BACKUP_READY } from "./migrationCandidate.mjs";
import { verifyCandidateBackup,candidatePaths } from "./candidateReader.mjs";
import { DB,PASSWORD,RECOVERY,writeExclusive,flush } from "./bundles.mjs";
const FILES=[DB,PASSWORD,RECOVERY],BACKUP_PREFIX="proveit-encrypted-backup-";
const fail=code=>{throw Object.assign(new Error(code),{code});};
export const replacementFailureMessages=Object.freeze({
  REPLACEMENT_SOURCE_FAILED:"K01 · Select an intact, completed encrypted migration backup.",
  REPLACEMENT_PASSWORD_FAILED:"K02 · The backup could not be unlocked with that passphrase.",
  REPLACEMENT_DESTINATION_FAILED:"K03 · Choose two distinct permanent parent folders outside existing vaults and backups.",
  REPLACEMENT_GENERATION_FAILED:"K04 · A new recovery identity could not be generated.",
  REPLACEMENT_KEY_MISMATCH:"K05 · The re-entered key does not match the newly generated recovery key. Check your saved copy.",
  REPLACEMENT_COPY_FAILED:"K06 · Could not write or verify the new encrypted files.",
  REPLACEMENT_VERIFY_FAILED:"K07 · The new copy did not pass independent credential and logical integrity verification.",
  REPLACEMENT_SOURCE_CHANGED:"K08 · The source backup changed during replacement. Repeat preparation.",
  REPLACEMENT_PUBLISH_FAILED:"K09 · New copies could not be marked ready.",
  REPLACEMENT_CLEANUP_FAILED:"K10 · Incomplete new directories could not be fully cleaned up. Do not use them.",
});
export async function prepareRecoveryReplacement({password,chooseBackup,chooseDestination}){
  let phase="SOURCE";
  try{
    const selected=await chooseBackup();
    if(!selected)return null;
    const source=await verifyCandidateBackup(selected);
    phase="PASSWORD";
    const key=await unlockEnvelope(join(source.root,PASSWORD),{password},CANDIDATE_KEY_FORMAT);
    phase="DESTINATION";
    const w=await chooseDestination("replacement-workspace");if(!w)return null;
    const b=await chooseDestination("replacement-backup");if(!b)return null;
    const [workspaceParent,backupParent]=parents(w,b);
    // No directory allocation, copies or source writes during preparation.
    phase="GENERATION";
    const recoveryIdentity=await generateIdentity();
    const recipient=await identityToRecipient(recoveryIdentity);
    const envelopes=await createKeyEnvelopes(key,password,recipient,CANDIDATE_KEY_FORMAT);
    // Reserve a shared label in memory, not on disk, so the user can label
    // the saved key with the exact future pair before any file is created.
    const outputId=randomUUID(),workspacePath=join(workspaceParent,CANDIDATE_PREFIX+outputId),backupPath=join(backupParent,BACKUP_PREFIX+outputId);
    return {plan:{source,key,password,recipient,envelopes,workspaceParent,backupParent,outputId,workspacePath,backupPath},recoveryIdentity};
  }catch{fail("REPLACEMENT_"+phase+"_FAILED");}
}
export async function confirmReplacementKey(plan,recoveryIdentity){
  // The actual key must be supplied again, from the user's saved copy. The
  // pending main-process plan retains only its public recipient, not the identity.
  try{assert(await identityToRecipient(recoveryIdentity)===plan.recipient,"Wrong recovery identity.");}
  catch{fail("REPLACEMENT_KEY_MISMATCH");}
}
async function recheckSource(plan){
  const current=await verifyCandidateBackup(plan.source.root);
  assert(equal(current.manifest,plan.source.manifest),"Source backup changed.");
  assert(equal(await unlockEnvelope(join(current.root,PASSWORD),{password:plan.password},CANDIDATE_KEY_FORMAT),plan.key),"Source credential changed.");
}
async function copyFile(from,to,expected){
  copyFileSync(from,to,constants.COPYFILE_EXCL);flush(to);
  const actual=await hashFile(to);
  assert(equal(actual,expected),"Encrypted file copy differs.");
  return actual;
}
async function verifyWithCredentials({databasePath,root,envelopeRoot,plan,recoveryIdentity}){
  let verification;
  for(const [name,credentials] of [[PASSWORD,{password:plan.password}],[RECOVERY,{recoveryIdentity}]]){
    const key=await unlockEnvelope(join(envelopeRoot,name),credentials,CANDIDATE_KEY_FORMAT);
    assert(equal(key,plan.key),"New envelope differs from source database key.");
    const vault=createCandidateAdapter(key,root).openReadOnly(databasePath);
    try{
      const snapshot=await describe(vault);
      assert(snapshot.verification.encrypted&&snapshot.verification.syntheticOnly===false&&logicalDigest(snapshot)===plan.source.manifest.logicalSha256,"New logical digest differs.");
      verification=snapshot.verification;
    }finally{vault.close();}
  }
  return verification;
}
export async function replaceRecoveryKey(plan,recoveryIdentity){
  await confirmReplacementKey(plan,recoveryIdentity);
  let phase="SOURCE_CHANGED",root,backupRoot,madeRoot=false,madeBackup=false,published=false;
  try{
    await recheckSource(plan);
    phase="DESTINATION_FAILED";
    const [workspaceParent,backupParent]=parents(plan.workspaceParent,plan.backupParent);
    assert(workspaceParent===plan.workspaceParent&&backupParent===plan.backupParent,"Destination changed.");
    assert(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(plan.outputId),"Invalid output identity.");
    root=join(workspaceParent,CANDIDATE_PREFIX+plan.outputId);
    backupRoot=join(backupParent,BACKUP_PREFIX+plan.outputId);
    assert(root===plan.workspacePath&&backupRoot===plan.backupPath,"Planned destination changed.");
    mkdirSync(root,{mode:0o700});madeRoot=true;
    mkdirSync(backupRoot,{mode:0o700});madeBackup=true;
    phase="COPY_FAILED";
    writeExclusive(join(root,CANDIDATE_MARKER),CANDIDATE_MARKER_TEXT);
    const checkpoints=join(root,"checkpoints");mkdirSync(checkpoints,{mode:0o700});
    const files={};
    files[DB]=await copyFile(join(plan.source.root,DB),join(root,DB),plan.source.manifest.files[DB]);
    for(const [name,bytes] of [[PASSWORD,plan.envelopes.password],[RECOVERY,plan.envelopes.recovery]]){
      writeExclusive(join(root,name),bytes);files[name]=await hashFile(join(root,name));
    }
    for(const name of FILES)await copyFile(join(root,name),join(backupRoot,name),files[name]);

    phase="VERIFY_FAILED";
    const verified=await verifyWithCredentials({databasePath:join(root,DB),root,envelopeRoot:root,plan,recoveryIdentity});
    // Verify the BACKUP independently through a new encrypted copy, not the
    // active candidate connection or a plaintext intermediate. Do not open
    // the backup database itself: SQLite may create sidecars.
    const restorePath=join(checkpoints,"verify-"+randomUUID()+".sqlite");
    await copyFile(join(backupRoot,DB),restorePath,files[DB]);
    const backupVerified=await verifyWithCredentials({databasePath:restorePath,root,envelopeRoot:backupRoot,plan,recoveryIdentity});
    assert(equal(verified,backupVerified),"Independent verification differs.");
    for(const suffix of ["","-wal","-shm","-journal"])rmSync(restorePath+suffix,{force:true});
    for(const name of FILES){
      assert(equal(await hashFile(join(root,name)),files[name]),"New candidate file changed.");
      assert(equal(await hashFile(join(backupRoot,name)),files[name]),"New backup file changed.");
    }
    phase="SOURCE_CHANGED";
    await recheckSource(plan);
    const {sourceSha256,logicalSha256}=plan.source.manifest;
    phase="PUBLISH_FAILED";
    const manifest={format:"PROVEIT-MIGRATION-BACKUP-v1",files,sourceSha256,logicalSha256};
    writeExclusive(join(backupRoot,BACKUP_READY),JSON.stringify(manifest));
    assert(equal((await verifyCandidateBackup(backupRoot)).manifest,manifest),"New backup manifest differs.");
    writeExclusive(join(root,CANDIDATE_READY),JSON.stringify({format:"PROVEIT-MIGRATION-CANDIDATE-v1",sourceSha256,logicalSha256}));
    candidatePaths(root);
    published=true;
    return {workspacePath:root,backupPath:backupRoot,result:{
      replacedRecoveryKey:true,readOnly:true,encrypted:true,verified:true,sourceNotWritten:true,databaseKeyRotated:false,
      sourceSha256,logicalSha256,exactMigrationMatch:true,caseCount:verified.caseCount,folderCount:verified.folderCount,
      quickCaptureCount:verified.quickCaptureCount,recordCounts:verified.recordCounts,originalCount:verified.imageCount,
      missingReferences:verified.currentMissingReferences,workspaceRevision:verified.workspaceRevision,
      passwordVerified:true,recoveryKeyVerified:true,backup:{verified:true,logicalMatch:true,independentUnlock:true,passwordAndRecoveryEnvelopesVerified:true,bytes:files[DB].size},
    }};
  }catch{fail("REPLACEMENT_"+phase);}
  finally{
    // Only directories allocated by this invocation; never delete the source,
    // a selected parent, an earlier generation or any existing workspace.
    if(!published){
      try{if(madeRoot)rmSync(root,{recursive:true,force:true});}
      catch{fail("REPLACEMENT_CLEANUP_FAILED");}
      finally{if(madeBackup){try{rmSync(backupRoot,{recursive:true,force:true});}catch{fail("REPLACEMENT_CLEANUP_FAILED");}}}
    }
  }
}
