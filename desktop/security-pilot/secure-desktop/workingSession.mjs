// Fixed 10A dashboard operations for a real working copy. A later renderer
// can use different narrowly validated record commands; no generic save IPC.
import { createWorkingCopy,workingPaths,openWorkingCopy,closeWorkingCopy,saveWorkingValidation,checkpointWorkingCopy,workingSummary,workingReadView,workingErrors } from "./workingWorkspace.mjs";
const fail=code=>{throw Object.assign(new Error(code),{code});};
export const WORKING_ACTIONS=Object.freeze({
  chooseWorking:0,createWorkingPassword:1,createWorkingRecovery:1,recoverWorkingPassword:1,recoverWorkingRecovery:1,
  unlockWorkingPassword:1,unlockWorkingRecovery:1,lockWorking:0,closeWorking:0,saveWorkingValidation:0,editWorkingValidation:0,
  checkpointWorkingPassword:1,checkpointWorkingRecovery:1,copyWorkingResult:0,
});
export const isWorkingRecovery=action=>["createWorkingRecovery","recoverWorkingRecovery","unlockWorkingRecovery","checkpointWorkingRecovery"].includes(action);
export function createWorkingSession({chooseWorking=async()=>null,chooseCandidateBackup=async()=>null,chooseWorkingBackup=async()=>null,chooseDestination=async()=>null,copyToClipboard=()=>{}}={}){
  let paths,session,placement,backup,failed=0,blockedUntil=0;
  const requireState=(condition,code)=>{if(!condition)fail(code);};
  function status(){
    if(!paths)return {state:"none"};
    const base={state:session?"unlocked":"locked",workspacePath:paths.root};
    if(!session)return base;
    return {...base,summary:workingSummary(session,placement,backup),backupPath:backup?.path||null};
  }
  function lock(){if(session){closeWorkingCopy(session);session=undefined;}}
  async function create(credentials,kind){
    requireState(!paths&&!session,"WORKING_CLOSE_FIRST");
    requireState(Date.now()>=blockedUntil,"TRY_LATER");
    const selected=await (kind==="migration"?chooseCandidateBackup():chooseWorkingBackup());
    if(!selected)return "No backup selected.";
    const destination=await chooseDestination(kind==="migration"?"working-workspace":"working-recovery");
    if(!destination)return "No destination selected.";
    try{
      const copied=await createWorkingCopy({selected,destination,credentials,kind});
      paths=copied.paths;placement=copied.placement;backup=undefined;failed=0;blockedUntil=0;
      return "New encrypted working copy verified. Unlock it to begin validation.";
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
    try{await saveWorkingValidation(session,edit);return edit?"Generated validation incident edited and verified.":"Generated validation case and original committed and verified.";}
    catch{lock();fail("WORKING_VALIDATION");}
  }
  async function checkpoint(credentials){
    requireState(session,"WORKING_LOCKED");
    requireState(Date.now()>=blockedUntil,"TRY_LATER");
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
  },view:(...args)=>{requireState(session,"WORKING_LOCKED");return workingReadView(session,...args);},close(){lock();paths=undefined;placement=undefined;backup=undefined;}});
}
