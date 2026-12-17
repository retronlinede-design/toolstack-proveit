import { createWorkspaceRepository } from "../../../../src/storage/workspaceRepositoryContract.js";
import { invoke, unavailable } from "./bridge.js";
export const workspaceRepository = createWorkspaceRepository({
  getAllCases: async () => (await invoke("snapshot")).cases,
  getImageById: async id => (await invoke("original", id)).image,
  getStorageDiagnostics: async () => (await invoke("snapshot")).diagnostics,
  readAttachmentInventory: async () => (await invoke("snapshot")).inventory,
  // Only native record + generated selection intents can write. Generic
  // case/image writes, arbitrary imports, deletion and renderer backups fail closed.
  saveCase: unavailable, saveCasesAndImages: unavailable, deleteCase: unavailable,
  saveImage: unavailable, addImage: unavailable, deleteImages: unavailable,
  readBackupSnapshot: unavailable, createEmergencyBackupFromDb: unavailable,
});
