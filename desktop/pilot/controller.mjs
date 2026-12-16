// Fixed synthetic fixture only. No user paths, imported cases, or arbitrary write payloads.
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, constants, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { openSyntheticVault, verifySyntheticVault } from "../syntheticVault.mjs";

const mode = "synthetic-development";
const SAMPLE_CASE = "synthetic-desktop-case";
const MAX_INCIDENTS = 20;
export const PILOT_ACTIONS = Object.freeze(["status", "saveSample", "reopen", "checkpoint", "restoreCheck"]);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// Verify the whole synthetic workspace and attachment content, not just row counts.
// All returned information is synthetic and bounded; no raw payloads or paths reach the renderer.
async function describe(vault) {
  const cases = await vault.repository.getAllCases();
  const state = vault.readWorkspace();
  const imageIds = cases.flatMap(item => (item.incidents || []).flatMap(record => (record.attachments || []).map(att => att.storage.imageId)));
  const originals = [];
  for (const id of imageIds) {
    const file = await vault.repository.getImageById(id);
    assert(file?.dataUrl, "Expected synthetic original is missing.");
    originals.push({ id, sha256: createHash("sha256").update(file.dataUrl).digest("hex") });
  }
  return { cases, state, originals, verification: vault.verify() };
}

export function createPilotController(paths) {
  let vault = openSyntheticVault(paths.databasePath, { mode });
  let checkpoint = null;
  let reopened = false;
  let restored = false;
  let closed = false;
  let accepting = true;
  let pending = 0;
  let queue = Promise.resolve();

  async function status(message = "Synthetic vault ready.") {
    const info = vault.verify();
    const [item] = await vault.repository.getAllCases();
    return {
      mode: "synthetic-development",
      encrypted: false,
      caseCount: info.caseCount,
      incidentCount: item?.incidents?.length || 0,
      revision: item?.revision || 0,
      originalCount: info.imageCount,
      verifiedOriginals: info.verifiedUniqueBlobs,
      missingReferences: info.currentMissingReferences,
      databaseVerified: info.verified,
      hasCheckpoint: !!checkpoint,
      checkpointBytes: checkpoint?.bytes || 0,
      checkpointRevision: checkpoint?.revision || 0,
      reopened, restored, message,
      canSave: (item?.incidents?.length || 0) < MAX_INCIDENTS,
    };
  }

  const handlers = Object.freeze({
    status: () => status(),
    async saveSample() {
      const current = (await vault.repository.getAllCases())[0];
      assert(!current || current.id === SAMPLE_CASE, "Only the generated test case is supported.");
      const incidents = current?.incidents || [];
      assert(incidents.length < MAX_INCIDENTS, "The synthetic incident limit has been reached.");
      const n = incidents.length + 1;
      const id = randomUUID();
      const imageId = "synthetic-image-" + id;
      const bytes = Buffer.from("Generated desktop test original number " + n, "utf8");
      const dataUrl = "data:application/octet-stream;base64," + bytes.toString("base64");
      const state = vault.readWorkspace();
      await vault.commitWorkspace({
        cases: [{ ...(current || { id: SAMPLE_CASE, name: "Synthetic desktop validation case" }), incidents: [...incidents, {
          id: "synthetic-incident-" + id, title: "Generated incident " + n, date: new Date().toISOString().slice(0, 10),
          attachments: [{ id: "synthetic-attachment-" + id, name: "generated-" + n + ".txt", size: bytes.length, storage: { type: "indexeddb", imageId } }],
        }] }],
        images: [{ id: imageId, dataUrl }],
        workspace: { ...state, folders: [{ id: "synthetic-folder", name: "Generated validation folder" }], selectedCaseId: SAMPLE_CASE, activeTab: "incidents" },
        expectedWorkspaceRevision: state.revision,
        commandId: randomUUID(),
      });
      reopened = false;
      restored = false;
      const result = await status("Synthetic record and original committed together.");
      assert(result.originalCount === n && result.missingReferences === 0, "Record and original counts disagree.");
      return result;
    },
    async reopen() {
      assert((await vault.repository.getAllCases()).length > 0, "Generate a synthetic record first.");
      const before = await describe(vault);
      vault.close();
      // Never create a fresh database if the expected database has disappeared.
      assert(existsSync(paths.databasePath), "Expected test vault is missing.");
      vault = openSyntheticVault(paths.databasePath, { mode });
      assert(isDeepStrictEqual(await describe(vault), before), "Reopened workspace differs from committed workspace.");
      reopened = true;
      return status("Closed and reopened SQLite; records, originals and metadata match.");
    },
    async checkpoint() {
      const before = await describe(vault);
      assert(before.verification.caseCount > 0 && before.verification.complete, "Generate a complete synthetic case first.");
      const created = await vault.createCheckpoint(paths.checkpointDirectory);
      assert(isDeepStrictEqual(created.verification, before.verification), "Checkpoint counts failed reconciliation.");
      checkpoint = { path: created.path, bytes: statSync(created.path).size, snapshot: before, revision: before.cases[0].revision };
      restored = false;
      return status("Verified a new SQLite checkpoint without overwriting earlier checkpoints.");
    },
    async restoreCheck() {
      assert(checkpoint, "Create a verified checkpoint first.");
      // Restore only to another generated file, never to the live pilot database.
      const target = join(paths.root, "restore-" + randomUUID() + ".sqlite");
      copyFileSync(checkpoint.path, target, constants.COPYFILE_EXCL);
      const checked = verifySyntheticVault(target, { mode });
      assert(isDeepStrictEqual(checked, checkpoint.snapshot.verification), "Restored database verification differs.");
      const recovered = openSyntheticVault(target, { mode });
      try { assert(isDeepStrictEqual(await describe(recovered), checkpoint.snapshot), "Restored records or originals differ from checkpoint."); }
      finally { recovered.close(); }
      restored = true;
      return status("Restored a separate copy; checkpoint records and original hashes match. The active vault was not replaced.");
    },
  });

  function execute(action, ...args) {
    if (!accepting || closed) return Promise.reject(new Error("Pilot is closed."));
    if (!PILOT_ACTIONS.includes(action) || args.length !== 0) return Promise.reject(new Error("Unsupported pilot action or parameters."));
    if (pending >= 4) return Promise.reject(new Error("Pilot busy. Wait for the previous operation."));
    pending++;
    const work = queue.then(() => handlers[action]()).finally(() => { pending--; });
    queue = work.catch(() => {});
    return work;
  }

  return Object.freeze({
    execute,
    async close() {
      accepting = false;
      await queue;
      if (!closed) { vault.close(); closed = true; }
    },
  });
}
