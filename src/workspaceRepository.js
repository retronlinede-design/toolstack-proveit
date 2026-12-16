// Initial workspace port. Only the concrete browser adapter imports storage
// implementation modules. UI consumers use these operations, not IndexedDB.
// Later a desktop adapter can satisfy the same contract without rewriting case
// forms, GPT review, backup composition, or diagnostics UI.
import * as browserStorage from "./storage.js";
import { getStorageDiagnostics } from "./storageDiagnostics.js";

import { createWorkspaceRepository } from "./storage/workspaceRepositoryContract.js";
export { createWorkspaceRepository, WORKSPACE_REPOSITORY_OPERATIONS } from "./storage/workspaceRepositoryContract.js";

export const workspaceRepository = createWorkspaceRepository({ ...browserStorage, getStorageDiagnostics });
