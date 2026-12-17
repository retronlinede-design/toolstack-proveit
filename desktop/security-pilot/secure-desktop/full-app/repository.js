import { createWorkspaceRepository } from "../../../../src/storage/workspaceRepositoryContract.js";
import { invoke, unavailable } from "./bridge.js";
export const workspaceRepository = createWorkspaceRepository({
  getAllCases: async () => (await invoke("snapshot")).cases,
  getImageById: async id => (await invoke("original", id)).image,
  getStorageDiagnostics: async () => (await invoke("snapshot")).diagnostics,
  readAttachmentInventory: async () => (await invoke("snapshot")).inventory,
  // This increment only enables the separately validated record intent. All
  // general case writes, import/deletion, attachment upload and backups fail closed.
  saveCase: unavailable, saveCasesAndImages: unavailable, deleteCase: unavailable,
  saveImage: unavailable, addImage: unavailable, deleteImages: unavailable,
  readBackupSnapshot: unavailable, createEmergencyBackupFromDb: unavailable,
});
