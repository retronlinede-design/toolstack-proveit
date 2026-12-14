import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { openDB, deleteDB } from "idb";
import { normalizeCase } from "../domain/caseDomain.js";
import { saveCaseToDb, CaseRevisionConflictError } from "../storage.js";
import { buildFullBackupCase, restoreFullBackupCase } from "../backup/fullBackup.js";
import { buildAiWorkspaceCurrentCase } from "../export/aiWorkspace.js";
import { ingestGptDelta, prepareGptDeltaPayloadForSelectedCase } from "./gptDelta.js";

const timestamp = "2026-01-01T12:00:00.000Z";
const source = () => normalizeCase({ id: "synthetic-integrity-case", name: "Synthetic integrity fixture", revision: 17, createdAt: timestamp, updatedAt: timestamp, incidents: [{ id: "inc-a", title: "Recorded incident", date: "2026-01-01", eventDate: "2026-01-01", createdAt: timestamp, updatedAt: timestamp }], strategy: [{ id: "strategy-a", title: "Original", date: "2026-01-01", createdAt: timestamp, updatedAt: timestamp }], watchItems: [] });
function delta(contractVersion, operations, baseRevision = 17) { return { app: "proveit", contractVersion, target: { caseId: "synthetic-integrity-case", baseRevision }, operations }; }
const createIncident = (fields) => delta("gpt-delta-2.0", { create: { incidents: [{ title: "New verified incident", tempId: "tmp-1", ...fields }] } });
const cases = [
  delta("gpt-delta-1.0", { patch: { actionSummary: { currentFocus: "New focus" } } }),
  createIncident({ date: "2026-02-28" }),
  delta("gpt-delta-3.0", { patch: { strategy: [{ id: "strategy-a", patch: { title: "Revised" } }] } }),
];

test("RST-001: every GPT delta version requires an exact case ID and current numeric source revision", () => {
  for (const good of cases) {
    assert.equal(ingestGptDelta(source(), good).ok, true, good.contractVersion);
    for (const bad of [1, 18, "17", 0, null, 17.1, undefined]) {
      const input = source(); const before = structuredClone(input);
      const result = ingestGptDelta(input, { ...good, target: { ...good.target, baseRevision: bad } });
      assert.equal(result.ok, false, `${good.contractVersion} ${bad}`);
      assert.match(result.reason, /revision/i);
      assert.deepEqual(input, before);
    }
    for (const id of ["AUTO", "", "other-case", undefined]) {
      const payload = prepareGptDeltaPayloadForSelectedCase({ ...good, target: { ...good.target, caseId: id } }, source().id);
      assert.equal(ingestGptDelta(source(), payload).ok, false);
    }
  }
});

test("RST-002: unknown, invalid and contradictory incident dates fail atomically before any create", () => {
  for (const fields of [{}, { date: "" }, { date: "2026-02-30" }, { date: "2026-02" }, { date: "2026-01-01", eventDate: "2026-01-02" }, { eventDate: null }]) {
    const input = source(); const before = structuredClone(input);
    const result = ingestGptDelta(input, createIncident(fields));
    assert.equal(result.ok, false, JSON.stringify(fields)); assert.match(result.reason, /date/i); assert.deepEqual(input, before);
  }
  for (const fields of [{ date: "2024-02-29" }, { eventDate: "2026-02-28" }, { date: "2026-02-28", eventDate: "2026-02-28" }]) {
    const result = ingestGptDelta(source(), createIncident(fields));
    assert.equal(result.ok, true, result.reason);
    const record = result.case.incidents.find((entry) => entry.title === "New verified incident");
    assert.equal(record.date, fields.date || fields.eventDate); assert.equal(record.eventDate, record.date);
  }
});

test("RST-002: incident patch may not erase or contradict a known date; a verified correction synchronizes both fields", () => {
  const patch = (fields) => delta("gpt-delta-2.0", { patch: { incidents: [{ id: "inc-a", patch: fields }] } });
  for (const fields of [{ date: "" }, { eventDate: "2026-02-30" }, { date: "2026-01-01", eventDate: "2026-01-02" }]) assert.equal(ingestGptDelta(source(), patch(fields)).ok, false);
  const good = ingestGptDelta(source(), patch({ eventDate: "2026-01-02" }));
  assert.equal(good.ok, true, good.reason); assert.equal(good.case.incidents[0].date, "2026-01-02"); assert.equal(good.case.incidents[0].eventDate, "2026-01-02");
});

test("RST-003: preview candidate consumes its source revision; original case remains untouched and full backup retains the receipt", async () => {
  const input = source(); const before = structuredClone(input);
  const payload = createIncident({ date: "2026-02-28" });
  const result = ingestGptDelta(input, payload);
  assert.equal(result.ok, true, result.reason); assert.deepEqual(input, before);
  assert.equal(result.case.incidents.length, input.incidents.length + 1);
  for (const candidate of [result.case, normalizeCase(result.case), normalizeCase(await restoreFullBackupCase(await buildFullBackupCase(result.case)))]) {
    const replay = ingestGptDelta(candidate, payload);
    assert.equal(replay.ok, false); assert.match(replay.reason, /already been applied or prepared/);
  }
});

test("RST-003: committed GPT delta rejects replay after reload; two previews cannot overwrite each other", async () => {
  const dbName = "proveit-gpt-integrity-test";
  const db = await openDB(dbName, 1, { upgrade(database) { database.createObjectStore("cases", { keyPath: "id" }); database.createObjectStore("images", { keyPath: "id" }); } });
  try {
    const input = source(); await saveCaseToDb(db, input);
    const snapshot = buildAiWorkspaceCurrentCase(input);
    assert.equal(snapshot.baseRevision, 17);
    const payload = createIncident({ date: "2026-02-28" });
    const first = ingestGptDelta(input, payload); const second = ingestGptDelta(input, payload);
    assert.equal(first.ok, true); assert.equal(second.ok, true); // multiple previews are harmless until one commits
    await saveCaseToDb(db, first.case);
    await assert.rejects(saveCaseToDb(db, second.case), CaseRevisionConflictError);
    const saved = normalizeCase(await db.get("cases", input.id));
    assert.equal(saved.revision, 18); assert.equal(saved.incidents.length, input.incidents.length + 1);
    assert.equal(ingestGptDelta(saved, payload).ok, false);
    const fresh = delta("gpt-delta-1.0", { patch: { actionSummary: { currentFocus: "New reviewed focus" } } }, saved.revision);
    const next = ingestGptDelta(saved, fresh); assert.equal(next.ok, true, next.reason);
    await saveCaseToDb(db, next.case);
    assert.equal((await db.get("cases", input.id)).revision, 19);
  } finally { db.close(); await deleteDB(dbName); }
});
