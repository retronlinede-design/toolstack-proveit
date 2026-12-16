// Plaintext synthetic pilot; separate from the encrypted native driver.
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";
import { createSyntheticVaultAdapter } from "./vaultCore.mjs";
const adapter = createSyntheticVaultAdapter({
  applicationId: 0x50564954,
  rootPrefix: "proveit-synthetic-vault-",
  markerText: "PROVEIT SYNTHETIC DEVELOPMENT ONLY v1\n",
  mode: "synthetic-development",
  encrypted: false,
  dbName: "proveit-synthetic-vault",
  open: (path, { readOnly }) => new DatabaseSync(path, { readOnly, timeout: 5000 }),
  createCheckpoint: (db, path) => sqliteBackup(db, path),
});
export const { createSyntheticVaultDirectory, verifySyntheticVault, openSyntheticVault } = adapter;
