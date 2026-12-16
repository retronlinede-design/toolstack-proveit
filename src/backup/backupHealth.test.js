import test from "node:test";
import assert from "node:assert/strict";
import { canWriteRescueSnapshot, getFullBackupBlockReason, normalizeFullBackupMeta } from "./backupHealth.js";

test("empty live database cannot be backed up as a successful full case backup", () => {
  assert.match(getFullBackupBlockReason([], { available: true, caseCount: 10 }), /Rescue Snapshot exists/);
  assert.match(getFullBackupBlockReason([], null), /no saved cases/);
  assert.match(getFullBackupBlockReason(null, null), /could not read/);
  assert.equal(getFullBackupBlockReason([{ id: "case" }], null), "");
});

test("historic empty backup metadata is never marked complete", () => {
  const historical = { exportType: "FULL_BACKUP_ALL", caseCount: 0, complete: true, binaryData: { complete: true } };
  assert.deepEqual(normalizeFullBackupMeta(historical), { ...historical, complete: false, empty: true });
  assert.equal(historical.complete, true);
  assert.equal(normalizeFullBackupMeta({ ...historical, caseCount: 10 }).complete, true);
  assert.equal(normalizeFullBackupMeta(null), null);
});

test("rescue updates use the persisted case count, not stale UI state", () => {
  const previous = { available: true, caseCount: 2, imageCount: 81 };
  const cases = [{ id: "a" }, { id: "b" }];
  assert.equal(canWriteRescueSnapshot(cases, 0, previous, 0), false);
  assert.equal(canWriteRescueSnapshot(cases, 1, previous, 10), false);
  assert.equal(canWriteRescueSnapshot(cases, 2, previous, 0), false);
  assert.equal(canWriteRescueSnapshot(cases, 2, previous, 81), true);
  assert.equal(canWriteRescueSnapshot([{ id: "a" }], 1, null, 0), true);
});
