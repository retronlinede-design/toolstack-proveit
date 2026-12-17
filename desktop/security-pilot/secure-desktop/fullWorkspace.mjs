// STORAGE-07C: bounded generated multi-case, metadata, record and sample-file intents.
// No authority to delete cases, import arbitrary files, or write raw case JSON.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { normalizeStoredCase } from "../../../src/domain/caseNormalization.js";
import { upsertRecordInCase, upsertDocumentEntryInCase, upsertPartyInCase, upsertLedgerEntryInCase } from "../../../src/domain/caseDomain.js";
import { normalizeCaseIssues } from "../../../src/domain/issueDomain.js";
import { collectEmbeddedCaseImageIds } from "../../../src/storage/attachmentInventory.js";
import { CASE_ID, executeCaseAction } from "./caseWorkspace.mjs";
import { verifyGeneratedOriginal } from "./generatedAttachments.mjs";
import { isGeneratedCaseId, readGeneratedCases, MANAGEMENT_ACTIONS, validateManagementArgs, executeManagementAction } from "./generatedWorkspace.mjs";
const fail = code => { throw Object.assign(new Error(code), { code }); };
const validId = id => typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const plain = v => v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const fields = new Set("id type title date eventDate createdAt updatedAt description notes attachments files tags linkedRecordIds linkedPartyIds linkedIncidentIds linkedEvidenceIds evidenceStatus linkedIncidentRefs isMilestone importance relevance status usedIn reviewNotes evidenceRole evidenceType sequenceGroup sequenceGroupId strategyType objective rationale desiredOutcome priority reviewDate decisionStatus ownerPartyId assumptions risks nextSteps functionSummary sourceType source capturedAt availability createFollowUpTask followUpTaskTitle edited locations strategySchemaVersion goalIds".split(" "));
const entityFields={
  documents:new Set("id title category documentDate source summary textContent attachments linkedRecordIds linkedPartyIds basedOnEvidenceIds sequenceGroup sequenceGroupId edited createdAt updatedAt".split(" ")),
  parties:new Set("id displayName legalName name entityType aliases roles organisationName jobTitle department relationshipToCase contact address status tags notes confidentiality edited createdAt updatedAt".split(" ")),
  ledger:new Set("id category subType label period expectedAmount paidAmount differenceAmount currency dueDate paymentDate status method reference counterparty proofType proofStatus notes batchLabel groupMode linkedRecordIds linkedPartyIds sequenceGroupId sequenceGroup edited createdAt updatedAt".split(" ")),
};
const fileTypes=new Set(["incidents","evidence","strategy","documents"]);
const types=new Set([...fileTypes,"parties","ledger"]);
const labelFor=(type,input)=>type==="parties"?input.displayName:type==="ledger"?input.label:input.title;
function bounded(value, depth = 0) {
  if (depth > 10) return false;
  if (typeof value === "string") return value.length <= 16000 && !/^data:[^,]*;base64,/i.test(value);
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return true;
  if (Array.isArray(value)) return value.length <= 100 && value.every(v => bounded(v,depth+1));
  if (!plain(value)) return false;
  return Object.keys(value).length <= 70 && Object.entries(value).every(([k,v]) => !["__proto__","constructor","prototype","dataUrl","backupDataUrl","file","base64","binary"].includes(k) && bounded(v,depth+1));
}
function validContext(p) {
  return plain(p) && isGeneratedCaseId(p.caseId) && types.has(p.recordType) &&
    (p.recordId === null || validId(p.recordId)) && Number.isSafeInteger(p.baseRevision) && p.baseRevision >= 1;
}
export function validateFullArgs(action, args) {
  if(MANAGEMENT_ACTIONS.includes(action))return validateManagementArgs(action,args);
  if (!["prepare","snapshot","original","record","stage","discard"].includes(action) || args.length !== (["original","record","stage"].includes(action) ? 1 : 0)) fail("INVALID_REQUEST");
  if (action === "original" && !validId(args[0])) fail("INVALID_REQUEST");
  if (action === "stage" && (!validContext(args[0]) || !fileTypes.has(args[0].recordType) || Object.keys(args[0]).sort().join(",") !== "baseRevision,caseId,recordId,recordType")) fail("INVALID_REQUEST");
  if (action === "record") {
    const p = args[0];
    if (!validContext(p) || Object.keys(p).sort().join(",") !== "baseRevision,caseId,input,recordId,recordType" ||
        !plain(p.input) || !bounded(p.input) || JSON.stringify(p.input).length > 100000 || Object.keys(p.input).some(k => !(entityFields[p.recordType] || fields).has(k))) fail("INVALID_REQUEST");
    const label=labelFor(p.recordType,p.input);
    if (typeof label !== "string" || !/^(Generated|Test)\b/i.test(label.trim()) || label.trim().length > 200) fail("TEST_TITLE");
    if (p.input.createFollowUpTask || p.input.followUpTaskTitle) fail("INVALID_REQUEST");
    if(p.recordType==="ledger"&&["expectedAmount","paidAmount"].some(k=>!Number.isFinite(Number(p.input[k]||0))||Math.abs(Number(p.input[k]||0))>1e9))fail("INVALID_REQUEST");
  }
}
async function findCase(vault,id) {
  const cases=await readGeneratedCases(vault);
  const item=cases.find(c=>c.id===id);
  if(!item)fail("INVALID_REQUEST");
  return item;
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
  const cases = await readGeneratedCases(vault);
  const state = vault.readWorkspace();
  // Only test vault data, with image IDs limited to referenced verified originals.
  const images = [];
  for (const id of new Set(cases.flatMap(item=>[...collectEmbeddedCaseImageIds(item)]))) {
    const original = await vault.repository.getImageById(id); // native checksum check
    if (!original) continue;
    const verified=await verifyGeneratedOriginal(id,original);
    // Actual verified payloads for existing case diagnostic integrity checks.
    images.push(verified);
  }
  return { syntheticOnly: true, cases,
    workspace: { folders: state.folders, quickCaptures: state.quickCaptures, sequenceGroupMeta: state.sequenceGroupMeta,
      selectedCaseId: state.selectedCaseId, activeTab: state.activeTab },
    images, diagnostics: await vault.repository.getStorageDiagnostics(), inventory: await vault.repository.readAttachmentInventory() };
}
export async function executeFullAction(vault, draft, action, ...args) {
  validateFullArgs(action,args);
  if(MANAGEMENT_ACTIONS.includes(action))return executeManagementAction(vault,action,args[0]);
  if (action === "discard") { draft.clear(); return {discarded:true}; }
  if (action === "prepare") {
    draft.clear();
    // Explicit opening of generated test app prepares existing synthetic fixture
    // and canonicalizes legacy 06A/06B records once. No user-data import.
    const prior=await readGeneratedCases(vault);
    if(!prior.some(c=>c.id===CASE_ID))await executeCaseAction(vault,"prepare");
    else if(!prior.find(c=>c.id===CASE_ID).incidents?.some(x=>x.id==="generated-06b-incident"))await executeCaseAction(vault,"prepare");
    const current = await findCase(vault,CASE_ID);
    const normalized = normalizeStoredCase(current);
    assertOriginals(current,normalized);
    for (const field of ["incidents","evidence","documents","strategy","ledger","tasks","parties","watchItems"]) {
      if (!equal(ids(current,field),ids(normalized,field))) fail("INVALID_WORKSPACE");
    }
    if (!equal(current,normalized)) await vault.repository.saveCase(normalized,{commandId:randomUUID()});
    return snapshot(vault);
  }
  if (action === "snapshot") return snapshot(vault);
  if (action === "original") {
    const [id] = args;
    if (!(await readGeneratedCases(vault)).some(item=>collectEmbeddedCaseImageIds(item).has(id))) fail("INVALID_REQUEST");
    const image = await vault.repository.getImageById(id);
    return {image:await verifyGeneratedOriginal(id,image)};
  }
  const context=args[0];
  const { baseRevision, recordId, recordType, input } = context;
  const current=await findCase(vault,context.caseId);
  if (current.revision !== baseRevision) fail("STALE_REVISION");
  const existing = recordId === null ? null : current[recordType].find(r=>r.id===recordId);
  if (recordId !== null && !existing) fail("INVALID_REQUEST");
  if (!existing && current[recordType].length >= 20) fail("SAMPLE_LIMIT");
  const previousAttachments = existing?.attachments || [];
  if (action === "stage") return {attachments:await draft.stage(context,previousAttachments.length,vault.verify().imageCount)};
  if (input.id && input.id !== recordId) fail("INVALID_REQUEST");
  // Existing originals cannot be removed/replaced; additions must be exact
  // native staged descriptors bound to this record and revision.
  const attachments=fileTypes.has(recordType)?input.attachments:[];
  const originals=draft.reconcile(context,previousAttachments,attachments);
  const existingDigital = existing?.availability?.digital?.files || [];
  if (Object.hasOwn(input,"files") && !equal(input.files,recordType === "evidence" ? (originals.length ? attachments : existingDigital) : [])) fail("ATTACHMENTS_DISABLED");
  if (recordType === "evidence" && !equal(input.availability?.digital?.files || [],originals.length ? attachments : existingDigital)) fail("ATTACHMENTS_DISABLED");
  requireLinks(input,"linkedIncidentIds",new Set(ids(current,"incidents")));
  requireLinks(input,"linkedEvidenceIds",new Set(ids(current,"evidence")));
  requireLinks(input,"linkedPartyIds",new Set(ids(current,"parties")));
  requireLinks(input,"basedOnEvidenceIds",new Set(ids(current,"evidence")));
  requireLinks(input,"goalIds",new Set(ids(current,"goals")));
  if(input.ownerPartyId&&!ids(current,"parties").includes(input.ownerPartyId))fail("INVALID_LINK");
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
  const changed = recordType==="documents"?upsertDocumentEntryInCase(current,safeInput,recordId):
    recordType==="parties"?upsertPartyInCase(current,safeInput,recordId):
    recordType==="ledger"?upsertLedgerEntryInCase(current,safeInput,recordId):
    upsertRecordInCase(current,recordType,existing?{...existing,...safeInput}:safeInput,existing);
  const issues = normalizeCaseIssues(changed,{sequenceGroupMeta:vault.readWorkspace().sequenceGroupMeta[current.id] || {}});
  if (issues.conflicts.length) fail("INVALID_LINK");
  const candidate = issues.caseData;
  assertOriginals(current,candidate,originals.map(x=>x.id));
  const expected = [...ids(current,recordType),...(!existing?[safeInput.id]:[])].sort();
  if (!equal(ids(candidate,recordType),expected)) fail("INVALID_REQUEST");
  // Single encrypted transaction: neither a partial record nor orphan original
  // may survive a failure. Never use the browser's standalone saveImage flow.
  await vault.repository.saveCasesAndImages([candidate],originals.map(x=>({...x,evidenceId:safeInput.id})),{commandId:randomUUID()});
  const persisted = await findCase(vault,current.id);
  if (persisted.revision !== candidate.revision || !equal(persisted,candidate)) fail("CHECK_FAILED");
  for (const original of originals) {
    const readback=await vault.repository.getImageById(original.id);
    if (readback?.dataUrl!==original.dataUrl) fail("CHECK_FAILED");
    await verifyGeneratedOriginal(original.id,readback);
  }
  draft.clear();
  return {case:persisted,recordId:safeInput.id};
}
