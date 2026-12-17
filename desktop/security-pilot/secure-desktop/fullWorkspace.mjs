// STORAGE-07A: one generated encrypted case; real ProveIt record editor intent.
// No authority to create/delete cases, import files, or write raw case JSON.
import { randomUUID, createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { normalizeStoredCase } from "../../../src/domain/caseNormalization.js";
import { upsertRecordInCase } from "../../../src/domain/caseDomain.js";
import { normalizeCaseIssues } from "../../../src/domain/issueDomain.js";
import { collectEmbeddedCaseImageIds } from "../../../src/storage/attachmentInventory.js";
import { validateStoredCaseForNormalization } from "../../../src/backup/importPreflight.js";
import { CASE_ID, executeCaseAction } from "./caseWorkspace.mjs";
const fail = code => { throw Object.assign(new Error(code), { code }); };
const validId = id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const plain = v => v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const fields = new Set("id type title date eventDate createdAt updatedAt description notes attachments files tags linkedRecordIds linkedPartyIds linkedIncidentIds linkedEvidenceIds evidenceStatus linkedIncidentRefs isMilestone importance relevance status usedIn reviewNotes evidenceRole evidenceType sequenceGroup sequenceGroupId strategyType objective rationale desiredOutcome priority reviewDate decisionStatus ownerPartyId assumptions risks nextSteps functionSummary sourceType source capturedAt availability createFollowUpTask followUpTaskTitle edited locations".split(" "));
function bounded(value, depth = 0) {
  if (depth > 10) return false;
  if (typeof value === "string") return value.length <= 16000 && !/^data:[^,]*;base64,/i.test(value);
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return true;
  if (Array.isArray(value)) return value.length <= 100 && value.every(v => bounded(v,depth+1));
  if (!plain(value)) return false;
  return Object.keys(value).length <= 70 && Object.entries(value).every(([k,v]) => !["__proto__","constructor","prototype","dataUrl","backupDataUrl","file","base64","binary"].includes(k) && bounded(v,depth+1));
}
export function validateFullArgs(action, args) {
  if (!["prepare","snapshot","original","record"].includes(action) || args.length !== (["original","record"].includes(action) ? 1 : 0)) fail("INVALID_REQUEST");
  if (action === "original" && !validId(args[0])) fail("INVALID_REQUEST");
  if (action === "record") {
    const p = args[0];
    if (!plain(p) || Object.keys(p).sort().join(",") !== "baseRevision,caseId,input,recordId,recordType" || p.caseId !== CASE_ID ||
        !["incidents","evidence"].includes(p.recordType) || !(p.recordId === null || validId(p.recordId)) || !Number.isSafeInteger(p.baseRevision) || p.baseRevision < 1 ||
        !plain(p.input) || !bounded(p.input) || JSON.stringify(p.input).length > 100000 || Object.keys(p.input).some(k => !fields.has(k))) fail("INVALID_REQUEST");
    if (typeof p.input.title !== "string" || !/^(Generated|Test)\b/i.test(p.input.title.trim()) || p.input.title.trim().length > 200) fail("TEST_TITLE");
    if (p.input.createFollowUpTask || p.input.followUpTaskTitle) fail("INVALID_REQUEST");
  }
}
async function onlyCase(vault) {
  const cases = await vault.repository.getAllCases();
  if (cases.length !== 1 || cases[0].id !== CASE_ID || !validateStoredCaseForNormalization(cases[0]).ok) fail("INVALID_WORKSPACE");
  return cases[0];
}
function ids(item, type) { return (item[type] || []).map(x => x.id).sort(); }
function assertSameOriginals(before, after) {
  if (!equal([...collectEmbeddedCaseImageIds(before)].sort(),[...collectEmbeddedCaseImageIds(after)].sort())) fail("ATTACHMENTS_DISABLED");
}
function requireLinks(input, key, values) {
  if (!Array.isArray(input[key] || []) || (input[key] || []).some(id => !values.has(id))) fail("INVALID_LINK");
}
async function snapshot(vault) {
  const item = await onlyCase(vault);
  const state = vault.readWorkspace();
  // Only test vault data, with image IDs limited to referenced verified originals.
  const images = [];
  for (const id of collectEmbeddedCaseImageIds(item)) {
    const original = await vault.repository.getImageById(id); // native checksum check
    if (!original) continue;
    if (typeof original.dataUrl !== "string" || original.dataUrl.length > 65536 ||
        !/^data:(text\/plain|application\/octet-stream);base64,/.test(original.dataUrl) ||
        !Buffer.from(original.dataUrl.split(",")[1],"base64").toString("utf8").startsWith("PROVEIT-06")) fail("ORIGINAL_FAILED");
    // Real case diagnostics require actual payload, not a fake present flag.
    images.push({id,dataUrl:original.dataUrl});
  }
  return { syntheticOnly: true, cases: [item],
    workspace: { folders: state.folders, quickCaptures: state.quickCaptures, sequenceGroupMeta: state.sequenceGroupMeta,
      selectedCaseId: state.selectedCaseId, activeTab: state.activeTab },
    images, diagnostics: await vault.repository.getStorageDiagnostics(), inventory: await vault.repository.readAttachmentInventory() };
}
export async function executeFullAction(vault, action, ...args) {
  validateFullArgs(action,args);
  if (action === "prepare") {
    // Explicit opening of generated test app prepares existing synthetic fixture
    // and canonicalizes legacy 06A/06B records once. No user-data import.
    await executeCaseAction(vault,"prepare");
    const current = await onlyCase(vault);
    const normalized = normalizeStoredCase(current);
    assertSameOriginals(current,normalized);
    for (const field of ["incidents","evidence","documents","strategy","ledger","tasks","parties","watchItems"]) {
      if (!equal(ids(current,field),ids(normalized,field))) fail("INVALID_WORKSPACE");
    }
    if (!equal(current,normalized)) await vault.repository.saveCase(normalized,{commandId:randomUUID()});
    return snapshot(vault);
  }
  if (action === "snapshot") return snapshot(vault);
  const current = await onlyCase(vault);
  if (action === "original") {
    const [id] = args;
    if (!collectEmbeddedCaseImageIds(current).has(id)) fail("INVALID_REQUEST");
    const image = await vault.repository.getImageById(id);
    if (!image || typeof image.dataUrl !== "string" || image.dataUrl.length > 65536 || !/^data:(text\/plain|application\/octet-stream);base64,/.test(image.dataUrl)) fail("ORIGINAL_FAILED");
    const bytes = Buffer.from(image.dataUrl.split(",")[1],"base64");
    if (!bytes.toString("utf8").startsWith("PROVEIT-06")) fail("ORIGINAL_FAILED");
    return {image:{id,dataUrl:image.dataUrl,verified:true,sha256:createHash("sha256").update(bytes).digest("hex")}};
  }
  const { baseRevision, recordId, recordType, input } = args[0];
  if (current.revision !== baseRevision) fail("STALE_REVISION");
  const existing = recordId === null ? null : current[recordType].find(r=>r.id===recordId);
  if (recordId !== null && !existing) fail("INVALID_REQUEST");
  if (input.id && input.id !== recordId) fail("INVALID_REQUEST");
  if (!existing && current[recordType].length >= 20) fail("SAMPLE_LIMIT");
  // No new, removed, replaced or imported originals in this increment.
  const attachments = existing?.attachments || [];
  if (!equal(input.attachments,attachments)) fail("ATTACHMENTS_DISABLED");
  const existingDigital = existing?.availability?.digital?.files || [];
  if (Object.hasOwn(input,"files") && !equal(input.files,recordType === "evidence" ? existingDigital : [])) fail("ATTACHMENTS_DISABLED");
  if (recordType === "evidence" && !equal(input.availability?.digital?.files || [],existingDigital)) fail("ATTACHMENTS_DISABLED");
  requireLinks(input,"linkedIncidentIds",new Set(ids(current,"incidents")));
  requireLinks(input,"linkedEvidenceIds",new Set(ids(current,"evidence")));
  requireLinks(input,"linkedPartyIds",new Set(ids(current,"parties")));
  const recordIds = new Set(["incidents","evidence","documents","ledger","strategy","watchItems"].flatMap(type=>ids(current,type)));
  requireLinks(input,"linkedRecordIds",recordIds);
  if (!Array.isArray(input.linkedIncidentRefs || []) || (input.linkedIncidentRefs || []).some(x=>!plain(x)||!ids(current,"incidents").includes(x.incidentId)||x.incidentId===recordId||!["CAUSES","RELATED_TO"].includes(x.type))) fail("INVALID_LINK");
  const safeInput = structuredClone(input);
  delete safeInput.files;
  safeInput.id = existing?.id || randomUUID();
  // Force immutable stored original references; the actual domain routine
  // owns date normalization, record identity and reciprocal evidence links.
  safeInput.attachments = structuredClone(attachments);
  safeInput.notes = typeof safeInput.notes === "string" ? safeInput.notes : "";
  safeInput.description = typeof safeInput.description === "string" ? safeInput.description : "";
  safeInput.availability = { physical: structuredClone(safeInput.availability?.physical || {hasOriginal:false,location:"",notes:""}),
    digital: { hasDigital: attachments.length > 0, files: structuredClone(attachments) } };
  const changed = upsertRecordInCase(current,recordType,existing?{...existing,...safeInput}:safeInput,existing);
  const issues = normalizeCaseIssues(changed,{sequenceGroupMeta:vault.readWorkspace().sequenceGroupMeta[current.id] || {}});
  if (issues.conflicts.length) fail("INVALID_LINK");
  const candidate = issues.caseData;
  assertSameOriginals(current,candidate);
  const expected = [...ids(current,recordType),...(!existing?[safeInput.id]:[])].sort();
  if (!equal(ids(candidate,recordType),expected)) fail("INVALID_REQUEST");
  await vault.repository.saveCase(candidate,{commandId:randomUUID()});
  const persisted = await onlyCase(vault);
  if (persisted.revision !== candidate.revision || !equal(persisted,candidate)) fail("CHECK_FAILED");
  return {case:persisted,recordId:safeInput.id};
}
