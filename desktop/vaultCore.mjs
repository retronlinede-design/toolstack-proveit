// Shared synthetic repository core. No concrete SQLite library is imported here.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync, linkSync, fsyncSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, basename, join, relative, resolve, isAbsolute } from "node:path";
import { inspectAttachmentDataUrl, attachmentEntriesIn } from "../src/backup/attachmentIntegrity.js";
import { verifySavedBackup } from "../src/backup/verifySavedBackup.js";
import { buildAttachmentInventory, collectEmbeddedCaseImageIds } from "../src/storage/attachmentInventory.js";
import { createWorkspaceRepository } from "../src/storage/workspaceRepositoryContract.js";
import {
  prepareCaseCommit, prepareRestoredCase, CaseRevisionConflictError,
  validateCaseReportLibraryForWrite, validateCaseIntelligenceLibraryForWrite,
  hasIntelligenceLibrary,
} from "../src/storage/caseWritePolicy.js";
import { getCaseRevision } from "../src/domain/caseRevision.js";

export function createSyntheticVaultAdapter(provider) {
  const APPLICATION_ID = provider.applicationId
  const SCHEMA_VERSION = 1;
  const ROOT_PREFIX = provider.rootPrefix;
  const MARKER = provider.markerFile || ".synthetic-vault";
  const markerText = provider.markerText;
  const emptyWorkspace = () => ({
    folders: [], quickCaptures: [], sequenceGroupMeta: {}, legacyEvidence: [],
    selectedCaseId: null, activeTab: "overview", sourceMetadata: null,
  });
  const sha256 = value => createHash("sha256").update(value).digest("hex");
  const jsonClone = value => JSON.parse(JSON.stringify(value));
  const stable = value => value == null || typeof value !== "object" ? value :
    Array.isArray(value) ? value.map(stable) :
      Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  const canonical = value => JSON.stringify(stable(value));
  const assertId = (id, kind) => {
    if (typeof id !== "string" || !id.trim() || id.includes("\0")) throw new Error(`${kind} requires a stable string ID.`);
  };

  function createSyntheticVaultDirectory() {
    const root = mkdtempSync(join(tmpdir(), ROOT_PREFIX));
    writeFileSync(join(root, MARKER), markerText, { flag: "wx", mode: 0o600 });
    const checkpointDirectory = join(root, "checkpoints");
    mkdirSync(checkpointDirectory, { mode: 0o700 });
    return { root, databasePath: join(root, "workspace.sqlite"), checkpointDirectory };
  }

  function assertSyntheticPath(path, mode) {
    if (mode !== provider.mode) throw new Error(`This prototype is restricted to explicit ${provider.mode} use.`);
    const temporary = realpathSync(tmpdir());
    const parent = realpathSync(dirname(resolve(path)));
    const within = (base, child) => {
      const rel = relative(base, child);
      return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && resolve(base, rel) === child);
    };
    let root;
    // A native caller may scope the encrypted provider to one explicitly
    // selected generated workspace. No renderer path or global root expansion.
    if (provider.workspaceRoot) {
      root = realpathSync(provider.workspaceRoot);
      if (root !== provider.workspaceRoot || !basename(root).startsWith(ROOT_PREFIX) || !within(root, parent)) {
        throw new Error("The prototype refuses paths outside the selected synthetic workspace.");
      }
    } else {
      const rel = relative(temporary, parent);
      const component = rel.split(/[\\/]/)[0];
      if (!component?.startsWith(ROOT_PREFIX) || rel.startsWith("..") || !component || !within(temporary, parent)) {
        throw new Error("The prototype refuses paths outside its synthetic temporary directory.");
      }
      root = join(temporary, component);
    }
    if (!existsSync(join(root, MARKER)) || readFileSync(join(root, MARKER), "utf8") !== markerText) {
      throw new Error("Synthetic vault directory marker is missing.");
    }
    const full = join(parent, basename(path));
    if (existsSync(full) && realpathSync(full) !== full) throw new Error("Symbolic-linked vault files are not allowed.");
    return full;
  }

  function readPragma(db, name) {
    // Names are constants supplied only by this module, never renderer input.
    return db.prepare(`PRAGMA ${name}`).get()?.[name];
  }

  function assertSchema(db) {
    if (readPragma(db, "application_id") !== APPLICATION_ID || readPragma(db, "user_version") !== SCHEMA_VERSION) {
      throw new Error("Not a supported ProveIt synthetic vault database.");
    }
    provider.assertIdentity?.(db);
  }

  function initialize(db) {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE cases (id TEXT PRIMARY KEY NOT NULL, revision INTEGER, payload TEXT NOT NULL, payload_hash TEXT NOT NULL);
      CREATE TABLE blobs (sha256 TEXT PRIMARY KEY NOT NULL, bytes BLOB NOT NULL);
      CREATE TABLE images (id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL REFERENCES blobs(sha256), prefix TEXT NOT NULL, metadata TEXT NOT NULL, metadata_hash TEXT NOT NULL);
      CREATE TABLE workspace (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, payload TEXT NOT NULL, payload_hash TEXT NOT NULL);
      CREATE TABLE missing_exceptions (reference_key TEXT PRIMARY KEY NOT NULL, image_id TEXT NOT NULL, reason TEXT NOT NULL);
      CREATE TABLE receipts (seq INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT NOT NULL UNIQUE, request_hash TEXT NOT NULL, operation TEXT NOT NULL, committed_at TEXT NOT NULL, result TEXT NOT NULL, result_hash TEXT NOT NULL);
      CREATE TABLE recovery_snapshots (id TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL, operation TEXT NOT NULL, payload TEXT NOT NULL);
      PRAGMA application_id=${APPLICATION_ID};
      PRAGMA user_version=${SCHEMA_VERSION};`);
    try {
      const payload = JSON.stringify(emptyWorkspace());
      db.prepare("INSERT INTO workspace VALUES(1,0,?,?)").run(payload, sha256(JSON.stringify([0, payload])));
      provider.initializeIdentity?.(db);
      db.exec("COMMIT");
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* transaction already ended */ }
      throw error;
    }
  }

  function openDatabase(path, { mode, readOnly = false, mustExist = false } = {}) {
    const safePath = assertSyntheticPath(path, mode);
    const existed = existsSync(safePath);
    if ((readOnly || mustExist) && !existed) throw new Error("Selected vault file does not exist.");
    if (!existed) closeSync(openSync(safePath, "wx", 0o600));
    const db = provider.open(safePath, { readOnly, existed });
    try {
      db.exec("PRAGMA foreign_keys=ON");
      if (existed) assertSchema(db);
      if (!readOnly) {
        db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
        if (!existed) initialize(db);
      }
      assertSchema(db);
      provider.verifyConnection?.(db, safePath, { readOnly });
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  function transaction(db, write, fn) {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = fn();
      if (result && typeof result.then === "function") throw new Error("Vault transactions cannot contain asynchronous work.");
      db.exec("COMMIT");
      return result;
    } catch (error) {
      try { db.exec("ROLLBACK"); } catch { /* transaction already ended */ }
      throw error;
    }
  }

  function decodeCase(row) {
    if (!row) return undefined;
    if (sha256(JSON.stringify([row.id, row.revision, row.payload])) !== row.payload_hash) throw new Error("Stored case checksum mismatch.");
    const item = JSON.parse(row.payload);
    if (item.id !== row.id || getCaseRevision(item) !== row.revision) throw new Error("Case identity or revision disagrees with stored metadata.");
    return item;
  }
  const readCases = db => db.prepare("SELECT id,revision,payload,payload_hash FROM cases ORDER BY id").all().map(decodeCase);
  const readCase = (db, id) => decodeCase(db.prepare("SELECT id,revision,payload,payload_hash FROM cases WHERE id=?").get(id));
  const readState = db => {
    const row = db.prepare("SELECT revision,payload,payload_hash FROM workspace WHERE singleton=1").get();
    if (!row || sha256(JSON.stringify([row.revision, row.payload])) !== row.payload_hash) throw new Error("Stored workspace checksum mismatch.");
    return { ...JSON.parse(row.payload), revision: row.revision };
  };
  const imageKeys = db => db.prepare("SELECT id FROM images ORDER BY id").all().map(row => row.id);
  const count = (db, table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const getImage = (db, id) => {
    const row = db.prepare("SELECT i.metadata,i.metadata_hash,i.prefix,b.sha256,b.bytes FROM images i JOIN blobs b ON b.sha256=i.digest WHERE i.id=?").get(id);
    if (!row) return undefined;
    if (sha256(JSON.stringify([id, row.sha256, row.prefix, row.metadata])) !== row.metadata_hash) throw new Error("Stored original metadata checksum mismatch.");
    const bytes = Buffer.from(row.bytes);
    if (sha256(bytes) !== row.sha256) throw new Error("Stored original checksum mismatch.");
    return { ...JSON.parse(row.metadata), id, dataUrl: row.prefix + bytes.toString("base64") };
  };

  function normalizeState(input) {
    const data = jsonClone(input);
    for (const name of ["folders", "quickCaptures", "legacyEvidence"]) {
      if (!Array.isArray(data[name])) throw new Error(`Workspace ${name} must be an array.`);
    }
    if (!data.sequenceGroupMeta || typeof data.sequenceGroupMeta !== "object" || Array.isArray(data.sequenceGroupMeta)) throw new Error("Workspace sequence-group metadata must be an object.");
    // The actual revision lives in a dedicated column.
    delete data.revision;
    return data;
  }

  function prepareImage(image) {
    assertId(image?.id, "Attachment binary");
    const { bytes } = inspectAttachmentDataUrl(image.dataUrl, image);
    const binary = Buffer.from(bytes, "base64");
    const { dataUrl, ...metadata } = image;
    return { id: image.id, digest: sha256(binary), binary, prefix: dataUrl.slice(0, dataUrl.indexOf(",") + 1), metadata: jsonClone(metadata) };
  }

  function insertImage(db, image, { sameIdAllowed = false } = {}) {
    const existing = db.prepare("SELECT digest,prefix,metadata FROM images WHERE id=?").get(image.id);
    if (existing) {
      if (sameIdAllowed && existing.digest === image.digest && existing.prefix === image.prefix && canonical(JSON.parse(existing.metadata)) === canonical(image.metadata)) {
        // Idempotent attachment staging still verifies the existing bytes.
        getImage(db, image.id);
        return false;
      }
      const error = new Error("Attachment ID already exists. Original bytes were not overwritten.");
      error.name = "ConstraintError";
      throw error;
    }
    const existingBlob = db.prepare("SELECT bytes FROM blobs WHERE sha256=?").get(image.digest);
    if (existingBlob && !Buffer.from(existingBlob.bytes).equals(image.binary)) throw new Error("Stored blob mismatch or checksum collision.");
    if (!existingBlob) db.prepare("INSERT INTO blobs VALUES(?,?)").run(image.digest, image.binary);
    const metadata = JSON.stringify(image.metadata);
    db.prepare("INSERT INTO images VALUES(?,?,?,?,?)").run(image.id, image.digest, image.prefix, metadata, sha256(JSON.stringify([image.id, image.digest, image.prefix, metadata])));
    return true;
  }

  function inventory(db) {
    const state = readState(db);
    const cases = readCases(db);
    // Preserve and analyze legacy metadata separately; it is not a new case.
    const legacy = state.legacyEvidence.map(row => ({
      id: row.caseId || `legacy-owner:${row.id}`,
      name: "", evidence: [row],
    }));
    const result = buildAttachmentInventory({ cases: [...cases, ...legacy], quickCaptures: state.quickCaptures, imageIds: imageKeys(db) });
    result.summary.caseCount = cases.length;
    result.summary.legacyEvidenceCount = state.legacyEvidence.length;
    return result;
  }

  function referenceKey(row) {
    return JSON.stringify([row.caseId, row.recordType, row.recordId, row.attachmentId, row.imageId, row.location]);
  }

  function assertMissingExceptions(db) {
    const scan = inventory(db);
    const accepted = new Set(db.prepare("SELECT reference_key FROM missing_exceptions").all().map(row => row.reference_key));
    if (scan.missingReferences.some(row => !accepted.has(referenceKey(row)))) {
      throw new Error("Operation would introduce an untracked missing attachment reference.");
    }
    return scan;
  }

  function writeCase(db, item) {
    assertId(item.id, "Case");
    const revision = getCaseRevision(item);
    const payload = JSON.stringify(item);
    db.prepare("INSERT INTO cases VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,payload_hash=excluded.payload_hash")
      .run(item.id, revision, payload, sha256(JSON.stringify([item.id, revision, payload])));
  }
  function writeState(db, revision, value) {
    const payload = JSON.stringify(normalizeState(value));
    db.prepare("UPDATE workspace SET revision=?,payload=?,payload_hash=? WHERE singleton=1").run(revision, payload, sha256(JSON.stringify([revision, payload])));
  }

  function command(db, { commandId = randomUUID(), operation, request }, run) {
    assertId(commandId, "Command");
    const digest = sha256(canonical({ operation, request }));
    return transaction(db, true, () => {
      const prior = db.prepare("SELECT request_hash,result,result_hash FROM receipts WHERE command_id=?").get(commandId);
      if (prior) {
        if (sha256(prior.result) !== prior.result_hash) throw new Error("Stored command receipt checksum mismatch.");
        if (prior.request_hash !== digest) throw new Error("Command ID conflict: the same ID was used with different content.");
        return { ...JSON.parse(prior.result), commandId, replayed: true };
      }
      const result = run();
      // The receipt and all associated data are committed by the same transaction.
      const receipt = JSON.stringify(result.receipt);
      db.prepare("INSERT INTO receipts(command_id,request_hash,operation,committed_at,result,result_hash) VALUES(?,?,?,?,?,?)")
        .run(commandId, digest, operation, new Date().toISOString(), receipt, sha256(receipt));
      return { ...result.receipt, commandId, replayed: false, ...(result.committedCases ? { committedCases: result.committedCases } : {}) };
    });
  }
  function snapshotInTransaction(db, operation) {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    // This is an in-vault recovery point, not an independent backup.
    db.prepare("INSERT INTO recovery_snapshots VALUES(?,?,?,?)").run(id, createdAt, operation, JSON.stringify({ cases: readCases(db), workspace: readState(db) }));
    return { id, createdAt };
  }

  function recordCounts(cases) {
    const keys = ["incidents", "evidence", "documents", "ledger", "strategy", "watchItems", "tasks", "parties", "issues", "goals"];
    return Object.fromEntries(keys.map(key => [key, cases.reduce((n, item) => n + (Array.isArray(item[key]) ? item[key].length : 0), 0)]));
  }

  function verifyDatabase(db) {
    return transaction(db, false, () => {
      const integrity = db.prepare("PRAGMA integrity_check").all();
      if (integrity.length !== 1 || integrity[0].integrity_check !== "ok") throw new Error("SQLite database integrity check failed.");
      if (db.prepare("PRAGMA foreign_key_check").all().length) throw new Error("SQLite reference integrity check failed.");
      for (const blob of db.prepare("SELECT sha256,bytes FROM blobs").iterate()) {
        if (sha256(Buffer.from(blob.bytes)) !== blob.sha256) throw new Error("Vault original checksum verification failed.");
      }
      for (const row of db.prepare("SELECT id,revision,payload,payload_hash FROM cases").iterate()) decodeCase(row);
      for (const row of db.prepare("SELECT id,digest,prefix,metadata,metadata_hash FROM images").iterate()) {
        if (sha256(JSON.stringify([row.id, row.digest, row.prefix, row.metadata])) !== row.metadata_hash) throw new Error("Stored original metadata checksum mismatch.");
        const meta = JSON.parse(row.metadata);
        if (meta.id !== row.id || !/^data:[^,\r\n]*;base64,$/i.test(row.prefix)) throw new Error("Stored original metadata is invalid.");
      }
      for (const row of db.prepare("SELECT result,result_hash FROM receipts").iterate()) {
        if (sha256(row.result) !== row.result_hash) throw new Error("Stored command receipt checksum mismatch.");
        JSON.parse(row.result);
      }
      const state = readState(db);
      normalizeState(state);
      const scan = assertMissingExceptions(db);
      const cases = readCases(db);
      return {
        verified: true, encrypted: provider.encrypted, syntheticOnly: provider.syntheticOnly !== false, schemaVersion: SCHEMA_VERSION,
        caseCount: cases.length, recordCounts: recordCounts(cases),
        folderCount: state.folders.length, quickCaptureCount: state.quickCaptures.length,
        legacyEvidenceCount: state.legacyEvidence.length, workspaceRevision: state.revision,
        imageCount: count(db, "images"), uniqueBlobCount: count(db, "blobs"),
        verifiedUniqueBlobs: count(db, "blobs"), commandCount: count(db, "receipts"),
        currentMissingReferences: scan.summary.missingReferences,
        complete: cases.length > 0 && scan.summary.missingReferences === 0,
      };
    });
  }

  function verifySyntheticVault(path, { mode } = {}) {
    const db = openDatabase(path, { mode, readOnly: true, mustExist: true });
    try { return verifyDatabase(db); } finally { db.close(); }
  }

  function stripBackupTransport(value) {
    return JSON.parse(JSON.stringify(value, (key, item) => key === "backupDataUrl" || key === "backupSha256" ? undefined : item));
  }

  // Isolated test adapter; a desktop shell must not use this plaintext pilot.
  function openSyntheticVault(path, { mode, mustExist = false } = {}) {
    const db = openDatabase(path, { mode, mustExist });
    let closed = false;
    let backupInProgress = false;

    async function commitWorkspace({ cases = [], images = [], workspace = null, expectedWorkspaceRevision, expectedCases = null, commandId, options = {} } = {}) {
      if (!Array.isArray(cases) || !Array.isArray(images)) throw new Error("Workspace operations require arrays of cases and images.");
      const incoming = jsonClone(cases);
      const originalImages = images.map(prepareImage);
      for (const item of incoming) assertId(item?.id, "Case");
      if (new Set(incoming.map(item => item.id)).size !== incoming.length || new Set(originalImages.map(item => item.id)).size !== originalImages.length) throw new Error("Duplicate case or image ID in a single command.");
      const nextWorkspace = workspace === null ? null : normalizeState(workspace);
      const baselineCases = expectedCases === null ? null : jsonClone(expectedCases);
      const baseline = baselineCases === null ? null : new Map(baselineCases.map(item => [item.id, item]));
      const policyOptions = { operation: options.operation || "commitWorkspace", allowSuspiciousOverwrite: options.allowSuspiciousOverwrite === true, allowIntelligenceLibraryWrite: options.allowIntelligenceLibraryWrite === true };
      for (const item of incoming) {
        await validateCaseReportLibraryForWrite(item);
        await validateCaseIntelligenceLibraryForWrite(item, { allowUnsupported: true });
      }
      const request = {
        cases: incoming, images: originalImages.map(({ binary: _bytes, ...rest }) => rest),
        workspace: nextWorkspace, expectedWorkspaceRevision, expectedCases: baselineCases, options: policyOptions,
      };
      return command(db, { commandId, operation: "commitWorkspace", request }, () => {
        const currentState = readState(db);
        if (nextWorkspace !== null && expectedWorkspaceRevision !== currentState.revision) throw new Error("Workspace revision conflict. Refresh and retry.");
        if (nextWorkspace !== null && currentState.revision >= Number.MAX_SAFE_INTEGER) throw new Error("Workspace revision cannot be safely advanced.");
        const prepared = incoming.map(item => {
          const previous = readCase(db, item.id);
          const hooks = { onSuspiciousOverwrite: () => { if (policyOptions.allowSuspiciousOverwrite) snapshotInTransaction(db, "approved-case-shrink"); } };
          return (baseline ? prepareRestoredCase(previous, item, policyOptions, hooks, baseline) : prepareCaseCommit(previous, item, policyOptions, hooks)).committedCase;
        });
        for (const image of originalImages) {
          if (db.prepare("SELECT 1 FROM missing_exceptions WHERE image_id=?").get(image.id)) throw new Error("Known missing originals require the separate reviewed recovery operation.");
          insertImage(db, image);
        }
        for (const item of prepared) writeCase(db, item);
        if (nextWorkspace !== null) writeState(db, currentState.revision + 1, nextWorkspace);
        assertMissingExceptions(db);
        return {
          receipt: {
            caseRevisions: prepared.map(item => ({ id: item.id, revision: getCaseRevision(item) })),
            addedImageIds: originalImages.map(item => item.id),
            workspaceRevision: nextWorkspace === null ? currentState.revision : currentState.revision + 1,
          },
          committedCases: prepared,
        };
      });
    }

    async function migrateFullBackup(payload, { acceptMissingImageIds = [], commandId } = {}) {
      const check = await verifySavedBackup(payload);
      if (!check.ok || check.empty || check.scope !== "full-app") throw new Error(check.reason || "Only nonempty verified full-app backups are accepted for this isolated migration.");
      if (!check.checksumManifest) throw new Error("Synthetic migration requires a checksum-enabled backup.");
      const data = payload.data;
      if (data.legacyEvidence?.length) throw new Error("Separate legacy evidence-store originals need a dedicated verified inventory before migration.");
      const cases = stripBackupTransport(data.cases);
      if (new Set(cases.map(item => item.id)).size !== cases.length) throw new Error("Duplicate source case IDs prevent exact migration.");
      const captures = stripBackupTransport(data.quickCaptures || []);
      const state = normalizeState({
        ...emptyWorkspace(),
        folders: stripBackupTransport(payload.appData?.folders || data.folders || []),
        quickCaptures: captures,
        sequenceGroupMeta: stripBackupTransport(payload.appData?.sequenceGroupMeta || data.sequenceGroupMeta || {}),
        selectedCaseId: data.selectedCaseId ?? null,
        activeTab: data.activeTab ?? "overview",
        legacyEvidence: stripBackupTransport(data.legacyEvidence || []),
        sourceMetadata: stripBackupTransport({
          exportType: payload.exportType, contractVersion: payload.contractVersion, exportedAt: payload.exportedAt || null,
          attachmentIntegrity: payload.attachmentIntegrity, declaredMetadata: payload.metadata || {},
          appDataExtras: Object.fromEntries(Object.entries(payload.appData || {}).filter(([key]) => !["folders", "sequenceGroupMeta"].includes(key))),
          dataExtras: Object.fromEntries(Object.entries(data).filter(([key]) => !["cases", "quickCaptures", "folders", "selectedCaseId", "activeTab", "sequenceGroupMeta", "legacyEvidence"].includes(key))),
        }),
      });
      const originals = new Map();
      for (const source of [...data.cases, ...(data.quickCaptures || []), ...(data.legacyEvidence || [])]) {
        for (const { attachment, record } of attachmentEntriesIn(source)) {
          const id = attachment.storage?.imageId || attachment.imageId;
          if (!attachment.backupDataUrl) continue;
          if (!id) throw new Error("An embedded original has no stable storage ID. Reconcile it before migration.");
          const prepared = prepareImage({ id, dataUrl: attachment.backupDataUrl, evidenceId: record?.id || null, createdAt: attachment.createdAt || null });
          if (originals.has(id)) {
            const prior = originals.get(id);
            if (prior.digest !== prepared.digest || prior.prefix !== prepared.prefix) throw new Error("Conflicting original bytes under one stored ID.");
          } else originals.set(id, prepared);
        }
      }
      if (originals.size !== check.attachments.uniquePayloadCount) throw new Error("Backup original counts could not be reconciled exactly.");
      const request = {
        cases, state, images: [...originals.values()].map(({ binary: _bytes, ...rest }) => rest),
        acceptMissingImageIds: [...new Set(acceptMissingImageIds)].sort(),
      };
      return command(db, { commandId, operation: "migrateFullBackup", request }, () => {
        if (count(db, "cases") || count(db, "images") || count(db, "receipts") || readState(db).revision !== 0) throw new Error("Migration requires an empty, unused isolated vault.");
        for (const item of cases) writeCase(db, item); // exact original case JSON and revision
        for (const image of originals.values()) insertImage(db, image);
        writeState(db, 1, state);
        const scan = inventory(db);
        const accepted = new Set(acceptMissingImageIds);
        const actual = new Set(scan.missingReferences.map(row => row.imageId));
        if (actual.has("") || accepted.size !== actual.size || [...actual].some(id => !accepted.has(id))) {
          throw new Error("Migration missing originals are not explicitly reconciled. The destination remains unchanged.");
        }
        for (const row of scan.missingReferences) {
          db.prepare("INSERT OR IGNORE INTO missing_exceptions VALUES(?,?,?)").run(referenceKey(row), row.imageId, "explicitly-accepted-migration-missing");
        }
        // Exact record payloads (including retired tasks and links) are not normalized during migration.
        const byId = new Map(readCases(db).map(item => [item.id, item]));
        if (byId.size !== cases.length || cases.some(item => canonical(byId.get(item.id)) !== canonical(item))) throw new Error("Case migration reconciliation failed.");
        const migratedState = readState(db);
        if (canonical(normalizeState(migratedState)) !== canonical(state)) throw new Error("Workspace migration reconciliation failed.");
        assertMissingExceptions(db);
        return { receipt: {
          caseCount: cases.length, recordCounts: recordCounts(cases),
          folderCount: state.folders.length, quickCaptureCount: state.quickCaptures.length,
          legacyEvidenceCount: state.legacyEvidence.length, originalImageCount: originals.size,
          missingReferences: scan.summary.missingReferences, workspaceRevision: 1,
        } };
      });
    }

    function applyCommittedCases(source, result) {
      for (const item of source) {
        const expected = result.caseRevisions.find(entry => entry.id === item.id);
        const committed = result.committedCases?.find(entry => entry.id === item.id) || readCase(db, item.id);
        if (!committed || getCaseRevision(committed) !== expected?.revision) {
          throw new CaseRevisionConflictError({ caseId: item.id, expectedRevision: expected?.revision, actualRevision: getCaseRevision(committed), operation: "replayed-command" });
        }
        Object.assign(item, committed);
      }
    }

    const repository = createWorkspaceRepository({
      async getAllCases() { return readCases(db); },
      async saveCase(item, options = {}) {
        const result = await commitWorkspace({ cases: [item], commandId: options.commandId, options });
        applyCommittedCases([item], result);
        return item.id;
      },
      async saveCasesAndImages(cases = [], images = [], options = {}) {
        const result = await commitWorkspace({ cases, images, expectedCases: options.expectedCases ?? null, commandId: options.commandId, options });
        applyCommittedCases(cases, result);
        return cases.map(item => item.id);
      },
      async saveImage(item) {
        const prepared = prepareImage(item);
        return command(db, { operation: "stageImage", request: { id: prepared.id, digest: prepared.digest, prefix: prepared.prefix, metadata: prepared.metadata } }, () => {
          if (db.prepare("SELECT 1 FROM missing_exceptions WHERE image_id=?").get(prepared.id)) throw new Error("Known missing originals require reviewed recovery.");
          insertImage(db, prepared, { sameIdAllowed: true });
          return { receipt: { id: item.id } };
        }).id;
      },
      async addImage(item) {
        const prepared = prepareImage(item);
        return command(db, { operation: "addImage", request: { id: prepared.id, digest: prepared.digest, prefix: prepared.prefix, metadata: prepared.metadata } }, () => {
          if (db.prepare("SELECT 1 FROM missing_exceptions WHERE image_id=?").get(prepared.id)) throw new Error("Known missing originals require reviewed recovery.");
          insertImage(db, prepared);
          return { receipt: { id: item.id } };
        }).id;
      },
      async getImageById(id) { return getImage(db, id); },
      async deleteImages(ids = []) {
        // Intentionally retain all originals until an explicit reviewed retention
        // policy exists, including orphaned staged files. Never silently purge evidence.
        return { retained: [...new Set(ids)].length };
      },
      async deleteCase(id) {
        assertId(id, "Case");
        return command(db, { operation: "deleteCase", request: { id } }, () => {
          snapshotInTransaction(db, "delete-case-before");
          db.prepare("DELETE FROM cases WHERE id=?").run(id);
          return { receipt: { id, originalsRetained: true } };
        });
      },
      async createEmergencyBackupFromDb(operation) {
        return transaction(db, true, () => snapshotInTransaction(db, operation));
      },
      async readBackupSnapshot({ caseId = null } = {}) {
        return transaction(db, false, () => {
          const cases = caseId === null ? readCases(db) : [readCase(db, caseId)].filter(Boolean);
          const state = readState(db);
          const sources = [...cases, ...(caseId === null ? [...state.quickCaptures, ...state.legacyEvidence] : [])];
          const ids = new Set(sources.flatMap(item => [...collectEmbeddedCaseImageIds(item)]));
          const images = new Map([...ids].map(id => [id, getImage(db, id)]));
          return { cases, workspace: state, getImageById: async id => images.get(id) };
        });
      },
      async readAttachmentInventory() { return transaction(db, false, () => inventory(db)); },
      async getStorageDiagnostics() {
        return transaction(db, false, () => ({
          dbName: provider.dbName, dbVersion: SCHEMA_VERSION, observedAt: new Date().toISOString(), origin: "local-desktop-pilot",
          recordCounts: { cases: count(db, "cases"), evidence: readState(db).legacyEvidence.length, images: count(db, "images") },
          attachmentInventory: inventory(db).summary,
          vault: { syntheticOnly: provider.syntheticOnly !== false, encrypted: provider.encrypted, uniqueBlobs: count(db, "blobs"), workspaceRevision: readState(db).revision },
        }));
      },
    });

    async function createCheckpoint(directory) {
      // Use SQLite's snapshot API rather than copying the active WAL database.
      // The destination is allocated in the same directory as the final filename.
      if (backupInProgress) throw new Error("A checkpoint is already in progress.");
      let temporary;
      let stage = "destination";
      backupInProgress = true;
      try {
        const dest = assertSyntheticPath(join(directory, `checkpoint-${randomUUID()}.sqlite`), mode);
        temporary = dest + ".pending";
        stage = "sqlite-backup";
        await provider.createCheckpoint(db, temporary);
        stage = "verification";
        const verification = verifySyntheticVault(temporary, { mode });
        stage = "flush";
        // Windows FlushFileBuffers requires a write-capable file handle. "r+"
        // opens the EXISTING verified file without truncating or rewriting it.
        const fd = openSync(temporary, "r+");
        try { fsyncSync(fd); } finally { closeSync(fd); }
        stage = "publish";
        // Exclusive publish; do not overwrite any previous checkpoint.
        linkSync(temporary, dest);
        return { path: dest, verification };
      } catch (cause) {
        // Preserve the actual error for engineering diagnostics; the pilot UI
        // exposes only a fixed stage and validated error code, not local paths.
        const error = new Error("Synthetic checkpoint failed.", { cause });
        error.name = "SyntheticCheckpointError";
        error.stage = stage;
        throw error;
      } finally {
        backupInProgress = false;
        if (temporary) {
          for (const name of [temporary, temporary + "-wal", temporary + "-shm"]) {
            try { unlinkSync(name); } catch { /* missing/locked temp file; never delete prior checkpoints */ }
          }
        }
      }
    }

    return Object.freeze({
      repository,
      commitWorkspace,
      migrateFullBackup,
      readWorkspace: () => readState(db),
      verify: () => verifyDatabase(db),
      createCheckpoint,
      close() {
        if (backupInProgress) throw new Error("Wait for the active checkpoint before closing.");
        if (!closed) { db.close(); closed = true; }
      },
    });
  }
  // Read-only native connection with no write methods. Used by the candidate
  // inspection window; do not expose the general mutable repository here.
  function openReadOnlyVault(path, {mode}={}) {
    const db=openDatabase(path,{mode,readOnly:true,mustExist:true});
    let closed=false;
    const repository=Object.freeze({
      async getAllCases(){return readCases(db);},
      async getImageById(id){return getImage(db,id);},
      async readAttachmentInventory(){return transaction(db,false,()=>inventory(db));},
      async getStorageDiagnostics(){return transaction(db,false,()=>({
        dbName:provider.dbName,dbVersion:SCHEMA_VERSION,observedAt:new Date().toISOString(),origin:"local-desktop-read-only",
        recordCounts:{cases:count(db,"cases"),evidence:readState(db).legacyEvidence.length,images:count(db,"images")},
        attachmentInventory:inventory(db).summary,
        vault:{syntheticOnly:provider.syntheticOnly!==false,encrypted:provider.encrypted,uniqueBlobs:count(db,"blobs"),workspaceRevision:readState(db).revision},
      }));},
    });
    return Object.freeze({repository,readWorkspace:()=>readState(db),verify:()=>verifyDatabase(db),
      close(){if(!closed){db.close();closed=true;}}});
  }
  return Object.freeze({ createSyntheticVaultDirectory, verifySyntheticVault, openSyntheticVault, openReadOnlyVault });
}
