import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";
import { openDB, deleteDB } from "idb";
import { buildCaseUpdateContext, copyCaseUpdateContext } from "./caseUpdateContext.js";
import { normalizeCase } from "../domain/caseDomain.js";
import { normalizeCaseIssues } from "../domain/issueDomain.js";
import { ingestGptDelta } from "../gpt/gptDelta.js";
import { saveCaseToDb } from "../storage.js";

const issue = { id: "issue_demo", reference: "ISS-001", name: "Example issue" };
const party = { id: "party-demo", displayName: "Example party", contact: { email: "PRIVATE_CONTACT_MARKER" }, notes: "PRIVATE_PARTY_MARKER", roles: ["witness"] };
const timestamp = "2026-01-01T12:00:00.000Z";
const fixture = () => ({
  id: "synthetic-case", name: "Example case", revision: 8, updatedAt: timestamp,
  privacyLock: { passwordHash: "PRIVATE_LOCK_MARKER" }, notes: "PRIVATE_CASE_MARKER",
  issues: [{ ...issue, description: "PRIVATE_ISSUE_MARKER" }],
  parties: [party],
  incidents: [
    { id: "incident-a", title: "Recorded issue", date: "2026-01-01", eventDate: "2026-01-01", updatedAt: timestamp, sequenceGroupId: issue.id, sequenceGroup: issue.name, linkedEvidenceIds: ["evidence-a"], linkedPartyIds: [party.id], linkedIncidentRefs: [{ incidentId: "incident-b", type: "RELATED_TO" }], description: "PRIVATE_DESCRIPTION_MARKER" },
    { id: "incident-b", title: "Other issue", date: "2026-01-02" },
  ],
  evidence: [{ id: "evidence-a", title: "Source message", date: "2026-01-02", capturedAt: "2026-01-03", linkedIncidentIds: ["incident-a"], attachments: [{ id: "file-a", dataUrl: "PRIVATE_BINARY_MARKER", filename: "PRIVATE_FILE_MARKER" }] }],
  documents: [{ id: "document-a", title: "Source document", documentDate: "2026-01-03", basedOnEvidenceIds: ["evidence-a"], textContent: "PRIVATE_DOCUMENT_MARKER" }],
  ledger: [{ id: "ledger-a", label: "Tracked item", linkedRecordIds: ["document-a"], paidAmount: 123.45 }],
  tasks: [{ id: "task-a", title: "Follow up" }],
  strategy: [{ id: "strategy-a", title: "Plan", goalIds: ["goal-a"] }],
  watchItems: [{ id: "watch-a", title: "Developing concern", observations: [{ text: "PRIVATE_OBSERVATION_MARKER" }] }],
  goals: [{ id: "goal-a", title: "Goal", issueIds: [issue.id] }],
});

test("case update context is a complete identity/link index at the exact saved revision, not an import", () => {
  const input = fixture();
  const before = structuredClone(input);
  const context = buildCaseUpdateContext(input, { exportedAt: timestamp });
  assert.equal(context.exportType, "CASE_UPDATE_CONTEXT");
  assert.equal(context.contractVersion, "case-update-context-1.0");
  assert.equal(context.importable, false);
  assert.equal(context.indexOnly, true);
  assert.equal(context.caseId, input.id);
  assert.equal(context.baseRevision, input.revision);
  assert.equal(context.exportedAt, timestamp);
  assert.deepEqual(context.issues, [issue]);
  assert.deepEqual(context.parties[0].roles, ["witness"]);
  assert.equal(context.parties[0].displayName, "Example party");
  for (const [key, items] of Object.entries(context.records)) {
    assert.equal(context.counts[key], input[key].length);
    assert.deepEqual(items.map((item) => item.id), input[key].map((item) => item.id));
  }
  const incident = context.records.incidents[0];
  assert.equal(incident.eventDate, "2026-01-01");
  assert.equal(incident.sequenceGroupId, issue.id);
  assert.deepEqual(incident.linkedEvidenceIds, ["evidence-a"]);
  assert.deepEqual(incident.linkedPartyIds, [party.id]);
  assert.deepEqual(incident.linkedIncidentRefs, [{ incidentId: "incident-b", type: "RELATED_TO" }]);
  assert.deepEqual(context.records.evidence[0].linkedIncidentIds, ["incident-a"]);
  assert.equal(context.records.evidence[0].capturedAt, "2026-01-03");
  assert.equal(context.records.ledger[0].title, "Tracked item");
  assert.deepEqual(input, before);
  const serialized = JSON.stringify(context);
  assert.doesNotMatch(serialized, /PRIVATE_|dataUrl|passwordHash|attachments|"paidAmount"/);
  assert.match(context.usage, /CURRENT_CASE\.json/);
});

test("invalid saved revisions and missing or duplicate record IDs fail closed", () => {
  for (const revision of [0, -1, 8.5, "8", null, undefined]) {
    assert.throws(() => buildCaseUpdateContext({ ...fixture(), revision }), /valid saved case ID and revision/);
  }
  assert.throws(() => buildCaseUpdateContext({ ...fixture(), id: "" }), /valid saved case ID and revision/);
  assert.throws(() => buildCaseUpdateContext({ ...fixture(), incidents: [{ id: "a" }, { id: "a" }] }), /missing or duplicate ID/);
  assert.throws(() => buildCaseUpdateContext({ ...fixture(), evidence: [{}] }), /missing or duplicate ID/);
  assert.throws(() => buildCaseUpdateContext({ ...fixture(), documents: {} }), /invalid documents collection/);
});

test("clipboard receives the live compact JSON exactly once and does not claim success on rejection", async () => {
  const input = fixture();
  const calls = [];
  const context = await copyCaseUpdateContext(input, { writeText: async (value) => calls.push(value) });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0]), context);
  await assert.rejects(copyCaseUpdateContext(input, { writeText: async () => { throw new Error("denied"); } }), /denied/);
  await assert.rejects(copyCaseUpdateContext(input, {}), /Clipboard access/);
  assert.equal(input.revision, 8);
});

test("after a saved incident, copied context exposes its actual ID and revision for the next linked evidence import", async () => {
  const dbName = "case-update-context-clipboard-test";
  const db = await openDB(dbName, 1, { upgrade(database) { database.createObjectStore("cases", { keyPath: "id" }); database.createObjectStore("images", { keyPath: "id" }); } });
  try {
    const base = normalizeCaseIssues(normalizeCase({ id: "synthetic-case", name: "Example case", revision: 8, issues: [issue] })).caseData;
    await saveCaseToDb(db, base);
    const context = buildCaseUpdateContext(await db.get("cases", base.id));
    const first = { app: "proveit", contractVersion: "gpt-delta-2.0", target: { caseId: context.caseId, baseRevision: context.baseRevision },
      operations: { create: { incidents: [{ title: "New synthetic incident", date: "2026-01-05", sequenceGroup: issue.name }] } } };
    const incidentResult = ingestGptDelta(base, first);
    assert.equal(incidentResult.ok, true, incidentResult.reason);
    await saveCaseToDb(db, normalizeCaseIssues(incidentResult.case).caseData);
    const saved = await db.get("cases", base.id);
    const nextContext = buildCaseUpdateContext(saved);
    assert.equal(nextContext.baseRevision, 9);
    const newIncident = nextContext.records.incidents.find((record) => record.title === "New synthetic incident");
    assert.equal(newIncident.id, incidentResult.createdRecords[0].id);
    assert.equal(newIncident.sequenceGroupId, issue.id);
    assert.equal(ingestGptDelta(saved, first).ok, false);
    const second = { app: "proveit", contractVersion: "gpt-delta-2.0", target: { caseId: nextContext.caseId, baseRevision: nextContext.baseRevision },
      operations: { create: { evidence: [{ title: "New synthetic evidence", date: "2026-01-06", sequenceGroup: issue.name, linkedIncidentIds: [newIncident.id] }] } } };
    const result = ingestGptDelta(saved, second);
    assert.equal(result.ok, true, result.reason);
    assert.deepEqual(result.case.evidence[0].linkedIncidentIds, [newIncident.id]);
    assert.deepEqual(result.case.incidents[0].linkedEvidenceIds, [result.case.evidence[0].id]);
  } finally { db.close(); await deleteDB(dbName); }
});
