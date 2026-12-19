import { validateLiveOrganization } from "./liveOrganization.mjs";
import { validateLiveArgs } from "./liveRecords.mjs";
import { trustedCaseSender, caseError } from "./caseViewSecurity.mjs";
import { MANAGEMENT_ACTIONS } from "./generatedWorkspace.mjs";
import { validateFullArgs } from "./fullWorkspace.mjs";
export const CANDIDATE_VIEW_PREFIX="proveit-candidate-read:";
export const FULL_PREFIX = "proveit-generated-full:";
export function installFullHandlers(ipcMain, contents, controller) {
  const actions = ["snapshot","original","record","stage","discard",...MANAGEMENT_ACTIONS];
  for (const action of actions) {
    ipcMain.handle(FULL_PREFIX+action,async (event,...args)=>{
      if (!trustedCaseSender(event,contents)) return {error:"Rejected generated workspace request.",code:"REJECTED_SENDER"};
      try { validateFullArgs(action,args); return await controller.fullView(action,...args); }
      catch (error) {
        const messages = {TEST_TITLE:"Use a disposable title beginning Generated or Test.",ATTACHMENTS_DISABLED:"Existing originals cannot be removed or replaced in this test.",TEST_FILE_ONLY:"Select only the generated sample files shown by the picker.",INVALID_ATTACHMENT:"An attachment is no longer staged. Cancel and reopen the editor.",ATTACHMENT_LIMIT:"Generated attachment limit reached. Up to eight files per record.",INVALID_LINK:"Choose valid existing generated record links."};
        return Object.hasOwn(messages,error?.code) ? {error:messages[error.code],code:error.code} : caseError(error);
      }
    });
  }
  return ()=>actions.forEach(action=>ipcMain.removeHandler(FULL_PREFIX+action));
}

// No write handlers exist in the real-data read-only session.
export function installCandidateHandlers(ipcMain,contents,controller){
  const actions=["snapshot","original"];
  for(const action of actions)ipcMain.handle(CANDIDATE_VIEW_PREFIX+action,async(event,...args)=>{
    if(!trustedCaseSender(event,contents))return {error:"Rejected candidate request.",code:"REJECTED_SENDER"};
    if(action==="snapshot"?args.length!==0:args.length!==1||typeof args[0]!=="string"||args[0].length>512)return {error:"Unsupported candidate request.",code:"INVALID_REQUEST"};
    try{return await controller.candidateView(action,...args);}
    catch{return {error:"Candidate record or original could not be read.",code:"CANDIDATE_READ_FAILED"};}
  });
  return ()=>actions.forEach(action=>ipcMain.removeHandler(CANDIDATE_VIEW_PREFIX+action));
}

// Separate allowlist and sender binding for a verified live-workspace window.
export const LIVE_PREFIX="proveit-live-workspace:";
const LIVE_MESSAGES=Object.freeze({
  LIVE_DELTA_INVALID:"Invalid or unsupported GPT update.",
  LIVE_DELTA_APPROVAL:"The review has expired. Validate the update again.",
  LIVE_DELTA_BACKUP:"Create a current verified encrypted backup from the secure dashboard before applying the update.",
  LIVE_REQUEST:"Unsupported or invalid record request.",
  LIVE_STALE:"The case has changed. Close and reopen ProveIt before saving.",
  LIVE_PIN:"Editing or exporting update context for PIN-protected cases is not enabled yet.",
  LIVE_CONTEXT_LIMIT:"Case context is too large to copy safely.",
  LIVE_ATTACHMENTS:"Existing originals cannot be removed or replaced. Select files through the native picker.",
  LIVE_LINK:"Select a valid record or party in this case.",
  LIVE_FOLDER:"Choose an existing folder or Inbox.",
  LIVE_FOLDER_NAME:"A folder with that name already exists.",
  LIVE_TRACKING:"Tracking record changes require a separate native workflow. No changes were saved.",
  LIVE_GROUP:"Sequence-group changes are not enabled in the first writable desktop release.",
  LIVE_LIMIT:"Select up to 12 new files, 25 MiB each, 64 MiB total per save.",
  LIVE_FILE:"File could not be read safely. Select a supported regular local file, up to 25 MiB.",
  LIVE_UNCERTAIN:"Save could not be confirmed. The workspace was locked. Close and reopen to check the record before retrying.",
  WORKING_LOCKED:"Workspace locked. Close this window and unlock again.",
});
export function installLiveHandlers(ipcMain,contents,controller,returnToDashboard){
  const actions=["snapshot","original","stage","record","discard","copyContext","previewDelta","applyDelta","discardDelta","organize",...(returnToDashboard?["returnToDashboard"]:[])];
  for(const action of actions)ipcMain.handle(LIVE_PREFIX+action,async(event,...args)=>{
    if(!trustedCaseSender(event,contents))return {error:"Rejected workspace request.",code:"REJECTED_SENDER"};
    try{
      if(action==="returnToDashboard"){
        if(args.length)return {code:"LIVE_REQUEST",error:LIVE_MESSAGES.LIVE_REQUEST};
        return await returnToDashboard();
      }
      if(action==="organize")validateLiveOrganization(args);
      else if(!["previewDelta","applyDelta","discardDelta"].includes(action))validateLiveArgs(action,args);
      return await controller.workingView(action,...args);
    }
    catch(error){const code=Object.hasOwn(LIVE_MESSAGES,error?.code)?error.code:"LIVE_FAILED";
      return {code,error:code==="LIVE_DELTA_INVALID"&&typeof error.publicMessage==="string"?error.publicMessage.slice(0,2000):LIVE_MESSAGES[code]||"Request could not be completed. Reopen the workspace if necessary."};}
  });
  return ()=>actions.forEach(action=>ipcMain.removeHandler(LIVE_PREFIX+action));
}
