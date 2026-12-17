import { trustedCaseSender, caseError } from "./caseViewSecurity.mjs";
import { validateFullArgs } from "./fullWorkspace.mjs";
export const FULL_PREFIX = "proveit-generated-full:";
export function installFullHandlers(ipcMain, contents, controller) {
  const actions = ["snapshot","original","record"];
  for (const action of actions) {
    ipcMain.handle(FULL_PREFIX+action,async (event,...args)=>{
      if (!trustedCaseSender(event,contents)) return {error:"Rejected generated workspace request.",code:"REJECTED_SENDER"};
      try { validateFullArgs(action,args); return await controller.fullView(action,...args); }
      catch (error) {
        const messages = {TEST_TITLE:"Use a disposable title beginning Generated or Test.",ATTACHMENTS_DISABLED:"Adding, removing or replacing originals is disabled in this test.",INVALID_LINK:"Choose valid existing generated record links."};
        return Object.hasOwn(messages,error?.code) ? {error:messages[error.code],code:error.code} : caseError(error);
      }
    });
  }
  return ()=>actions.forEach(action=>ipcMain.removeHandler(FULL_PREFIX+action));
}
