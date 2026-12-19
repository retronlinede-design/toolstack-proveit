// Browser platform implementation. Desktop builds replace this module at build time;
// no runtime detection and no fallback from a desktop workspace to browser storage.
const storagePort = name => Object.freeze({
  getItem(key) { return globalThis[name]?.getItem(key) ?? null; },
  setItem(key, value) { globalThis[name].setItem(key, value); },
  removeItem(key) { globalThis[name].removeItem(key); },
});
export const localStorage = storagePort("localStorage");
export const sessionStorage = storagePort("sessionStorage");
export const desktopPilot = false;
export const desktopReadOnly = false;
export const desktopLive = false;
export async function readPilotWorkspace() { throw new Error("Desktop operation unavailable."); }
export async function readDiagnosticImages() {
  const { dbPromise } = await import("../db.js");
  const db = await dbPromise;
  return db.getAll("images");
}
export async function stagePilotAttachments() { throw new Error("Desktop operation unavailable."); }
export async function discardPilotAttachments() { throw new Error("Desktop operation unavailable."); }
export async function savePilotManagement() { throw new Error("Desktop operation unavailable."); }
export async function savePilotRecord() { throw new Error("Desktop operation unavailable."); }

export async function readBrowserDatabaseDiagnostics() {
  const { dbPromise, getDbLifecycleDiagnostics } = await import("../db.js");
  return { db: await dbPromise, getDbLifecycleDiagnostics };
}

export async function copyDesktopCaseContext() { throw new Error("Desktop operation unavailable."); }
export async function returnToSecureDashboard() { throw new Error("Desktop operation unavailable."); }

export async function previewDesktopDelta() { throw new Error("Desktop operation unavailable."); }
export async function applyDesktopDelta() { throw new Error("Desktop operation unavailable."); }
export async function discardDesktopDelta() { throw new Error("Desktop operation unavailable."); }
