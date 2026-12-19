import { liveRecordInput } from "../../../../src/platform/liveRecordFields.js";
import { invoke } from "./bridge.js";
import { cloneSnapshot, prepareCandidateView } from "./candidateViewData.js";
export const desktopPilot = true;
export const desktopLive = globalThis.proveitFullApp?.liveWorkspace===true;
const candidatePreload = () => globalThis.proveitFullApp?.readOnly === true;
export let desktopReadOnly = candidatePreload();
let candidateSnapshot;
export function setDesktopReadOnly(value){desktopReadOnly=value===true || candidatePreload();candidateSnapshot=undefined;}
export function initializeDesktopSnapshot(snapshot) {
  setDesktopReadOnly(snapshot.readOnly===true);
  if(desktopLive && (snapshot.syntheticOnly!==false || snapshot.readOnly!==false || snapshot.liveWorkspace!==true))throw new Error("Live workspace snapshot unavailable.");
  if (desktopReadOnly) candidateSnapshot=prepareCandidateView(snapshot);
  seedWorkspace((candidateSnapshot || snapshot).workspace);
}
// No Web Storage. Workspace metadata and active navigation are saved via
// named native actions; other appearance preferences remain session-only.
function memoryPort() {
  const values = new Map();
  return Object.freeze({
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
  });
}
export const localStorage = memoryPort();
export const sessionStorage = memoryPort();
export function seedWorkspace(state) {
  for (const [field,key] of [["folders","folders"],["quickCaptures","captures"],["sequenceGroupMeta","sequenceGroupMeta"],["selectedCaseId","selectedCase"],["activeTab","activeTab"]]) {
    if (state[field] != null) localStorage.setItem("toolstack.proveit.v1." + key, field === "activeTab" ? state[field] : JSON.stringify(state[field]));
  }
}
export async function readPilotWorkspace() {
  if (candidatePreload()) desktopReadOnly = true;
  const snapshot = desktopReadOnly && candidateSnapshot ? candidateSnapshot : await invoke("snapshot");
  if (!snapshot || (desktopReadOnly ? snapshot.syntheticOnly!==false || snapshot.readOnly!==true : desktopLive ? snapshot.syntheticOnly!==false || snapshot.readOnly!==false || snapshot.liveWorkspace!==true : snapshot.syntheticOnly!==true) || !Array.isArray(snapshot.cases) || !Array.isArray(snapshot.workspace?.folders)) throw new Error("Encrypted workspace snapshot unavailable.");
  if (desktopReadOnly && !candidateSnapshot) {
    // A read-only native connection can supply its verified snapshot even if
    // this consumer was not the entry point's first runtime instance.
    candidateSnapshot=prepareCandidateView(snapshot);
    seedWorkspace(candidateSnapshot.workspace);
  }
  return cloneSnapshot(desktopReadOnly ? candidateSnapshot : snapshot);
}
export async function readDiagnosticImages() {
  if (desktopReadOnly || candidatePreload()) {
    if (!candidateSnapshot) await readPilotWorkspace();
    return cloneSnapshot(candidateSnapshot.images);
  }
  return (await invoke("snapshot")).images;
}
export async function stagePilotAttachments(context) { if(desktopReadOnly)throw new Error("Read-only workspace. No changes were saved."); return (await invoke("stage",context)).attachments; }
export async function discardPilotAttachments() { if(!desktopReadOnly)await invoke("discard"); }
export async function savePilotManagement(action,payload) {
  if(desktopReadOnly){if(action==="navigation")return {};throw new Error("Read-only workspace. No changes were saved.");}
  if(!desktopLive)return invoke(action,payload);
  if(action==="navigation")return {};
  if(!["case","folder","assignFolder"].includes(action))throw new Error("This operation is not enabled. No changes were saved.");
  return invoke("organize",action,payload);
}

export async function savePilotRecord(request) { if(desktopReadOnly)throw new Error("Read-only workspace. No changes were saved.");return (await invoke("record", desktopLive?{...request,input:liveRecordInput(request.recordType,request.input)}:request)).case; }

export async function readBrowserDatabaseDiagnostics() { throw new Error("Browser diagnostics are unavailable in the encrypted desktop."); }

export async function copyDesktopCaseContext(caseItem) {
  if(!desktopLive||desktopReadOnly)throw new Error("Case context is not available in this desktop mode.");
  return invoke("copyContext",{caseId:caseItem.id,baseRevision:caseItem.revision});
}
export async function returnToSecureDashboard() {
  if(!desktopLive||desktopReadOnly)throw new Error("Close this window to return to the secure dashboard.");
  return invoke("returnToDashboard");
}

export async function previewDesktopDelta(caseItem,text){
  if(!desktopLive||desktopReadOnly)throw new Error("GPT updates are not available in this mode.");
  return invoke("previewDelta",{caseId:caseItem.id,baseRevision:caseItem.revision,text});
}
export async function applyDesktopDelta(token){
  if(!desktopLive||desktopReadOnly)throw new Error("GPT updates are not available in this mode.");
  return invoke("applyDelta",token);
}
export async function discardDesktopDelta(){
  if(desktopLive&&!desktopReadOnly)await invoke("discardDelta");
}
