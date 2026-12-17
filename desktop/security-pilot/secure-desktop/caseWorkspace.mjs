// Fixed synthetic fixture and a narrow revision-guarded write boundary.
import { randomUUID, createHash } from "node:crypto";
export const CASE_ID = "generated-06a-case";
export const RECORD_ID = "generated-06b-incident";
export const IMAGE_ID = "generated-06b-original";
export const TITLES = Object.freeze(["Generated delivery incident", "Generated delivery incident — reviewed"]);
const DATE = "2026-01-15";
const EVIDENCE_ID = "generated-06b-evidence";
const ATTACHMENT = { id: "generated-06b-attachment", name: "generated-observation.txt", type: "text/plain", storage: { type: "indexeddb", imageId: IMAGE_ID } };
const ORIGINAL = Buffer.from("PROVEIT-06B-GENERATED-ORIGINAL\nGenerated observation for the encrypted case workspace test.\n");
const fail = code => { throw Object.assign(new Error(code), { code }); };
export const CASE_ACTIONS = Object.freeze({ prepare: 0, snapshot: 0, original: 1, edit: 1 });
export function validateCaseArgs(action, args) {
  if (!Object.hasOwn(CASE_ACTIONS, action) || args.length !== CASE_ACTIONS[action]) fail("INVALID_REQUEST");
  if (action === "original" && args[0] !== IMAGE_ID) fail("INVALID_REQUEST");
  if (action === "edit") {
    const p = args[0];
    if (!p || typeof p !== "object" || Array.isArray(p) || Object.keys(p).sort().join(",") !== "baseRevision,recordId,title" ||
        p.recordId !== RECORD_ID || !Number.isSafeInteger(p.baseRevision) || p.baseRevision < 1 || !TITLES.includes(p.title)) fail("INVALID_REQUEST");
  }
}
async function readCase(vault) {
  const cases = await vault.repository.getAllCases();
  if (cases.length > 1 || cases.some(c => c.id !== CASE_ID)) fail("INVALID_WORKSPACE");
  return cases[0];
}
function ensureFixture(item) {
  if (!item || item.incidents?.filter(x => x.id === RECORD_ID).length !== 1 || !item.evidence?.some(x => x.id === EVIDENCE_ID)) fail("FIXTURE_MISSING");
}
async function snapshot(vault) {
  const item = await readCase(vault);
  ensureFixture(item);
  const verification = vault.verify();
  // Only the generated case is readable. No vault paths, credentials or other workspace data.
  return { syntheticOnly: true, case: item, verified: verification.verified, originalCount: verification.imageCount,
    missingReferences: verification.currentMissingReferences, revision: item.revision };
}
export async function executeCaseAction(vault, action, ...args) {
  validateCaseArgs(action, args);
  if (action === "prepare") {
    const current = await readCase(vault);
    if (current?.incidents?.some(x => x.id === RECORD_ID)) return snapshot(vault);
    if ((current?.incidents?.length || 0) >= 20) fail("SAMPLE_LIMIT");
    // Preserve all previously generated 06A records; append, never replace.
    const base = current || { id: CASE_ID, name: "Generated secure desktop case" };
    const attachment = { ...ATTACHMENT, size: ORIGINAL.length };
    const common = { date: DATE, eventDate: DATE, createdAt: DATE + "T09:00:00.000Z" };
    const item = { ...base,
      incidents: [...(base.incidents || []), { ...common, id: RECORD_ID, title: TITLES[0], description: "Generated observation recorded for this test.", status: "open", evidenceStatus: "documented", linkedEvidenceIds: [EVIDENCE_ID], attachments: [attachment] }],
      evidence: [...(base.evidence || []), { ...common, id: EVIDENCE_ID, title: "Generated observation file", description: "A generated text original linked to the test incident.", evidenceType: "documented", evidenceRole: "SUPPORTING_EVIDENCE", status: "verified", linkedIncidentIds: [RECORD_ID], attachments: [{ ...attachment, id: "generated-06b-evidence-attachment" }] }],
    };
    await vault.commitWorkspace({ cases: [item], images: [{ id: IMAGE_ID, dataUrl: "data:text/plain;base64," + ORIGINAL.toString("base64") }], commandId: randomUUID() });
    return snapshot(vault);
  }
  if (action === "snapshot") return snapshot(vault);
  const current = await readCase(vault);
  ensureFixture(current);
  if (action === "original") {
    const image = await vault.repository.getImageById(IMAGE_ID);
    const expected = "data:text/plain;base64," + ORIGINAL.toString("base64");
    if (image?.dataUrl !== expected || !current.incidents.find(x => x.id === RECORD_ID)?.attachments?.some(x => x.storage?.imageId === IMAGE_ID)) fail("ORIGINAL_FAILED");
    return { name: ATTACHMENT.name, text: ORIGINAL.toString("utf8"), sha256: createHash("sha256").update(ORIGINAL).digest("hex"), verified: true };
  }
  const { baseRevision, title } = args[0];
  if (current.revision !== baseRevision) fail("STALE_REVISION");
  const item = { ...current, incidents: current.incidents.map(x => x.id === RECORD_ID ? { ...x, title } : x) };
  await vault.repository.saveCase(item, { commandId: randomUUID() });
  const result = await snapshot(vault);
  if (result.case.incidents.find(x => x.id === RECORD_ID).title !== title || result.revision !== item.revision) fail("READBACK_FAILED");
  return result;
}
