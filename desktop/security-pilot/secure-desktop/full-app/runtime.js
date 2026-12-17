import { invoke } from "./bridge.js";
import { cloneSnapshot, prepareCandidateView } from "./candidateViewData.js";
export const desktopPilot = true;
export let desktopReadOnly = false;
let candidateSnapshot;
export function setDesktopReadOnly(value){desktopReadOnly=value===true;candidateSnapshot=undefined;}
export function initializeDesktopSnapshot(snapshot) {
  setDesktopReadOnly(snapshot.readOnly===true);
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
  const snapshot = desktopReadOnly ? candidateSnapshot : await invoke("snapshot");
  if (!snapshot || (desktopReadOnly ? snapshot.syntheticOnly!==false || snapshot.readOnly!==true : snapshot.syntheticOnly!==true) || !Array.isArray(snapshot.cases) || !Array.isArray(snapshot.workspace?.folders)) throw new Error("Encrypted workspace snapshot unavailable.");
  return cloneSnapshot(snapshot);
}
export async function readDiagnosticImages() { return desktopReadOnly ? cloneSnapshot(candidateSnapshot.images) : (await invoke("snapshot")).images; }
export async function stagePilotAttachments(context) { if(desktopReadOnly)throw new Error("Read-only workspace. No changes were saved."); return (await invoke("stage",context)).attachments; }
export async function discardPilotAttachments() { if(!desktopReadOnly)await invoke("discard"); }
export async function savePilotManagement(action,payload) { if(desktopReadOnly){if(action==="navigation")return {};throw new Error("Read-only workspace. No changes were saved.");}return invoke(action,payload); }
export async function savePilotRecord(request) { if(desktopReadOnly)throw new Error("Read-only workspace. No changes were saved.");return (await invoke("record", request)).case; }

export async function readBrowserDatabaseDiagnostics() { throw new Error("Browser diagnostics are unavailable in the encrypted desktop."); }
