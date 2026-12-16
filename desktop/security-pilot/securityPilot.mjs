// Isolated STORAGE-05A proof only. No live data, user inputs, or production vaults.
// Do not load this native SQLite library into the same process as node:sqlite.
import Database from "better-sqlite3-multiple-ciphers";
import { Encrypter, Decrypter, generateIdentity, identityToRecipient } from "age-encryption";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, copyFileSync,
  openSync, closeSync, fsyncSync, statSync, renameSync, rmSync, readdirSync, constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const KEY_FORMAT = "PROVEIT-SYNTHETIC-KEY-v1";
const APP_ID = 0x50565335; // deliberately different from production or STORAGE-03
const SCHEMA = 1;
const HEADER = Buffer.from("SQLite format 3\0");
const MARKER = "PROVEIT-SYNTHETIC-SECRET-MARKER-05A";
const DB_FILE = "vault.sqlite";
const PASSWORD_FILE = "password-key.age";
const RECOVERY_FILE = "recovery-key.age";
const COMPLETION_FILE = "complete.json";
const keyFormat = /^[0-9a-f]{64}$/;
const uuidFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = value => createHash("sha256").update(value).digest("hex");
export class SecurityPilotAssertionError extends Error {
  constructor(message) { super(message); this.name = "SecurityPilotAssertionError"; }
}
const assert = (condition, message) => { if (!condition) throw new SecurityPilotAssertionError(message); };
const newKey = () => randomBytes(32).toString("hex");
const contains = (bytes, value) => bytes.includes(Buffer.from(value));

function privateDirectory(parent, name) {
  const path = join(parent, name);
  mkdirSync(path, { mode: 0o700 });
  return path;
}
function flush(path) {
  const fd = openSync(path, "r+"); // required by Windows FlushFileBuffers, no truncation
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function writeExclusive(path, bytes) {
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
  flush(path);
}
function requireEncrypted(path, forbidden = [MARKER]) {
  const bytes = readFileSync(path);
  assert(bytes.length >= 16 && !bytes.subarray(0, 16).equals(HEADER), "Unexpected plaintext SQLite header.");
  for (const value of forbidden) assert(!contains(bytes, value), "Plaintext marker or key appeared in an on-disk file.");
}
function validateKeyPayload(value) {
  assert(value && value.format === KEY_FORMAT && uuidFormat.test(value.vaultId) && keyFormat.test(value.databaseKey), "Invalid synthetic key envelope.");
  assert(Object.keys(value).sort().join(",") === "databaseKey,format,vaultId", "Unexpected synthetic key fields.");
  return value;
}

// Use two independent interoperable age files. The recovery identity is never
// stored alongside the backup; only its public recipient is used to wrap the key.
async function createKeyEnvelopes(payload, password, recoveryRecipient) {
  validateKeyPayload(payload);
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

async function unlockEnvelope(file, { password, recoveryIdentity }) {
  // Internally generated inputs only. Bound envelope size before parsing.
  assert(statSync(file).size <= 64 * 1024, "Key envelope exceeds synthetic limit.");
  assert((typeof password === "string") !== (typeof recoveryIdentity === "string"), "Select exactly one unlock path.");
  const decrypter = new Decrypter();
  if (typeof password === "string") decrypter.addPassphrase(password);
  else decrypter.addIdentity(recoveryIdentity);
  return validateKeyPayload(JSON.parse(await decrypter.decrypt(readFileSync(file), "text")));
}

function configureKey(db, key) {
  assert(keyFormat.test(key), "Invalid database key.");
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

function openEncrypted(path, payload, { create = false, writable = false } = {}) {
  const { databaseKey, vaultId } = validateKeyPayload(payload);
  if (create) {
    // Refuse to open an existing file in create mode.
    closeSync(openSync(path, "wx", 0o600));
  } else {
    assert(existsSync(path), "Expected encrypted database is missing.");
    requireEncrypted(path, [MARKER, databaseKey]);
  }
  const db = new Database(path, { readonly: !create && !writable, fileMustExist: true, timeout: 5000 });
  try {
    configureKey(db, databaseKey);
    if (create) {
      // Encryption is keyed before the first schema or case write.
      assert(db.pragma("journal_mode=WAL", { simple: true }) === "wal", "WAL unavailable.");
      db.pragma("synchronous=FULL");
      db.pragma("wal_autocheckpoint=0");
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE vault (singleton INTEGER PRIMARY KEY CHECK(singleton=1), vault_id TEXT NOT NULL, metadata TEXT NOT NULL);
        CREATE TABLE cases (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL, payload_hash TEXT NOT NULL);
        CREATE TABLE originals (id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), bytes BLOB NOT NULL, digest TEXT NOT NULL);
        PRAGMA application_id=${APP_ID};
        PRAGMA user_version=${SCHEMA};`);
      try {
        db.prepare("INSERT INTO vault VALUES (1,?,?)").run(vaultId, JSON.stringify({ folder: MARKER + "-folder" }));
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    }
    assert(db.pragma("application_id", { simple: true }) === APP_ID && db.pragma("user_version", { simple: true }) === SCHEMA, "Not a STORAGE-05A encrypted synthetic vault.");
    const storedId = db.prepare("SELECT vault_id FROM vault WHERE singleton=1").get()?.vault_id;
    assert(storedId === vaultId, "Envelope and vault identity do not match.");
    if (writable) {
      assert(db.pragma("journal_mode=WAL", { simple: true }) === "wal", "WAL unavailable.");
      db.pragma("synchronous=FULL");
      db.pragma("wal_autocheckpoint=0");
    }
    return db;
  } catch (error) { db.close(); throw error; }
}

function appendFixture(db, n, size) {
  // Both the record and binary original are stored inside the encrypted DB.
  const text = Buffer.from(MARKER + "-original-" + n);
  const binary = Buffer.alloc(Math.max(size, text.length), n % 251);
  text.copy(binary);
  db.transaction(() => {
    const current = db.prepare("SELECT revision,payload FROM cases WHERE id='synthetic-case'").get();
    const item = current ? JSON.parse(current.payload) : { id: "synthetic-case", name: MARKER + "-case", incidents: [] };
    const imageId = "synthetic-original-" + n;
    item.incidents.push({ id: "synthetic-incident-" + n, title: MARKER + "-incident-" + n, imageId });
    item.revision = (current?.revision || 0) + 1;
    const serialized = JSON.stringify(item);
    db.prepare(`INSERT INTO cases VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload,payload_hash=excluded.payload_hash`)
      .run(item.id, item.revision, serialized, digest(serialized));
    db.prepare("INSERT INTO originals VALUES(?,?,?,?)").run(imageId, item.id, binary, digest(binary));
  }).immediate();
}

function describe(db) {
  assert(db.pragma("integrity_check", { simple: true }) === "ok", "Encrypted database integrity check failed.");
  assert(db.pragma("foreign_key_check").length === 0, "Broken original reference.");
  const cases = db.prepare("SELECT id,revision,payload,payload_hash FROM cases ORDER BY id").all().map(row => {
    assert(digest(row.payload) === row.payload_hash, "Case checksum mismatch.");
    const payload = JSON.parse(row.payload);
    assert(payload.id === row.id && payload.revision === row.revision, "Case identity mismatch.");
    return payload;
  });
  const originals = [];
  for (const row of db.prepare("SELECT id,case_id,bytes,digest FROM originals ORDER BY id").iterate()) {
    assert(digest(row.bytes) === row.digest, "Original checksum mismatch.");
    originals.push({ id: row.id, caseId: row.case_id, bytes: row.bytes.length, sha256: row.digest });
  }
  const refs = cases.flatMap(item => item.incidents.map(record => [item.id, record.imageId]));
  assert(refs.length === originals.length && refs.every(([caseId, id]) => originals.some(row => row.caseId === caseId && row.id === id)), "Original count or identity mismatch.");
  const metadata = db.prepare("SELECT vault_id,metadata FROM vault").get();
  return { cases, originals, metadata };
}

function snapshotFile(db, outputPath, keyPayload) {
  // For the pinned SQLite3MC build, VACUUM INTO a bound, ordinary path inherits
  // the keyed connection's active cipher. Never use .backup() or a plaintext
  // intermediary. Validate the output independently before publishing it.
  assert(!existsSync(outputPath), "Checkpoint destination already exists.");
  db.prepare("VACUUM INTO ?").run(outputPath);
  requireEncrypted(outputPath, [MARKER, keyPayload.databaseKey]);
  const copy = openEncrypted(outputPath, keyPayload);
  let snapshot;
  try { snapshot = describe(copy); } finally { copy.close(); }
  flush(outputPath);
  return snapshot;
}

function packCheckpoint(db, parent, keyPayload, envelopes) {
  const id = randomUUID();
  const staging = privateDirectory(parent, "pending-" + id);
  const destination = join(parent, "generation-" + id);
  try {
    const before = describe(db);
    const copied = snapshotFile(db, join(staging, DB_FILE), keyPayload);
    assert(isDeepStrictEqual(copied, before), "Encrypted checkpoint differs from source.");
    writeExclusive(join(staging, PASSWORD_FILE), envelopes.password);
    writeExclusive(join(staging, RECOVERY_FILE), envelopes.recovery);
    const files = Object.fromEntries([DB_FILE, PASSWORD_FILE, RECOVERY_FILE].map(name => {
      const file = join(staging, name);
      return [name, { size: statSync(file).size, sha256: digest(readFileSync(file)) }];
    }));
    // A ciphertext manifest checks accidental copy damage; cryptographic
    // authentication is independently enforced by age and SQLite3MC.
    writeExclusive(join(staging, COMPLETION_FILE), JSON.stringify({ format: "PROVEIT-SYNTHETIC-CHECKPOINT-v1", files }));
    assert(!existsSync(destination), "Checkpoint generation already exists.");
    renameSync(staging, destination);
    return { destination, snapshot: copied, databaseBytes: files[DB_FILE].size };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function copyBundle(source, target) {
  for (const filename of [DB_FILE, PASSWORD_FILE, RECOVERY_FILE, COMPLETION_FILE]) {
    const from = join(source, filename);
    copyFileSync(from, join(target, filename), constants.COPYFILE_EXCL);
  }
  verifyBundle(target);
}
function verifyBundle(directory) {
  const manifest = JSON.parse(readFileSync(join(directory, COMPLETION_FILE), "utf8"));
  assert(manifest.format === "PROVEIT-SYNTHETIC-CHECKPOINT-v1", "Incomplete checkpoint manifest.");
  for (const file of [DB_FILE, PASSWORD_FILE, RECOVERY_FILE]) {
    const path = join(directory, file);
    const row = manifest.files[file];
    assert(row && statSync(path).size === row.size && digest(readFileSync(path)) === row.sha256, "Checkpoint file integrity mismatch.");
  }
}

function rejectsDatabaseRead(path, key) {
  const before = digest(readFileSync(path));
  let db;
  let rejected = false;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    if (key !== undefined) configureKey(db, key);
    db.prepare("SELECT payload FROM cases").get();
  } catch (error) {
    // Only expected database-read failures qualify, not missing native deps
    // or an unrelated application error.
    rejected = /SQLITE_(NOTADB|CORRUPT|IOERR)/.test(error?.code || "");
  } finally { db?.close(); }
  assert(rejected && before === digest(readFileSync(path)), "Database accessible without the correct key or changed by failed read.");
}
async function mustReject(operation, message) {
  let failed = false;
  try { await operation(); } catch { failed = true; }
  assert(failed, message);
}

// PUBLIC ENTRY: no caller-supplied paths, credentials, data or case IDs.
// All secrets are synthetic, generated during this run and intentionally not exported.
export async function runSecurityPilot({ scale = false, onProgress = () => {} } = {}) {
  const payload = { format: KEY_FORMAT, vaultId: randomUUID(), databaseKey: newKey() };
  const password = newKey();
  const recoveryIdentity = await generateIdentity();
  const recoveryRecipient = await identityToRecipient(recoveryIdentity);
  const wrongIdentity = await generateIdentity();
  const root = mkdtempSync(join(tmpdir(), "proveit-security-synthetic-"));
  const passes = [];
  const pass = label => { passes.push(label); onProgress(label); };
  let db;
  try {
    const active = privateDirectory(root, "active");
    const generations = privateDirectory(root, "checkpoints");
    const path = join(active, DB_FILE);
    const envelopes = await createKeyEnvelopes(payload, password, recoveryRecipient);
    writeExclusive(join(active, PASSWORD_FILE), envelopes.password);
    writeExclusive(join(active, RECOVERY_FILE), envelopes.recovery);
    const passwordUnlocked = await unlockEnvelope(join(active, PASSWORD_FILE), { password });
    assert(isDeepStrictEqual(passwordUnlocked, payload), "Password key recovery mismatch.");
    await mustReject(() => unlockEnvelope(join(active, PASSWORD_FILE), { password: newKey() }), "Wrong password was accepted.");
    await mustReject(() => unlockEnvelope(join(active, RECOVERY_FILE), { recoveryIdentity: wrongIdentity }), "Wrong recovery identity was accepted.");
    const damagedEnvelope = Buffer.from(envelopes.recovery);
    damagedEnvelope[damagedEnvelope.length - 1] ^= 0x01;
    const damagedKeyPath = join(root, "damaged-key.age");
    writeExclusive(damagedKeyPath, damagedEnvelope);
    await mustReject(() => unlockEnvelope(damagedKeyPath, { recoveryIdentity }), "Tampered recovery envelope was accepted.");
    pass("Password unlock, wrong password, wrong recovery key and damaged key envelope");
    db = openEncrypted(path, payload, { create: true, writable: true });
    const firstCount = scale ? 81 : 1;
    const size = scale ? 1_500_000 : 128;
    for (let i = 1; i <= firstCount; i++) appendFixture(db, i, size);
    const before = describe(db);
    assert(before.originals.length === firstCount, "Generated original count differs.");
    const wal = path + "-wal";
    assert(existsSync(wal) && statSync(wal).size > 32, "Expected active WAL not present.");
    for (const name of readdirSync(active).filter(name => [DB_FILE, DB_FILE + "-wal", DB_FILE + "-shm"].includes(name))) {
      const file = join(active, name);
      if (name === DB_FILE) requireEncrypted(file, [MARKER, payload.databaseKey, password, recoveryIdentity]);
      else {
        const bytes = readFileSync(file);
        for (const secret of [MARKER, payload.databaseKey, password, recoveryIdentity]) assert(!contains(bytes, secret), "Plaintext marker appeared in a sidecar.");
      }
    }
    pass("Encrypted database and active WAL contain no generated plaintext markers");
    db.close(); db = undefined;
    rejectsDatabaseRead(path);
    rejectsDatabaseRead(path, newKey());
    await mustReject(async () => { const unexpected = openEncrypted(path, { ...payload, vaultId: randomUUID() }); unexpected.close(); }, "Mismatched vault identity was accepted.");
    pass("Database rejects no-key and wrong-key reads without modifying ciphertext");
    db = openEncrypted(path, passwordUnlocked, { writable: true });
    assert(isDeepStrictEqual(describe(db), before), "Password-unlocked database differs after reopen.");
    pass("Password-unlocked database reopened with intact original hashes");
    const first = packCheckpoint(db, generations, payload, envelopes);
    rejectsDatabaseRead(join(first.destination, DB_FILE));
    rejectsDatabaseRead(join(first.destination, DB_FILE), newKey());
    pass("Encrypted checkpoint verified, no plaintext backup intermediate");
    appendFixture(db, firstCount + 1, size);
    const newer = describe(db);
    const portable = privateDirectory(root, "replacement-computer");
    copyBundle(first.destination, portable);
    const recovered = await unlockEnvelope(join(portable, RECOVERY_FILE), { recoveryIdentity });
    assert(isDeepStrictEqual(recovered, payload), "Recovery key did not recover expected vault identity.");
    const separate = openEncrypted(join(portable, DB_FILE), recovered);
    try { assert(isDeepStrictEqual(describe(separate), before), "Independent recovery does not match checkpoint."); }
    finally { separate.close(); }
    const passwordPortable = await unlockEnvelope(join(portable, PASSWORD_FILE), { password });
    const passwordCopy = openEncrypted(join(portable, DB_FILE), passwordPortable);
    try { assert(isDeepStrictEqual(describe(passwordCopy), before), "Portable password restore differs."); }
    finally { passwordCopy.close(); }
    assert(isDeepStrictEqual(describe(db), newer), "Separate restore replaced or changed active data.");
    pass("Portable backup unlocks by password or recovery key; newer active revision preserved");
    const corrupted = join(root, "corrupted.sqlite");
    copyFileSync(join(first.destination, DB_FILE), corrupted, constants.COPYFILE_EXCL);
    const damage = readFileSync(corrupted);
    // Flip authenticated data on a page. This models ciphertext corruption, not
    // independent proof of resistance to every tampering or rollback attack.
    damage[Math.floor(damage.length / 2)] ^= 0x20;
    writeFileSync(corrupted, damage);
    await mustReject(async () => {
      const corruptedDb = openEncrypted(corrupted, payload);
      try { describe(corruptedDb); } finally { corruptedDb.close(); }
    }, "Damaged encrypted database was accepted.");
    assert(isDeepStrictEqual(describe(db), newer), "Corruption check modified active data.");
    pass("Corrupted encrypted checkpoint rejected");
    // All persistent key files are encrypted age envelopes. No password, recovery secret
    // or database key is written in plaintext by this program.
    for (const directory of [active, first.destination, portable]) {
      for (const filename of [PASSWORD_FILE, RECOVERY_FILE]) {
        const bytes = readFileSync(join(directory, filename));
        assert(bytes.subarray(0, 24).toString().startsWith("age-encryption.org/v1"), "Key envelope is not age format.");
        for (const secret of [password, recoveryIdentity, payload.databaseKey, MARKER]) assert(!contains(bytes, secret), "Plaintext secret found in key envelope.");
      }
    }
    pass("No raw database key, password or recovery identity in stored key envelopes");
    return { passed: true, syntheticOnly: true, cipher: "chacha20-poly1305 (SQLite3MC native)", caseCount: newer.cases.length,
      originalCount: newer.originals.length, activeRevision: newer.cases[0].revision,
      checkpointRevision: before.cases[0].revision, checkpointBytes: first.databaseBytes, tests: passes };
  } finally {
    db?.close();
    // Generated fixture directories only. No real data, actual secrets, or
    // persistent backup paths ever enter this proof.
    rmSync(root, { recursive: true, force: true });
  }
}
