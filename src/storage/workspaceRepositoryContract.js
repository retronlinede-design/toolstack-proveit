// Storage-agnostic interface. No browser or desktop dependencies.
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

