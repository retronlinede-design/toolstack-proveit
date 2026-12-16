// Initial workspace port. Only the concrete browser adapter imports storage
// implementation modules. UI consumers use these operations, not IndexedDB.
// Later a desktop adapter can satisfy the same contract without rewriting case
// forms, GPT review, backup composition, or diagnostics UI.
import * as browserStorage from "./storage.js";
import { getStorageDiagnostics } from "./storageDiagnostics.js";

export const WORKSPACE_REPOSITORY_OPERATIONS = Object.freeze([
  "getAllCases", "saveCase", "saveCasesAndImages", "deleteCase",
  "saveImage", "addImage", "getImageById", "deleteImages",
  "readBackupSnapshot", "createEmergencyBackupFromDb",
  "getStorageDiagnostics", "readAttachmentInventory",
]);

export function createWorkspaceRepository(adapter) {
  const repository = {};
  for (const operation of WORKSPACE_REPOSITORY_OPERATIONS) {
    if (typeof adapter?.[operation] !== "function") {
      throw new TypeError(`Workspace repository is missing ${operation}.`);
    }
    repository[operation] = adapter[operation].bind(adapter);
  }
  return Object.freeze(repository);
}

export const workspaceRepository = createWorkspaceRepository({ ...browserStorage, getStorageDiagnostics });
