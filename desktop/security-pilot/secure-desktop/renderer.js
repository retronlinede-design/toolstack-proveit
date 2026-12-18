/* global proveitSecurePilot */
// All received content rendered as text, never HTML. No local or session storage.
const $ = id => document.getElementById(id);
const sections = ["welcome", "recovery", "locked", "unlocked"];
let model = { state: "welcome" }, busy = false;
const stateLabels = { welcome: "No workspace", recovery: "Setup in progress", locked: "Locked", unlocked: "Unlocked" };
function message(text, error = false) {
  $("message").textContent = text;
  document.querySelector(".result").dataset.error = String(error);
  document.querySelector(".result").dataset.busy = String(busy);
}
function clearCredentials() {
  for (const id of ["createPassword", "confirmPassword", "unlockCredential", "restoreCredential", "portableCredential", "migrationPassword", "migrationConfirm", "candidateUnlockCredential", "candidateRecoverCredential", "replacementPassword", "replacementConfirmKey", "workingCreateCredential", "workingRecoverCredential", "workingUnlockCredential", "workingCheckpointCredential"]) $(id).value = "";
}
function syncControls() {
  document.querySelectorAll("button,input,select").forEach(el => { el.disabled = busy; });
  document.querySelector('[data-action="copyMigrationCheck"]').disabled = busy || !model.migrationCheck;
  if(model.replacementPrepared){
    document.querySelectorAll("button,input,select").forEach(el=>{el.disabled=true;});
    $("replacementKeySaved").disabled=busy||!$("replacementKey").value;
    $("replacementConfirmKey").disabled=busy;
    $("replacementConfirmForm").querySelector("button").disabled=busy;
    document.querySelector('[data-action="cancelRecoveryReplacement"]').disabled=busy;
    return;
  }
  if(model.migrationPrepared){
    document.querySelectorAll("button,input,select").forEach(el=>{el.disabled=true;});
    $("migrationKeySaved").disabled=busy;
    document.querySelector('[data-action="cancelMigration"]').disabled=busy;
    document.querySelector('[data-action="finishMigration"]').disabled=busy||!$("migrationKeySaved").checked||!$("migrationKey").value;
    return;
  }
  document.querySelector('[data-action="saveWorkingValidation"]').disabled=busy||!!model.working?.summary?.validation;
  document.querySelector('[data-action="editWorkingValidation"]').disabled=busy||!model.working?.summary?.validation||!!model.working?.summary?.validation?.reviewed;
  $("acknowledge").disabled = busy || !$("recoverySaved").checked || !$("recoveryKey").value;
  document.querySelector('[data-action="saveSample"]').disabled = busy || !model.canSave;
  for(const action of ["checkpoint","makeDurable","externalBackup"]) document.querySelector('[data-action="'+action+'"]').disabled = busy || !model.caseCount || model.missingReferences !== 0;
  document.querySelector('[data-action="makeDurable"]').disabled ||= model.placement==="durable";
  document.querySelector('[data-action="verifyBackup"]').disabled = busy || !model.backup;
  for (const el of $("restoreForm").querySelectorAll("button,input,select")) el.disabled = busy || !model.backup;
}
function render(result) {
  // Never retain the one-time recovery key in model; only the visible readonly field.
  const { recoveryKey, migrationRecoveryKey, replacementRecoveryKey, ...safeModel } = result;
  model = safeModel;
  const candidate=model.candidate||{state:"none"};
  const working=model.working||{state:"none"};
  const workingActive=working.state!=="none";
  const replacing=!!model.replacementPrepared||!!model.replacementResult;
  $("workingPanel").hidden=candidate.state!=="none"||replacing||!!model.migrationPrepared;
  $("workingChoose").hidden=workingActive;
  $("workingLocked").hidden=working.state!=="locked";
  $("workingUnlocked").hidden=working.state!=="unlocked";
  $("workingLockedPath").textContent=working.state==="locked"?working.workspacePath:"";
  $("workingOpenPath").textContent=working.state==="unlocked"?working.workspacePath:"";
  const work=working.summary;
  $("legacyTools").hidden=workingActive;
  if(candidate.state!=="none"||replacing||model.migrationPrepared||model.migrationCheck||model.migrationResult)$("legacyTools").open=true;
  $("validationTools").hidden=working.liveWorkspace===true;
  document.querySelector('[data-action="openWorkingApp"]').textContent=working.liveWorkspace===true?"Open ProveIt":"Open validation copy read-only";
  $("workingModeNote").textContent=working.liveWorkspace===true?"Closing ProveIt locks the workspace. Incident and evidence editing is enabled.":"Validation copy only. Do not use for real case work.";

  $("workingCounts").textContent=work?work.caseCount+" cases · "+work.originalCount+" verified originals · "+work.missingReferences+" known missing reference(s) · workspace revision "+work.workspaceRevision:"";
  $("workingValidation").textContent=work?.validation?"Validation case revision "+work.validation.revision+" · "+(work.validation.reviewed?"Edit verified":"Initial save verified"):"";
  $("workingBackupState").textContent=work?.backup?.verified?(work.backup.current?"Verified backup matches current workspace.":"Earlier backup verified; current workspace has newer changes."):"No working checkpoint verified in this session.";
  $("workingBackupPath").textContent=working.backupPath||"";
  $("candidatePanel").hidden=!!model.migrationPrepared||workingActive;
  $("otherWorkspaceOptions").hidden=candidate.state!=="none"||replacing||workingActive;
  $("candidateChoose").hidden=candidate.state!=="none"||replacing;
  $("candidateLocked").hidden=candidate.state!=="locked";
  $("candidateUnlocked").hidden=candidate.state!=="unlocked";
  $("candidateRestore").hidden=candidate.state!=="none"||replacing;
  $("replacementPanel").hidden=candidate.state!=="none";
  $("replacementForm").hidden=replacing;
  $("replacementKeyPanel").hidden=!model.replacementPrepared;
  $("replacementPlannedWorkspace").textContent=model.replacementTargets?.workspacePath||"";
  $("replacementPlannedBackup").textContent=model.replacementTargets?.backupPath||"";
  if(replacementRecoveryKey)$("replacementKey").value=replacementRecoveryKey;
  if(!model.replacementPrepared){$("replacementKey").value="";$("replacementConfirmKey").value="";}
  $("replacementKeyDisplay").hidden=!model.replacementPrepared||!$("replacementKey").value;
  $("replacementConfirmForm").hidden=!model.replacementPrepared||!!$("replacementKey").value;
  $("replacementComplete").hidden=!model.replacementResult;
  $("replacementWorkspacePath").textContent=model.replacementResult?.workspacePath||"";
  $("replacementBackupPath").textContent=model.replacementResult?.backupPath||"";
  const replacement=model.replacementResult?.result;
  $("replacementSummary").textContent=replacement?replacement.caseCount+" cases · "+replacement.originalCount+" verified originals · "+replacement.missingReferences+" known missing reference(s). Both credentials independently verified.":"";
  $("readerWorkspacePath").textContent=candidate.state==="locked"?candidate.workspacePath:"";
  $("readerOpenPath").textContent=candidate.state==="unlocked"?candidate.workspacePath:"";
  const summary=candidate.summary;
  $("readerSummary").textContent=summary?summary.caseCount+" cases · "+summary.folderCount+" folders · "+summary.originalCount+" verified originals · "+summary.missingReferences+" missing reference(s). "+(summary.recovered?.verified?"Recovered copy verified.":"Migration digest matches."):"";
  const state = model.state;
  const check = state === "welcome" ? model.migrationCheck : null;
  $("migrationStatus").textContent = model.migrationResult ? "New encrypted candidate and separate backup verified." : !check ? "" : check.outcome === "checks-passed" ? "Read-only checks passed. You may prepare a new encrypted candidate." :
    check.outcome === "review-required" ? "Backup verified; review and approve the existing missing references before migration." : "Check blocked. No data was imported.";
  $("migrationResult").hidden = !check;
  $("migrationResult").textContent = model.migrationResult ? JSON.stringify(model.migrationResult.result,null,2) : check ? JSON.stringify(check,null,2) : "";
  $("migrationForm").hidden = !check || check.outcome === "blocked" || check.unversionedCases>0 || !!model.migrationPrepared || !!model.migrationResult;
  $("migrationKeyPanel").hidden=!model.migrationPrepared;
  if(migrationRecoveryKey){$("migrationKey").value=migrationRecoveryKey;$("migrationKeySaved").checked=false;}
  if(!model.migrationPrepared){$("migrationKey").value="";$("migrationKeySaved").checked=false;}
  $("migrationComplete").hidden=!model.migrationResult;
  $("candidatePath").textContent=model.migrationResult?.workspacePath||"";
  $("candidateBackupPath").textContent=model.migrationResult?.backupPath||"";
  for (const section of sections) $(section).hidden = section !== state;
  $("state").textContent = workingActive?(working.state==="locked"?"Working copy locked":"Working copy unlocked"):candidate.state!=="none"?(candidate.state==="locked"?"Encrypted workspace locked":"Read-only workspace unlocked"):stateLabels[state];
  $("state").dataset.state = workingActive?working.state:candidate.state!=="none"?candidate.state:state;
  if (state !== "recovery") {
    $("recoveryKey").value = "";
    $("recoverySaved").checked = false;
  } else if (recoveryKey) {
    $("recoveryKey").value = recoveryKey;
    $("recoverySaved").checked = false;
  }
  if (state === "locked") $("lockedName").textContent = model.workspacePath || model.workspace || "";
  else $("lockedName").textContent = "";
  if (state === "unlocked") {
    $("workspaceName").textContent = model.workspacePath || model.workspace;
    $("workspacePlacement").textContent = model.placement==="durable"?"Permanent generated workspace":"Temporary generated workspace";
    $("backupPath").textContent = model.backupPath || "";
    for (const name of ["caseCount", "incidentCount", "originalCount", "revision"]) $(name).textContent = String(model[name]);
    $("verified").textContent = model.encrypted && model.verified ? "Encrypted database verified" : "Verification unavailable";
    $("missing").textContent = model.missingReferences === 0 ? "No missing originals" : model.missingReferences + " missing originals";
    $("savedCases").replaceChildren(...(model.savedCases || []).map(item => {
      const row = document.createElement("li");
      row.textContent = item.name + " · " + item.folderName + " · revision " + item.revision;
      return row;
    }));
    const b = model.backup;
    $("backupState").textContent = !b ? "No checkpoint created yet." : !b.verified ? "Existing generation found. Verify before relying on it." :
      "Verified · " + (b.revision == null ? "" : "case revision " + b.revision + " · ") + Math.round(b.bytes / 1024) + " KiB";
    $("restoreState").textContent = model.restored?.verified ? "Passed using " + model.restored.method + " · restored case revision " + model.restored.revision + " · active revision " + model.revision : "";
  } else {
    $("workspaceName").textContent = "";
    $("workspacePlacement").textContent = "";
    $("backupPath").textContent = "";
    $("savedCases").replaceChildren();
    for (const name of ["caseCount", "incidentCount", "originalCount", "revision"]) $(name).textContent = "—";
    for (const name of ["verified", "missing", "backupState", "restoreState"]) $(name).textContent = "";
  }
  message(model.message || (state === "welcome" ? "Choose an option to begin." : ""));
  syncControls();
}
function unavailable() {
  for (const section of sections) $(section).hidden = true;
  $("savedCases").replaceChildren();
  $("migrationStatus").textContent = "";
  $("migrationResult").textContent = "";
  $("migrationResult").hidden = true;
  $("migrationKey").value="";$("migrationKeySaved").checked=false;
  $("candidatePath").textContent="";$("candidateBackupPath").textContent="";
  $("readerWorkspacePath").textContent="";$("readerOpenPath").textContent="";$("readerSummary").textContent="";
  $("replacementPlannedWorkspace").textContent="";$("replacementPlannedBackup").textContent="";
  for(const id of ["workingLockedPath","workingOpenPath","workingCounts","workingValidation","workingBackupState","workingBackupPath"])$(id).textContent="";
  $("replacementKey").value="";$("replacementWorkspacePath").textContent="";$("replacementBackupPath").textContent="";$("replacementSummary").textContent="";
  $("recoveryKey").value = "";
  $("recoverySaved").checked = false;
  for (const name of ["workspaceName","workspacePlacement","backupPath","lockedName","caseCount","incidentCount","originalCount","revision","verified","missing","backupState","restoreState"]) $(name).textContent = "";
  clearCredentials();
  model = { state: "locked" };
  $("state").textContent = "Unavailable";
}
async function run(action, credential) {
  if (busy) return;
  busy = true;
  syncControls();
  message("Working…");
  try {
    const result = await (credential === undefined ? proveitSecurePilot[action]() : proveitSecurePilot[action](credential));
    if (result?.error) {
      // Refresh status after any failed operation; never leave stale unlocked UI.
      const current = await proveitSecurePilot.status();
      if (current?.state) render(current);
      else { unavailable(); }
      message(result.error, true);
    } else {
      render(result);
      if(action==="openReplacementCandidate"){
        $("candidateUnlockMethod").value="recovery";$("candidateUnlockLabel").textContent="Recovery key";
        $("candidateUnlockCredential").value="";
        window.scrollTo(0,0);
      }else if(action==="prepareRecoveryReplacement"&&result.replacementPrepared){
        $("replacementKeyPanel").scrollIntoView({block:"start"});
      }else if(action==="finishRecoveryReplacement"&&result.replacementResult){
        $("replacementComplete").scrollIntoView({block:"start"});
      }
      if (result.state === "locked") clearCredentials();
    }
  } catch {
    // Fail closed on IPC failure; no stale data is left on the page.
    unavailable();
    message("Desktop session unavailable. Close and reopen the pilot.", true);
  } finally { busy = false; credential = undefined; syncControls(); document.querySelector(".result").dataset.busy = "false"; }
}
for(const [prefix,passwordAction,recoveryAction] of [["candidateUnlock","unlockCandidatePassword","unlockCandidateRecovery"],["candidateRecover","recoverCandidatePassword","recoverCandidateRecovery"],
  ["workingCreate","createLiveWorkingPassword","createLiveWorkingRecovery"],["workingRecover","recoverWorkingPassword","recoverWorkingRecovery"],["workingUnlock","unlockWorkingPassword","unlockWorkingRecovery"],["workingCheckpoint","checkpointWorkingPassword","checkpointWorkingRecovery"]]){
  $(prefix+"Form").addEventListener("submit",event=>{
    event.preventDefault();
    const credential=$(prefix+"Credential").value;
    $(prefix+"Credential").value="";
    run($(prefix+"Method").value==="recovery"?recoveryAction:passwordAction,credential);
  });
  $(prefix+"Method").addEventListener("change",()=>{
    $(prefix+"Credential").value="";
    $(prefix+"Label").textContent=$(prefix+"Method").value==="recovery"?"Recovery key":"Workspace passphrase";
  });
}
$("replacementForm").addEventListener("submit",event=>{
  event.preventDefault();
  const pass=$("replacementPassword").value;
  clearCredentials();run("prepareRecoveryReplacement",pass);
});
$("replacementKeySaved").addEventListener("click",()=>{
  if(busy||!model.replacementPrepared||!$("replacementKey").value)return;
  $("replacementKey").value="";
  $("replacementKeyDisplay").hidden=true;
  $("replacementConfirmForm").hidden=false;
  $("replacementConfirmKey").focus();
  syncControls();
});
$("replacementConfirmForm").addEventListener("submit",event=>{
  event.preventDefault();
  const identity=$("replacementConfirmKey").value;
  $("replacementConfirmKey").value="";
  run("finishRecoveryReplacement",identity);
});
$("migrationForm").addEventListener("submit",event=>{
  event.preventDefault();
  const pass=$("migrationPassword").value;
  if(pass!== $("migrationConfirm").value){message("Passphrases do not match.",true);return;}
  clearCredentials();run("prepareMigration",pass);
});
$("migrationKeySaved").addEventListener("change",syncControls);
$("createForm").addEventListener("submit", event => {
  event.preventDefault();
  const password = $("createPassword").value;
  if (password !== $("confirmPassword").value) { message("Test passphrases do not match.", true); return; }
  clearCredentials();
  run("create", password);
});
$("unlockForm").addEventListener("submit", event => {
  event.preventDefault();
  const value = $("unlockCredential").value;
  $("unlockCredential").value = "";
  run($("unlockMethod").value === "recovery" ? "unlockRecovery" : "unlockPassword", value);
});
$("restoreForm").addEventListener("submit", event => {
  event.preventDefault();
  const value = $("restoreCredential").value;
  $("restoreCredential").value = "";
  run($("restoreMethod").value === "recovery" ? "restoreRecovery" : "restorePassword", value);
});
$("portableForm").addEventListener("submit", event => {
  event.preventDefault();
  const value=$("portableCredential").value;
  $("portableCredential").value="";
  run($("portableMethod").value==="recovery"?"recoverPortableRecovery":"recoverPortablePassword",value);
});
for (const prefix of ["unlock", "restore", "portable"]) $(prefix + "Method").addEventListener("change", () => {
  $(prefix + "Credential").value = "";
  $(prefix + "Label").textContent = $(prefix + "Method").value === "recovery" ? "Test recovery key" : "Test passphrase";
});
$("showCreate").addEventListener("click", () => {
  if (busy) return;
  $("locked").hidden = true;
  $("welcome").hidden = false;
  clearCredentials();
  $("state").textContent = "Locked · New workspace";
  message("Create a separate test vault or choose an existing workspace.");
});
$("recoverySaved").addEventListener("change", syncControls);
for (const button of document.querySelectorAll("[data-action]")) button.addEventListener("click", () => {
  if(button.dataset.action==="finishMigration")$("migrationKey").value="";
  if(button.dataset.action==="cancelRecoveryReplacement"){$("replacementKey").value="";$("replacementConfirmKey").value="";}
  if (button.dataset.action === "acknowledge") $("recoveryKey").value = "";
  run(button.dataset.action);
});
run("status");
