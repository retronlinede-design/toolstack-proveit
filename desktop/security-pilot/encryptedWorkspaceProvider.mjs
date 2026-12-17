import Database from "better-sqlite3-multiple-ciphers";
import { existsSync } from "node:fs";
import { createSyntheticVaultAdapter } from "../vaultCore.mjs";
import { assert, assertEncryptedHeader, configureKey, validateKeyPayload } from "./securityPrimitives.mjs";
export const WORKSPACE_KEY_FORMAT = "PROVEIT-SYNTHETIC-WORKSPACE-KEY-v1";
export const ENCRYPTED_MODE = "synthetic-encrypted-development";

export function createEncryptedWorkspaceAdapter(keyPayload, {workspaceRoot} = {}) {
  const { databaseKey, vaultId } = validateKeyPayload(keyPayload, WORKSPACE_KEY_FORMAT);
  const adapter = createSyntheticVaultAdapter({
    applicationId: 0x50564535, dbName: "proveit-synthetic-encrypted-vault",
    mode: ENCRYPTED_MODE, encrypted: true, workspaceRoot, rootPrefix: "proveit-synthetic-encrypted-workspace-",
    markerText: "PROVEIT SYNTHETIC ENCRYPTED WORKSPACE ONLY v1\n",
    open(path, { readOnly, existed }) {
      if (existed) assertEncryptedHeader(path);
      const db = new Database(path, { readonly: readOnly, fileMustExist: true, timeout: 5000 });
      try { configureKey(db, databaseKey); return db; } catch (error) { db.close(); throw error; }
    },
    initializeIdentity(db) {
      db.exec("CREATE TABLE encrypted_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), vault_id TEXT NOT NULL, cipher_profile TEXT NOT NULL)");
      db.prepare("INSERT INTO encrypted_identity VALUES(1,?,?)").run(vaultId, "sqlite3mc-chacha20-v1");
    },
    assertIdentity(db) {
      const row = db.prepare("SELECT vault_id,cipher_profile FROM encrypted_identity WHERE singleton=1").get();
      assert(row?.vault_id === vaultId && row?.cipher_profile === "sqlite3mc-chacha20-v1", "Encrypted database identity or cipher profile mismatch.");
    },
    verifyConnection(db, path, { readOnly }) {
      assertEncryptedHeader(path);
      assert(db.pragma("temp_store", { simple: true }) === 2 && db.pragma("foreign_keys", { simple: true }) === 1, "Required SQLite safeguards unavailable.");
      if (!readOnly) {
        assert(db.pragma("journal_mode", { simple: true }) === "wal" && db.pragma("synchronous", { simple: true }) === 2, "Required WAL/FULL durability unavailable.");
        db.pragma("wal_autocheckpoint=0");
      }
    },
    createCheckpoint(db, path) {
      assert(!existsSync(path), "Encrypted checkpoint destination already exists.");
      db.prepare("VACUUM INTO ?").run(path);
      assertEncryptedHeader(path);
    },
  });
  return Object.freeze({
    createDirectory: adapter.createSyntheticVaultDirectory,
    create(path) {
      assert(!existsSync(path), "Refusing to replace an existing synthetic encrypted database.");
      return adapter.openSyntheticVault(path, { mode: ENCRYPTED_MODE });
    },
    open(path) { return adapter.openSyntheticVault(path, { mode: ENCRYPTED_MODE, mustExist: true }); },
    verify(path) { return adapter.verifySyntheticVault(path, { mode: ENCRYPTED_MODE }); },
  });
}
