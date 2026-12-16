import { Encrypter, Decrypter } from "age-encryption";
import { openSync, readSync, closeSync, readFileSync, statSync } from "node:fs";
const HEADER = Buffer.from("SQLite format 3\0");
const keyFormat = /^[0-9a-f]{64}$/;
const uuidFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export class SecurityPilotAssertionError extends Error {
  constructor(message) { super(message); this.name = "SecurityPilotAssertionError"; }
}
export const assert = (condition, message) => { if (!condition) throw new SecurityPilotAssertionError(message); };
export function validateKeyPayload(value, expectedFormat) {
  assert(value && value.format === expectedFormat && typeof value.vaultId === "string" && uuidFormat.test(value.vaultId) && typeof value.databaseKey === "string" && keyFormat.test(value.databaseKey), "Invalid synthetic key envelope.");
  assert(Object.keys(value).sort().join(",") === "databaseKey,format,vaultId", "Unexpected synthetic key fields.");
  return value;
}

// Use two independent interoperable age files. The recovery identity is never
// stored alongside the backup; only its public recipient is used to wrap the key.
export async function createKeyEnvelopes(payload, password, recoveryRecipient, expectedFormat) {
  validateKeyPayload(payload, expectedFormat);
  const text = JSON.stringify(payload);
  const primary = new Encrypter();
  primary.setScryptWorkFactor(18);
  primary.setPassphrase(password);
  const recovery = new Encrypter();
  recovery.addRecipient(recoveryRecipient);
  return {
    password: Buffer.from(await primary.encrypt(text)),
    recovery: Buffer.from(await recovery.encrypt(text)),
  };
}

export async function unlockEnvelope(file, { password, recoveryIdentity }, expectedFormat) {
  // Internally generated inputs only. Bound envelope size before parsing.
  assert(statSync(file).size <= 64 * 1024, "Key envelope exceeds synthetic limit.");
  assert((typeof password === "string") !== (typeof recoveryIdentity === "string"), "Select exactly one unlock path.");
  const decrypter = new Decrypter();
  if (typeof password === "string") decrypter.addPassphrase(password);
  else decrypter.addIdentity(recoveryIdentity);
  return validateKeyPayload(JSON.parse(await decrypter.decrypt(readFileSync(file), "text")), expectedFormat);
}

export function configureKey(db, key) {
  assert(typeof key === "string" && keyFormat.test(key), "Invalid database key.");
  // Use only fixed trusted parameters. The 256-bit random value is supplied as
  // a hex-text passphrase, not user input or the recovery password.
  db.pragma("cipher='chacha20'");
  db.pragma("legacy=0");
  db.pragma("plaintext_header_size=0");
  assert(db.pragma("cipher", { simple: true }) === "chacha20" &&
    String(db.pragma("legacy", { simple: true })) === "0" &&
    String(db.pragma("plaintext_header_size", { simple: true })) === "0", "Required cipher profile is unavailable.");
  db.pragma("key='" + key + "'");
  db.pragma("temp_store=MEMORY");
  assert(db.pragma("temp_store", { simple: true }) === 2, "Temporary storage is not memory-only.");
  db.pragma("foreign_keys=ON");
  db.pragma("trusted_schema=OFF");
}

export function assertEncryptedHeader(path) {
  const fd = openSync(path, "r");
  try {
    const bytes = Buffer.alloc(16);
    assert(readSync(fd, bytes, 0, bytes.length, 0) === 16 && !bytes.equals(HEADER), "Unexpected plaintext or truncated SQLite header.");
  } finally { closeSync(fd); }
}
