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
