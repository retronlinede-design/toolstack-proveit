// STORAGE-07B: one generated encrypted case; native, bounded record and sample file intents.
// No authority to create/delete cases, import arbitrary files, or write raw case JSON.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { normalizeStoredCase } from "../../../src/domain/caseNormalization.js";
import { upsertRecordInCase } from "../../../src/domain/caseDomain.js";
import { normalizeCaseIssues } from "../../../src/domain/issueDomain.js";
import { collectEmbeddedCaseImageIds } from "../../../src/storage/attachmentInventory.js";
import { validateStoredCaseForNormalization } from "../../../src/backup/importPreflight.js";
import { CASE_ID, executeCaseAction } from "./caseWorkspace.mjs";
import { verifyGeneratedOriginal } from "./generatedAttachments.mjs";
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
function validContext(p) {
  return plain(p) && p.caseId === CASE_ID && ["incidents","evidence"].includes(p.recordType) &&
    (p.recordId === null || validId(p.recordId)) && Number.isSafeInteger(p.baseRevision) && p.baseRevision >= 1;
}
export function validateFullArgs(action, args) {
  if (!["prepare","snapshot","original","record","stage","discard"].includes(action) || args.length !== (["original","record","stage"].includes(action) ? 1 : 0)) fail("INVALID_REQUEST");
  if (action === "original" && !validId(args[0])) fail("INVALID_REQUEST");
  if (action === "stage" && (!validContext(args[0]) || Object.keys(args[0]).sort().join(",") !== "baseRevision,caseId,recordId,recordType")) fail("INVALID_REQUEST");
  if (action === "record") {
    const p = args[0];
    if (!validContext(p) || Object.keys(p).sort().join(",") !== "baseRevision,caseId,input,recordId,recordType" ||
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
function assertOriginals(before, after, added=[]) {
  const expected=[...collectEmbeddedCaseImageIds(before),...added].sort();
  if (!equal(expected,[...collectEmbeddedCaseImageIds(after)].sort())) fail("ATTACHMENTS_DISABLED");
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
    const verified=await verifyGeneratedOriginal(id,original);
    // Actual verified payloads for existing case diagnostic integrity checks.
    images.push(verified);
  }
  return { syntheticOnly: true, cases: [item],
    workspace: { folders: state.folders, quickCaptures: state.quickCaptures, sequenceGroupMeta: state.sequenceGroupMeta,
      selectedCaseId: state.selectedCaseId, activeTab: state.activeTab },
    images, diagnostics: await vault.repository.getStorageDiagnostics(), inventory: await vault.repository.readAttachmentInventory() };
}
export async function executeFullAction(vault, draft, action, ...args) {
  validateFullArgs(action,args);
  if (action === "discard") { draft.clear(); return {discarded:true}; }
  if (action === "prepare") {
    draft.clear();
    // Explicit opening of generated test app prepares existing synthetic fixture
    // and canonicalizes legacy 06A/06B records once. No user-data import.
    await executeCaseAction(vault,"prepare");
    const current = await onlyCase(vault);
    const normalized = normalizeStoredCase(current);
    assertOriginals(current,normalized);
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
    return {image:await verifyGeneratedOriginal(id,image)};
  }
  const context=args[0];
  const { baseRevision, recordId, recordType, input } = context;
  if (current.revision !== baseRevision) fail("STALE_REVISION");
  const existing = recordId === null ? null : current[recordType].find(r=>r.id===recordId);
  if (recordId !== null && !existing) fail("INVALID_REQUEST");
  if (!existing && current[recordType].length >= 20) fail("SAMPLE_LIMIT");
  const previousAttachments = existing?.attachments || [];
  if (action === "stage") return {attachments:await draft.stage(context,previousAttachments.length,vault.verify().imageCount)};
  if (input.id && input.id !== recordId) fail("INVALID_REQUEST");
  // Existing originals cannot be removed/replaced; additions must be exact
  // native staged descriptors bound to this record and revision.
  const attachments=input.attachments;
  const originals=draft.reconcile(context,previousAttachments,attachments);
  const existingDigital = existing?.availability?.digital?.files || [];
  if (Object.hasOwn(input,"files") && !equal(input.files,recordType === "evidence" ? (originals.length ? attachments : existingDigital) : [])) fail("ATTACHMENTS_DISABLED");
  if (recordType === "evidence" && !equal(input.availability?.digital?.files || [],originals.length ? attachments : existingDigital)) fail("ATTACHMENTS_DISABLED");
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
  assertOriginals(current,candidate,originals.map(x=>x.id));
  const expected = [...ids(current,recordType),...(!existing?[safeInput.id]:[])].sort();
  if (!equal(ids(candidate,recordType),expected)) fail("INVALID_REQUEST");
  // Single encrypted transaction: neither a partial record nor orphan original
  // may survive a failure. Never use the browser's standalone saveImage flow.
  await vault.repository.saveCasesAndImages([candidate],originals.map(x=>({...x,evidenceId:safeInput.id})),{commandId:randomUUID()});
  const persisted = await onlyCase(vault);
  if (persisted.revision !== candidate.revision || !equal(persisted,candidate)) fail("CHECK_FAILED");
  for (const original of originals) {
    const readback=await vault.repository.getImageById(original.id);
    if (readback?.dataUrl!==original.dataUrl) fail("CHECK_FAILED");
    await verifyGeneratedOriginal(original.id,readback);
  }
  draft.clear();
  return {case:persisted,recordId:safeInput.id};
}
