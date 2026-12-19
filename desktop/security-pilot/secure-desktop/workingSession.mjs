// Fixed 10A dashboard operations for a real working copy. A later renderer
// can use different narrowly validated record commands; no generic save IPC.
import { createWorkingCopy,workingPaths,openWorkingCopy,closeWorkingCopy,saveWorkingValidation,checkpointWorkingCopy,workingSummary,workingReadView,workingErrors,isLiveWorking,verifyWorkingBackup } from "./workingWorkspace.mjs";
import { executeLiveOrganization } from "./liveOrganization.mjs";
import { createLiveDraft } from "./liveAttachments.mjs";
import { executeLiveRecord,validateLiveArgs } from "./liveRecords.mjs";
import { prepareLiveDelta,commitLiveDelta,validateLiveDeltaArgs,DELTA_FIELDS } from "./liveDelta.mjs";
import { logicalDigest } from "./migrationCandidate.mjs";
import { buildCaseUpdateContext } from "../../../src/export/caseUpdateContext.js";
const fail=code=>{throw Object.assign(new Error(code),{code});};
export const WORKING_ACTIONS=Object.freeze({
  chooseWorking:0,createWorkingPassword:1,createWorkingRecovery:1,createLiveWorkingPassword:1,createLiveWorkingRecovery:1,recoverWorkingPassword:1,recoverWorkingRecovery:1,
  unlockWorkingPassword:1,unlockWorkingRecovery:1,lockWorking:0,closeWorking:0,saveWorkingValidation:0,editWorkingValidation:0,
  checkpointWorkingPassword:1,checkpointWorkingRecovery:1,copyWorkingResult:0,
});
export const isWorkingRecovery=action=>["createWorkingRecovery","createLiveWorkingRecovery","recoverWorkingRecovery","unlockWorkingRecovery","checkpointWorkingRecovery"].includes(action);
export function createWorkingSession({chooseWorking=async()=>null,chooseCandidateBackup=async()=>null,chooseWorkingBackup=async()=>null,chooseDestination=async()=>null,copyToClipboard=()=>{},chooseLiveFiles=async()=>[]}={}){
  let paths,session,placement,backup,approval,failed=0,blockedUntil=0;
  const draft=createLiveDraft(chooseLiveFiles);
  const requireState=(condition,code)=>{if(!condition)fail(code);};
  function status(){
    if(!paths)return {state:"none"};
    const base={state:session?"unlocked":"locked",workspacePath:paths.root,liveWorkspace:isLiveWorking(paths)};
    if(!session)return base;
    return {...base,summary:workingSummary(session,placement,backup),backupPath:backup?.path||null};
  }
  function lock(){approval=undefined;draft.clear();if(session){closeWorkingCopy(session);session=undefined;}}
  async function create(credentials,kind,purpose="validation"){
    requireState(!paths&&!session,"WORKING_CLOSE_FIRST");
    requireState(Date.now()>=blockedUntil,"TRY_LATER");
    const selected=await (kind==="migration"?chooseCandidateBackup():chooseWorkingBackup());
    if(!selected)return "No backup selected.";
    const destination=await chooseDestination(kind==="migration"?"working-workspace":"working-recovery");
    if(!destination)return "No destination selected.";
    try{
      const copied=await createWorkingCopy({selected,destination,credentials,kind,purpose});
      paths=copied.paths;placement=copied.placement;backup=undefined;failed=0;blockedUntil=0;
      return isLiveWorking(paths)?"New encrypted case workspace verified. Unlock it to work on your cases.":"New encrypted validation copy verified. Unlock it to continue.";
    }catch(error){throttle(error);throw error;}
  }
  function throttle(error){
    if(error?.code==="WORKING_CREDENTIAL"){failed++;if(failed>=3){blockedUntil=Date.now()+15000;failed=0;}}
  }
  async function unlock(credentials){
    requireState(paths&&!session,"WORKING_CLOSE_FIRST");
    requireState(Date.now()>=blockedUntil,"TRY_LATER");
    try{session=await openWorkingCopy(paths.root,credentials);paths=session.paths;failed=0;blockedUntil=0;return "Encrypted working copy verified. Exclusive writer lock acquired.";}
    catch(error){throttle(error);throw error;}
  }
  async function validate(edit){
    requireState(session,"WORKING_LOCKED");
    requireState(!isLiveWorking(paths),"WORKING_LIVE_ONLY");
    try{await saveWorkingValidation(session,edit);return edit?"Generated validation incident edited and verified.":"Generated validation case and original committed and verified.";}
    catch{lock();fail("WORKING_VALIDATION");}
  }
  async function checkpoint(credentials){
    requireState(session,"WORKING_LOCKED");
    requireState(Date.now()>=blockedUntil,"TRY_LATER");
    approval=undefined;
    const parent=await chooseDestination("working-backup");
    if(!parent)return "No backup folder selected.";
    try{backup=await checkpointWorkingCopy(session,parent,credentials);failed=0;blockedUntil=0;return "Separate encrypted working-copy backup created and independently verified.";}
    catch(error){throttle(error);throw error;}
  }
  const handlers={
    async chooseWorking(){
      requireState(!paths&&!session,"WORKING_CLOSE_FIRST");
      const selected=await chooseWorking();if(!selected)return "No working copy selected.";
      try{paths=workingPaths(selected);}catch{fail("WORKING_FOLDER");}
      placement=undefined;backup=undefined;
      return "Working copy selected. Unlock it locally.";
    },
    createWorkingPassword:password=>create({password},"migration"),
    createWorkingRecovery:recoveryIdentity=>create({recoveryIdentity},"migration"),
    createLiveWorkingPassword:password=>create({password},"migration","live"),
    createLiveWorkingRecovery:recoveryIdentity=>create({recoveryIdentity},"migration","live"),
    recoverWorkingPassword:password=>create({password},"working"),
    recoverWorkingRecovery:recoveryIdentity=>create({recoveryIdentity},"working"),
    unlockWorkingPassword:password=>unlock({password}),
    unlockWorkingRecovery:recoveryIdentity=>unlock({recoveryIdentity}),
    lockWorking(){requireState(session,"WORKING_LOCKED");lock();return "Working copy closed and writer lock released.";},
    closeWorking(){lock();paths=undefined;placement=undefined;backup=undefined;return "Working copy closed.";},
    saveWorkingValidation:()=>validate(false),editWorkingValidation:()=>validate(true),
    checkpointWorkingPassword:password=>checkpoint({password}),checkpointWorkingRecovery:recoveryIdentity=>checkpoint({recoveryIdentity}),
    copyWorkingResult(){requireState(session,"WORKING_LOCKED");copyToClipboard(JSON.stringify(workingSummary(session,placement,backup),null,2));return "Working verification summary copied. No case contents, credentials or paths included.";},
  };
  return Object.freeze({status,async execute(action,...args){if(!Object.hasOwn(WORKING_ACTIONS,action)||args.length!==WORKING_ACTIONS[action])fail("INVALID_REQUEST");
    try{return await handlers[action](...args);}catch(error){fail(Object.hasOwn(workingErrors,error?.code)||error?.code==="TRY_LATER"?error.code:"WORKING_VERIFY");}
  },view:async(action,...args)=>{
    requireState(session,"WORKING_LOCKED");
    if(["snapshot","original"].includes(action))return workingReadView(session,action,...args);
    requireState(isLiveWorking(paths),"INVALID_REQUEST");
    if(action==="copyContext"){
      validateLiveArgs(action,args);
      const {caseId,baseRevision}=args[0],raw=session.snapshot.cases.find(x=>x.id===caseId);
      requireState(raw&&raw.revision===baseRevision,"LIVE_STALE");
      requireState(!raw.privacyLock?.pin,"LIVE_PIN");
      // Build the identity index from the committed, unmodified native record.
      // No renderer-supplied content, attachment bytes or other cases are copied.
      const context=buildCaseUpdateContext(raw);
      const payload=JSON.stringify({...context,usage:context.usage+" Desktop supports gpt-delta-2.0 incident/evidence create and patch only. Exact dates on creates; no group changes, originals or deletes. Current independently verified encrypted backup required before Apply. Supported fields: "+JSON.stringify(DELTA_FIELDS)});
      requireState(Buffer.byteLength(payload,"utf8")<=2*1024*1024,"LIVE_CONTEXT_LIMIT");
      await copyToClipboard(payload);
      return {baseRevision:context.baseRevision};
    }
    try{
      if(["previewDelta","applyDelta","discardDelta"].includes(action)){
        // A failed preview, cancel, or apply consumes any earlier approval.
        const previous=approval;approval=undefined;
        validateLiveDeltaArgs(action,args);
        if(action==="discardDelta")return {discarded:true};
        const currentBackup=!!(backup?.verified&&backup.independentUnlock&&backup.logicalSha256===logicalDigest(session.snapshot));
        if(action==="previewDelta"){
          approval=prepareLiveDelta(session,args[0]);
          return {token:approval.token,preview:approval.preview,backupCurrent:currentBackup};
        }
        requireState(previous?.token===args[0],"LIVE_DELTA_APPROVAL");
        requireState(currentBackup,"LIVE_DELTA_BACKUP");
        try{
          const checked=await verifyWorkingBackup(backup.path);
          requireState(checked.manifest.logicalSha256===previous.baseDigest&&checked.manifest.sourceWorkspaceId===paths.marker.workspaceId,"LIVE_DELTA_BACKUP");
        }catch{fail("LIVE_DELTA_BACKUP");}
        return await commitLiveDelta(session,previous);
      }
      approval=undefined;
      if(action==="organize"){
        const result=await executeLiveOrganization(session,...args);
        draft.clear();
        return result;
      }
      return await executeLiveRecord(session,draft,action,...args);
    }
    catch(error){if(error.code==="LIVE_UNCERTAIN")lock();throw error;}
  },close(){lock();paths=undefined;placement=undefined;backup=undefined;}});
}
