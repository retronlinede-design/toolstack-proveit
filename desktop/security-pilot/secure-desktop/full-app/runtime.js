import { invoke } from "./bridge.js";
export const desktopPilot = true;
// Session-only preferences: no access to Web Storage. Workspace data is seeded
// from the unlocked encrypted vault. Durable metadata writing comes later.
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
export async function readDiagnosticImages() { return (await invoke("snapshot")).images; }
export async function stagePilotAttachments(context) { return (await invoke("stage",context)).attachments; }
export async function discardPilotAttachments() { await invoke("discard"); }
export async function savePilotRecord(request) { return (await invoke("record", request)).case; }

export async function readBrowserDatabaseDiagnostics() { throw new Error("Browser diagnostics are unavailable in the encrypted desktop."); }
