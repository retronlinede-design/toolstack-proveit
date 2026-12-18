// Reuse the 04B isolated local protocol and sender/session guards. This is a
// separate entrypoint and session; only explicit, bounded 06A calls are exposed.
import { trustedPilotSender, PILOT_URL, PILOT_ASSETS, PILOT_CSP, isPilotAsset,
  restrictPilotContents, restrictPilotSession } from "../../pilot/security.mjs";
import { ACTIONS, validateArgs, PilotError } from "./controller.mjs";
import { recoveryFailureMessages, unlockFailureMessages } from "./candidateReader.mjs";
import { workingErrors } from "./workingWorkspace.mjs";
import { replacementFailureMessages } from "./recoveryKeyReplacement.mjs";
export { PILOT_URL, PILOT_ASSETS, PILOT_CSP, isPilotAsset, restrictPilotContents, restrictPilotSession };
export const CHANNEL_PREFIX = "proveit-secure-pilot:";
const ERRORS = Object.freeze({
  INVALID_REQUEST: "Unsupported request.",
  ...workingErrors,
  CANDIDATE_LOCK_FIRST: "Close or lock the current workspace before changing its selection.",
  CANDIDATE_LOCKED: "Unlock the real encrypted candidate first.",
  CANDIDATE_FOLDER_FAILED: "Select the exact verified encrypted candidate folder, not its parent, backup or generated workspace.",
  CANDIDATE_UNLOCK_FAILED: "Candidate unlock or integrity verification failed. Check the credential and completed workspace folder.",
  ...Object.fromEntries(Object.entries(unlockFailureMessages).map(([code,text])=>[code,text+" No case data was changed."])),
  CANDIDATE_RECOVERY_FAILED: "Independent recovery failed. Check the encrypted backup folder, credential and new recovery destination. The source was not replaced.",
  ...Object.fromEntries(Object.entries(recoveryFailureMessages).map(([code,text])=>[code,text+" Existing workspace and backup were not replaced."])),
  ...Object.fromEntries(Object.entries(replacementFailureMessages).map(([code,text])=>[code,text+" Existing workspace and backup were not replaced."])),
  REPLACEMENT_WELCOME_ONLY: "Return to the welcome screen before replacing a recovery key.",
  REPLACEMENT_NOT_PENDING: "No recovery-key replacement is pending.",
  REPLACEMENT_PENDING: "Complete or cancel the pending recovery-key replacement first.",
  REPLACEMENT_RESULT_PENDING: "Open the new verified workspace or return to welcome first.",
  MIGRATION_WELCOME_ONLY: "Close and reopen the pilot before inspecting a browser backup.",
  NO_MIGRATION_CHECK: "Check a saved backup first.",
  MIGRATION_PENDING: "Complete or cancel the pending migration first.",
  MIGRATION_PREPARATION_FAILED: "Migration preparation failed. Check the same backup and select two distinct permanent folders outside existing workspaces.",
  MIGRATION_CANDIDATE_FAILED: "The new candidate could not be created and reconciled. Existing data was not replaced. Check the selected permanent folder and available space.",
  MIGRATION_BACKUP_FAILED: "The separate encrypted backup could not be independently verified. Existing data was not replaced. Check the backup folder and available space.",
  MIGRATION_FAILED: "Migration could not be fully verified. Existing browser data and backup were not replaced. Do not rely on any incomplete candidate.",
  INVALID_CREDENTIAL: "Enter the workspace passphrase (12–160 characters) or its valid recovery key.",
  INVALID_WORKSPACE: "Choose only a verified generated test workspace folder.",
  ALREADY_DURABLE: "This generated workspace is already in permanent storage.",
  INVALID_DESTINATION: "Choose an existing folder outside temporary storage and any generated workspace.",
  LOCK_FIRST: "Lock the open workspace before choosing or creating another.",
  LOCKED: "Unlock the workspace to continue.",
  NOT_LOCKED: "Select a locked test workspace first.",
  NOT_SETUP: "No recovery-key confirmation is pending.",
  TRY_LATER: "Too many unsuccessful attempts. Wait 15 seconds.",
  UNLOCK_FAILED: "Unlock failed. Check the test credential and workspace integrity.",
  RESTORE_FAILED: "Restore test failed. Check the test credential and backup integrity. The active vault was not replaced.",
  NO_BACKUP: "Create an encrypted checkpoint first.",
  SAMPLE_LIMIT: "The generated incident limit has been reached.",
  BUSY: "Wait for the current operation to finish.",
});
export function safeError(error) {
  // Never send native errors, SQL, paths, credentials or stack traces to the renderer.
  const code = error instanceof PilotError && Object.hasOwn(ERRORS, error.code) ? error.code : "CHECK_FAILED";
  return { error: code === "CHECK_FAILED" ? "Synthetic operation failed. Existing work was not replaced." : ERRORS[code], code };
}
export function installSecureHandlers(ipcMain, contents, controller, canInvoke = () => true) {
  const channels = [];
  for (const action of Object.keys(ACTIONS)) {
    const channel = CHANNEL_PREFIX + action;
    ipcMain.handle(channel, async (event, ...args) => {
      if (!trustedPilotSender(event, contents) || !canInvoke()) return { error: "Rejected request.", code: "REJECTED_SENDER" };
      try { validateArgs(action, args); return await controller.execute(action, ...args); }
      catch (error) { return safeError(error); }
    });
    channels.push(channel);
  }
  return () => { for (const channel of channels) ipcMain.removeHandler(channel); };
}
