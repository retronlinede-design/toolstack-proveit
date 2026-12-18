// Fixed generated records only. File selection is a trusted main-process callback.
import { randomBytes, randomUUID } from "node:crypto";
import { generateIdentity, identityToRecipient } from "age-encryption";
import { lstatSync, realpathSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { createEncryptedWorkspaceAdapter, WORKSPACE_KEY_FORMAT } from "../encryptedWorkspaceProvider.mjs";
import { assert, createKeyEnvelopes, unlockEnvelope } from "../securityPrimitives.mjs";
import { DB, PASSWORD, RECOVERY, READY, writeExclusive, createBundle, restoreCheck, copyPortableBundle, inspectPortableBundle, describe, logicalDigest } from "./bundles.mjs";

import { READY_FORMAT, openPaths, checkDirectory, selectDestination, recoverDurableWorkspace } from "./durableWorkspace.mjs";
import { executeFullAction, validateFullArgs } from "./fullWorkspace.mjs";
import { createCandidateReader } from "./candidateReader.mjs";
import { prepareCandidateMigration, migrateCandidate } from "./migrationCandidate.mjs";
import { prepareRecoveryReplacement, confirmReplacementKey, replaceRecoveryKey, replacementFailureMessages } from "./recoveryKeyReplacement.mjs";
import { createWorkingSession, WORKING_ACTIONS, isWorkingRecovery } from "./workingSession.mjs";
import { inspectMigrationFile } from "./migrationCheck.mjs";
import { readGeneratedCases } from "./generatedWorkspace.mjs";
import { createAttachmentDraft, verifyGeneratedOriginal } from "./generatedAttachments.mjs";
import { collectEmbeddedCaseImageIds } from "../../../src/storage/attachmentInventory.js";
import { CASE_ID, RECORD_ID, TITLES, executeCaseAction, validateCaseArgs } from "./caseWorkspace.mjs";
const MAX_INCIDENTS = 20;
export const ACTIONS = Object.freeze({ status: 0, create: 1, choose: 0, acknowledge: 0,
  unlockPassword: 1, unlockRecovery: 1, lock: 0, saveSample: 0, checkpoint: 0,
  verifyBackup: 0, restorePassword: 1, restoreRecovery: 1, copySummary: 0,
  makeDurable:0, externalBackup:0, recoverPortablePassword:1, recoverPortableRecovery:1, inspectBrowserBackup:0, copyMigrationCheck:0, prepareMigration:1, finishMigration:0, cancelMigration:0, copyMigrationResult:0, chooseCandidate:0, unlockCandidatePassword:1, unlockCandidateRecovery:1, recoverCandidatePassword:1, recoverCandidateRecovery:1, lockCandidate:0, closeCandidate:0, copyCandidateResult:0, prepareRecoveryReplacement:1, finishRecoveryReplacement:1, cancelRecoveryReplacement:0, copyReplacementResult:0, openReplacementCandidate:0, dismissReplacementResult:0, ...WORKING_ACTIONS });
export class PilotError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const requireState = (condition, code) => { if (!condition) throw new PilotError(code); };
export function validateArgs(action, args) {
  requireState(Object.hasOwn(ACTIONS, action) && args.length === ACTIONS[action], "INVALID_REQUEST");
  if (ACTIONS[action] === 1) {
    const value = args[0];
    const recovery = action === "unlockRecovery" || action === "restoreRecovery" || action === "recoverPortableRecovery" || action === "unlockCandidateRecovery" || action === "recoverCandidateRecovery" || action === "finishRecoveryReplacement" || isWorkingRecovery(action);
    requireState(typeof value === "string" && value.length <= 160 &&
      (recovery ? /^AGE-SECRET-KEY-1[0-9A-Z]{40,100}$/.test(value) : value.length >= 12 && !/[\x00-\x1f\x7f]/.test(value)), "INVALID_CREDENTIAL");
  }
}
function checkpointCandidates(paths) {
  checkDirectory(paths.checkpointDirectory);
  return readdirSync(paths.checkpointDirectory, { withFileTypes: true })
    .filter(x => x.isDirectory() && /^generation-[0-9a-f-]{36}$/.test(x.name))
    .map(x => ({ path: join(paths.checkpointDirectory, x.name), mtime: lstatSync(join(paths.checkpointDirectory, x.name)).mtimeMs }))
    .sort((a,b) => b.mtime - a.mtime || b.path.localeCompare(a.path));
}
export function createSecureDesktopController({ chooseDirectory = async () => null, chooseDestination = async () => null, chooseGeneration = async () => null, chooseBrowserBackup = async () => null, confirmMigration = async () => false, chooseCandidate = async () => null, chooseCandidateBackup = async () => null, chooseWorking = async () => null, chooseWorkingBackup = async () => null, copyToClipboard = () => {}, chooseTestFiles = async () => [], chooseLiveFiles = async () => [] } = {}) {
  const draft = createAttachmentDraft(chooseTestFiles);
  const candidate=createCandidateReader({chooseCandidate,chooseCandidateBackup,chooseDestination});
  const working=createWorkingSession({chooseWorking,chooseCandidateBackup,chooseWorkingBackup,chooseDestination,copyToClipboard,chooseLiveFiles});
  let paths, vault, keyPayload, recoveryPending = false, backup, restored, busy = false, closing = false, activeWork = Promise.resolve();
  let failedAttempts = 0, blockedUntil = 0, placementVerification = null, migrationCheck = null, migrationSourcePath = null, migrationPlan = null, migrationResult = null;
  let replacementPlan=null,replacementResult=null;

  async function status(message = "") {
    const base = { syntheticOnly: true, state: vault ? (recoveryPending ? "recovery" : "unlocked") : paths ? "locked" : "welcome",
      workspace: paths ? basename(paths.root) : null, workspacePath:paths?.root ?? null, placement:paths?.placement ?? null, message };
    // Locked status may never expose record counts, metadata, originals or keys.
    if (!vault || recoveryPending) return !paths ? {...base,
      ...(migrationCheck?{migrationCheck}:{}),...(migrationPlan?{migrationPrepared:true}:{}),
      ...(migrationResult?{migrationResult}:{}),...(replacementPlan?{replacementPrepared:true,replacementTargets:{workspacePath:replacementPlan.workspacePath,backupPath:replacementPlan.backupPath}}:{}),
      ...(replacementResult?{replacementResult}:{}),candidate: candidate.status(),working:working.status(),
    } : base;
    const info = vault.verify();
    const cases=await readGeneratedCases(vault);
    const folders=vault.readWorkspace().folders;
    const savedCases=cases.map(c=>({id:c.id,name:c.name,revision:c.revision,folderId:c.folderId || null,
      folderName:folders.find(f=>f.id===c.folderId)?.name || (c.folderId?"Folder unavailable (shown in Inbox)":"Inbox")}));
    const item=cases.find(c=>c.id===CASE_ID);
    const fixture = item?.incidents?.find(x => x.id === RECORD_ID);
    const sampleAttachments = {image:0,pdf:0,text:0,word:0};
    for (const id of new Set(cases.flatMap(c=>[...collectEmbeddedCaseImageIds(c)]))) {
      if (!id.startsWith("generated-07b-")) continue;
      const verified = await verifyGeneratedOriginal(id,await vault.repository.getImageById(id));
      const key = {"image/png":"image","application/pdf":"pdf","text/plain":"text","application/vnd.openxmlformats-officedocument.wordprocessingml.document":"word"}[verified.dataUrl.split(";")[0].slice(5)];
      if(key)sampleAttachments[key]++;
    }
    return { ...base, placementVerification, encrypted: true, verified: info.verified, caseCount: info.caseCount, incidentCount: info.recordCounts.incidents,
      ...(fixture && TITLES.includes(fixture.title) ? { caseView: { generatedTitle: fixture.title, evidenceCount: item?.evidence?.length || 0 } } : {}),
      sampleAttachments, originalCount: info.imageCount, revision: item?.revision || 0, evidenceCount: info.recordCounts.evidence,
      savedCases, recordCounts:info.recordCounts, folderCount:info.folderCount, workspaceRevision:info.workspaceRevision, caseRevisions:cases.map(c=>({id:c.id,revision:c.revision})), missingReferences: info.currentMissingReferences,
      canSave: (item?.incidents?.length || 0) < MAX_INCIDENTS,
      backupPath: backup?.path ?? null, backup: backup ? { location:backup.location || "workspace",verified: backup.verified === true, revision: backup.revision ?? null, workspaceRevision:backup.workspaceRevision ?? null, caseRevisions:backup.caseRevisions ?? null, bytes: backup.bytes ?? null } : null,
      restored: restored || null };
  }
  function lock() {
    draft.clear();
    // Drop adapter and key references only after successful native close.
    if (vault) vault.close();
    vault = undefined; keyPayload = undefined; recoveryPending = false; backup = undefined; restored = undefined;
  }
  function requireUnlocked() {
    requireState(!!vault && !recoveryPending, "LOCKED");
  }
  async function unlock(credentials) {
    requireState(paths && !vault, "NOT_LOCKED");
    requireState(Date.now() >= blockedUntil, "TRY_LATER");
    let opened;
    try {
      paths = openPaths(paths.root);
      const envelope = "password" in credentials ? PASSWORD : RECOVERY;
      const payload = await unlockEnvelope(join(paths.root, envelope), credentials, WORKSPACE_KEY_FORMAT);
      opened = createEncryptedWorkspaceAdapter(payload,{workspaceRoot:paths.root}).open(paths.databasePath);
      opened.verify(); // Fail closed on DB corruption before session unlock.
      await readGeneratedCases(opened);
      const latest = checkpointCandidates(paths)[0];
      vault = opened; opened = undefined; keyPayload = payload; failedAttempts = 0; blockedUntil = 0;
      backup = latest ? { path: latest.path, verified: false, location:"workspace" } : undefined;
      restored = undefined;
      return status("Workspace unlocked.");
    } catch { opened?.close(); lock(); failedAttempts++; if (failedAttempts >= 3) { blockedUntil = Date.now() + 15_000; failedAttempts = 0; } throw new PilotError("UNLOCK_FAILED"); }
  }

  async function doRestore(credentials) {
    requireUnlocked(); requireState(backup, "NO_BACKUP");
    try {
      restored = { ...(await restoreCheck({ path: backup.path, keyPayload, activeVault: vault, credentials })), method: "password" in credentials ? "password" : "recovery" };
      return status("Separate restore verified. Your active workspace was not replaced.");
    } catch { restored = undefined; throw new PilotError("RESTORE_FAILED"); }
  }
  async function recoverPortable(credentials) {
    requireState(!vault,"LOCK_FIRST");
    migrationCheck = null; migrationSourcePath=null; migrationResult=null;
    const selected=await chooseGeneration();
    if(!selected)return status("No backup selected.");
    const destination=await chooseDestination("recovery");
    if(!destination)return status("No recovery destination selected.");
    let parent;
    try{parent=selectDestination(destination,paths?.root);}catch{throw new PilotError("INVALID_DESTINATION");}
    try {
      const result=await recoverDurableWorkspace({generation:realpathSync(selected),parent,credentials});
      paths=result.paths;backup=undefined;restored=undefined;failedAttempts=0;blockedUntil=0;
      placementVerification={kind:"independent-backup-recovery",logicalMatch:result.logicalMatch,caseCount:result.caseCount,originalCount:result.originalCount,workspaceRevision:result.workspaceRevision};
      return status("Independent recovered workspace verified. Unlock the new copy; the backup and previous workspace are unchanged.");
    }catch{throw new PilotError("RESTORE_FAILED");}
  }
  async function candidateAction(action,...args){
    requireState(!paths&&!vault&&!migrationPlan,"CANDIDATE_LOCK_FIRST");
    try{
      await candidate[action](...args);
      migrationCheck=null;migrationSourcePath=null;migrationResult=null;
      return status(action==="recover"?"Recovered candidate verified. Unlock the new copy.":action==="unlock"?"Encrypted candidate verified and unlocked read-only.":"Candidate state updated.");
    }catch(error){throw new PilotError(error?.code||"CANDIDATE_UNLOCK_FAILED");}
  }
  const replacementError=error=>new PilotError(Object.hasOwn(replacementFailureMessages,error?.code)?error.code:"REPLACEMENT_VERIFY_FAILED");
  const handlers = {
    async prepareRecoveryReplacement(password){
      requireState(!paths&&!vault&&!migrationPlan&&!replacementPlan&&!replacementResult&&candidate.status().state==="none","REPLACEMENT_WELCOME_ONLY");
      requireState(Date.now()>=blockedUntil,"TRY_LATER");
      migrationCheck=null;migrationSourcePath=null;migrationResult=null;
      try{
        const prepared=await prepareRecoveryReplacement({password,chooseBackup:chooseCandidateBackup,chooseDestination});
        if(!prepared)return status("Recovery-key replacement cancelled. Nothing was changed.");
        replacementPlan=prepared.plan;failedAttempts=0;blockedUntil=0;
        return {...await status("Save the new recovery key securely, then re-enter it from your saved copy."),replacementRecoveryKey:prepared.recoveryIdentity};
      }catch(error){
        replacementPlan=null;
        if(error?.code==="REPLACEMENT_PASSWORD_FAILED"){failedAttempts++;if(failedAttempts>=3){blockedUntil=Date.now()+15000;failedAttempts=0;}}
        throw replacementError(error);
      }
    },
    async finishRecoveryReplacement(recoveryIdentity){
      requireState(replacementPlan&&!paths&&!vault&&candidate.status().state==="none","REPLACEMENT_NOT_PENDING");
      const plan=replacementPlan;
      // A re-entry error leaves the plan pending and all folders untouched.
      try{await confirmReplacementKey(plan,recoveryIdentity);}catch(error){throw replacementError(error);}
      replacementPlan=null;
      try{
        replacementResult=await replaceRecoveryKey(plan,recoveryIdentity);
        return status("New workspace and separate backup verified with both credentials. Original files preserved.");
      }catch(error){throw replacementError(error);}
    },
    async cancelRecoveryReplacement(){
      requireState(replacementPlan,"REPLACEMENT_NOT_PENDING");
      replacementPlan=null;return status("Recovery-key replacement cancelled. Nothing was changed.");
    },
    async copyReplacementResult(){
      requireState(replacementResult,"REPLACEMENT_NOT_PENDING");
      copyToClipboard(JSON.stringify(replacementResult.result,null,2));
      return status("Replacement verification copied. No credentials or paths included.");
    },
    async openReplacementCandidate(){
      requireState(replacementResult&&!paths&&!vault&&candidate.status().state==="none","REPLACEMENT_WELCOME_ONLY");
      await candidateAction("choose",replacementResult.workspacePath);
      replacementResult=null;
      return status("New verified workspace selected. Unlock it using your newly saved recovery key.");
    },
    async dismissReplacementResult(){
      replacementResult=null;return status("New encrypted folders retained. You may open them at any time.");
    },
    status: () => status(),
    chooseCandidate:()=>candidateAction("choose"),
    unlockCandidatePassword:password=>candidateAction("unlock",{password}),
    unlockCandidateRecovery:recoveryIdentity=>candidateAction("unlock",{recoveryIdentity}),
    recoverCandidatePassword:password=>candidateAction("recover",{password}),
    recoverCandidateRecovery:recoveryIdentity=>candidateAction("recover",{recoveryIdentity}),
    lockCandidate:()=>candidateAction("lock"),
    closeCandidate:()=>candidateAction("close"),
    async copyCandidateResult(){
      const summary=candidate.status().summary;
      requireState(summary,"CANDIDATE_LOCKED");
      copyToClipboard(JSON.stringify(summary,null,2));
      return status("Candidate verification summary copied. No credentials or local paths included.");
    },
    async inspectBrowserBackup() {
      requireState(!paths && !vault,"MIGRATION_WELCOME_ONLY");
      migrationCheck = null; migrationSourcePath = null; migrationResult = null;
      const selected = await chooseBrowserBackup();
      if (!selected) return status("No backup selected.");
      migrationCheck = await inspectMigrationFile(selected);
      if(migrationCheck.outcome!=="blocked")migrationSourcePath=selected;
      return status("Read-only backup check finished. Nothing imported or changed.");
    },
    async copyMigrationCheck() {
      requireState(!paths && !vault && migrationCheck,"NO_MIGRATION_CHECK");
      copyToClipboard(JSON.stringify(migrationCheck,null,2));
      return status("Backup check summary copied. No case contents or paths included.");
    },
    async prepareMigration(password) {
      requireState(!paths&&!vault&&migrationSourcePath&&migrationCheck?.outcome!=="blocked"&&!migrationResult,"NO_MIGRATION_CHECK");
      try {
        migrationPlan=await prepareCandidateMigration({sourcePath:migrationSourcePath,sourceSha256:migrationCheck.fileSha256,password,confirm:confirmMigration,chooseDestination});
        if(!migrationPlan)return status("Migration cancelled. No data was imported.");
        return {...await status("Save the new recovery key securely before starting migration."),migrationRecoveryKey:migrationPlan.recoveryIdentity};
      }catch{migrationPlan=null;throw new PilotError("MIGRATION_PREPARATION_FAILED");}
    },
    async cancelMigration() {
      requireState(migrationPlan,"NO_MIGRATION_CHECK");
      migrationPlan=null;return status("Migration cancelled. No data was imported.");
    },
    async finishMigration() {
      requireState(!paths&&!vault&&migrationPlan,"NO_MIGRATION_CHECK");
      const plan=migrationPlan;migrationPlan=null;
      try{
        migrationResult=await migrateCandidate(plan);
        migrationSourcePath=null;
        return status("New encrypted candidate and independent backup verified. No browser data was changed.");
      }catch(error){throw new PilotError(error?.phase==="backup"?"MIGRATION_BACKUP_FAILED":error?.phase==="candidate"?"MIGRATION_CANDIDATE_FAILED":"MIGRATION_FAILED");}
    },
    async copyMigrationResult() {
      requireState(!paths&&!vault&&migrationResult,"NO_MIGRATION_CHECK");
      copyToClipboard(JSON.stringify(migrationResult.result,null,2));
      return status("Migration verification summary copied. No credentials or local paths included.");
    },
    async create(password) {
      requireState(!vault, "LOCK_FIRST");
      migrationCheck = null; migrationSourcePath=null; migrationResult=null;
      const payload = { format: WORKSPACE_KEY_FORMAT, vaultId: randomUUID(), databaseKey: randomBytes(32).toString("hex") };
      const identity = await generateIdentity();
      const envelopes = await createKeyEnvelopes(payload, password, await identityToRecipient(identity), WORKSPACE_KEY_FORMAT);
      const adapter = createEncryptedWorkspaceAdapter(payload);
      const created = adapter.createDirectory();
      let initialized;
      try {
        initialized = adapter.create(created.databasePath);
        assert(initialized.verify().caseCount === 0, "New vault not empty.");
        writeExclusive(join(created.root, PASSWORD), envelopes.password);
        writeExclusive(join(created.root, RECOVERY), envelopes.recovery);
        // Verify both generated envelopes before publishing setup completion.
        for (const [file, credentials] of [[PASSWORD, { password }], [RECOVERY, { recoveryIdentity: identity }]]) {
          const check = await unlockEnvelope(join(created.root, file), credentials, WORKSPACE_KEY_FORMAT);
          assert(check.vaultId === payload.vaultId && check.databaseKey === payload.databaseKey, "Key setup verification failed.");
        }
        writeExclusive(join(created.root, READY), JSON.stringify({ format: READY_FORMAT }));
        paths = openPaths(created.root); placementVerification=null;
        vault = initialized; initialized = undefined; keyPayload = payload; recoveryPending = true; backup = undefined; restored = undefined;
        return { ...(await status("Save the generated test recovery key before continuing.")), recoveryKey: identity };
      } catch (error) {
        initialized?.close();
        if (vault && paths?.root === created.root) { lock(); paths = undefined; }
        rmSync(created.root, { recursive: true, force: true });
        throw error;
      }
    },
    async choose() {
      requireState(!vault, "LOCK_FIRST");
      migrationCheck = null; migrationSourcePath=null; migrationResult=null;
      const selected = await chooseDirectory();
      if (!selected) return status("No workspace selected.");
      let candidate;
      try{candidate=openPaths(selected);}catch{throw new PilotError("INVALID_WORKSPACE");}
      paths = candidate; placementVerification=null; backup = undefined; restored = undefined; failedAttempts = 0; blockedUntil = 0;
      return status("Test workspace selected. Unlock to verify.");
    },
    async acknowledge() {
      requireState(vault && recoveryPending, "NOT_SETUP");
      recoveryPending = false;
      return status("Secure test workspace ready.");
    },
    unlockPassword: password => unlock({ password }),
    unlockRecovery: recoveryIdentity => unlock({ recoveryIdentity }),
    async lock() { requireState(vault, "LOCKED"); lock(); return status("Workspace locked. Credentials required."); },
    async saveSample() {
      requireUnlocked();
      const current = (await readGeneratedCases(vault)).find(c=>c.id===CASE_ID);
      const incidents = current?.incidents || [];
      requireState(incidents.length < MAX_INCIDENTS, "SAMPLE_LIMIT");
      const id = randomUUID(), n = incidents.length + 1, imageId = "generated-image-" + id;
      const bytes = Buffer.from("PROVEIT-06A-GENERATED-ORIGINAL-" + n);
      const state = vault.readWorkspace();
      await vault.commitWorkspace({
        cases: [{ ...(current || { id: CASE_ID, name: "Generated secure desktop case" }),
          incidents: [...incidents, { id: "generated-incident-" + id, title: "Generated incident " + n,
            attachments: [{ id: "generated-attachment-" + id, name: "generated-" + n + ".txt", size: bytes.length, storage: { type: "indexeddb", imageId } }] }] }],
        images: [{ id: imageId, dataUrl: "data:application/octet-stream;base64," + bytes.toString("base64") }],
        workspace: { ...state, folders: state.folders.some(f=>f.id==="generated-folder")?state.folders:[...state.folders,{ id: "generated-folder", name: "Generated validation folder" }], selectedCaseId: CASE_ID, activeTab: "incidents" },
        expectedWorkspaceRevision: state.revision, commandId: randomUUID(),
      });
      return status("Generated record and original saved together.");
    },
    async checkpoint() {
      requireUnlocked();
      const generation = await createBundle(vault, paths, keyPayload);
      backup = { ...generation, verified: true, location:"workspace" }; restored = undefined;
      return status("Encrypted checkpoint created and verified.");
    },
    async verifyBackup() {
      requireUnlocked(); requireState(backup, "NO_BACKUP");
      const prior=backup;
      backup={path:prior.path,location:prior.location,verified:false};restored=undefined;
      const {checked,manifest}=await inspectPortableBundle(prior.path,keyPayload);
      backup={...prior,verified:true,bytes:manifest.files[DB].size,workspaceRevision:checked.workspace.revision,
        revision:checked.cases.find(c=>c.id===CASE_ID)?.revision ?? null,
        caseRevisions:checked.cases.map(c=>({id:c.id,revision:c.revision}))};
      return status("Backup ciphertext and logical database integrity verified.");
    },
    async makeDurable() {
      requireUnlocked(); requireState(paths.placement==="temporary","ALREADY_DURABLE");
      const selected=await chooseDestination("workspace");
      if(!selected)return status("No destination selected.");
      let parent;
      try{parent=selectDestination(selected,paths.root);}catch{throw new PilotError("INVALID_DESTINATION");}
      const original=await describe(vault);
      const generation=await createBundle(vault,paths,keyPayload);
      const result=await recoverDurableWorkspace({generation:generation.path,parent,keyPayload});
      assert(logicalDigest(await describe(vault))===logicalDigest(original),"Source changed during copy.");
      lock(); paths=result.paths;
      placementVerification={kind:"permanent-copy",logicalMatch:result.logicalMatch,caseCount:result.caseCount,originalCount:result.originalCount,workspaceRevision:result.workspaceRevision};
      return status("Permanent generated copy verified. Original preserved. Unlock the new copy using the same test credential.");
    },
    async externalBackup() {
      requireUnlocked();
      const selected=await chooseDestination("backup");
      if(!selected)return status("No backup destination selected.");
      let parent;
      try{parent=selectDestination(selected,paths.root);}catch{throw new PilotError("INVALID_DESTINATION");}
      const generation=await createBundle(vault,paths,keyPayload);
      const portable=await copyPortableBundle(generation.path,parent);
      const {checked}=await inspectPortableBundle(portable.path,keyPayload);
      assert(logicalDigest(checked)===logicalDigest(await describe(vault)),"External backup differs.");
      backup={...generation,...portable,verified:true,location:"separate-folder"};restored=undefined;
      return status("Separate encrypted backup copied and verified.");
    },
    recoverPortablePassword: password=>recoverPortable({password}),
    recoverPortableRecovery: recoveryIdentity=>recoverPortable({recoveryIdentity}),
    restorePassword: password => doRestore({ password }),
    restoreRecovery: recoveryIdentity => doRestore({ recoveryIdentity }),
    async copySummary() {
      requireUnlocked();
      const { workspace: _workspace, workspacePath: _workspacePath, backupPath: _backupPath, message: _message, ...summary } = await status();
      copyToClipboard(JSON.stringify(summary, null, 2));
      return status("Test summary copied. No credentials or file paths included.");
    },
  };

  function serial(work) {
    if (closing || busy) return Promise.reject(new PilotError("BUSY"));
    busy = true;
    const result = Promise.resolve().then(work).finally(() => { busy = false; });
    activeWork = result.catch(() => {});
    return result;
  }
  function execute(action, ...args) {
    if (closing || busy) return Promise.reject(new PilotError("BUSY"));
    try { validateArgs(action, args); } catch (error) { return Promise.reject(error); }
    if(working.status().state!=="none"&&action!=="status"&&!Object.hasOwn(WORKING_ACTIONS,action))return Promise.reject(new PilotError("WORKING_CLOSE_FIRST"));
    if(replacementPlan&&!["status","finishRecoveryReplacement","cancelRecoveryReplacement"].includes(action))return Promise.reject(new PilotError("REPLACEMENT_PENDING"));
    if(replacementResult&&!["status","copyReplacementResult","openReplacementCandidate","dismissReplacementResult"].includes(action))return Promise.reject(new PilotError("REPLACEMENT_RESULT_PENDING"));
    if(migrationPlan&&!["status","finishMigration","cancelMigration"].includes(action))return Promise.reject(new PilotError("MIGRATION_PENDING"));
    if(candidate.status().state!=="none"&&!["status","chooseCandidate","unlockCandidatePassword","unlockCandidateRecovery","recoverCandidatePassword","recoverCandidateRecovery","lockCandidate","closeCandidate","copyCandidateResult"].includes(action))return Promise.reject(new PilotError("CANDIDATE_LOCK_FIRST"));
    if(Object.hasOwn(WORKING_ACTIONS,action)){
      if(paths||vault||candidate.status().state!=="none"||migrationPlan||replacementPlan||replacementResult)return Promise.reject(new PilotError("WORKING_CLOSE_FIRST"));
      return serial(async()=>{
        migrationCheck=null;migrationSourcePath=null;migrationResult=null;
        try{return status(await working.execute(action,...args));}catch(error){throw new PilotError(error?.code||"WORKING_VERIFY");}
      });
    }
    return serial(() => handlers[action](...args));
  }
  function caseView(action, ...args) {
    return serial(async () => {
      requireUnlocked();
      validateCaseArgs(action, args);
      await readGeneratedCases(vault);
      return executeCaseAction(vault, action, ...args);
    });
  }
  function fullView(action,...args) {
    return serial(async () => {
      requireUnlocked();
      validateFullArgs(action,args);
      return executeFullAction(vault,draft,action,...args);
    });
  }
  function candidateView(action,...args){return serial(()=>candidate.view(action,...args));}
  function workingView(action,...args){return serial(()=>working.view(action,...args));}
  return Object.freeze({ execute, caseView, fullView, candidateView, workingView, waitForIdle: () => activeWork, async close() { closing = true; await activeWork; migrationPlan=null; migrationSourcePath=null; replacementPlan=null; replacementResult=null; working.close();candidate.close();lock(); } });
}
