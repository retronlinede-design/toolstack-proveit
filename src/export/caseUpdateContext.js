import { getCaseRevision } from "../domain/caseRevision.js";

export const CASE_UPDATE_CONTEXT_VERSION = "case-update-context-1.0";

// This is deliberately an identity/link index, not a replacement for the
// full reasoning projection. Never spread a case, record or party into it.
const COLLECTIONS = ["incidents", "evidence", "documents", "ledger", "tasks", "strategy", "watchItems", "goals"];
const RECORD_TEXT_FIELDS = ["date", "eventDate", "documentDate", "capturedAt", "dueDate", "paymentDate", "period", "updatedAt", "status", "source", "evidenceStatus", "evidenceType", "sequenceGroupId", "sequenceGroup"];
const LINK_FIELDS = ["linkedRecordIds", "linkedIncidentIds", "linkedEvidenceIds", "linkedPartyIds", "basedOnEvidenceIds", "goalIds", "issueIds"];
const text = (value) => typeof value === "string" ? value : "";
const list = (value) => Array.isArray(value) ? value : [];
const stringList = (value) => list(value).filter((item) => typeof item === "string" && item.length > 0);

function pickTextFields(source, fields) {
  return Object.fromEntries(fields.filter((field) => text(source?.[field])).map((field) => [field, source[field]]));
}

function pickLinks(source, fields) {
  return Object.fromEntries(fields.map((field) => [field, stringList(source?.[field])]).filter(([, values]) => values.length > 0));
}

function indexRecord(record) {
  const incidentRefs = list(record.linkedIncidentRefs)
    .filter((ref) => text(ref?.incidentId) && text(ref?.type))
    .map((ref) => ({ incidentId: ref.incidentId, type: ref.type }));
  return {
    id: record.id,
    title: text(record.title) || text(record.label),
    ...pickTextFields(record, RECORD_TEXT_FIELDS),
    ...pickLinks(record, LINK_FIELDS),
    ...(incidentRefs.length ? { linkedIncidentRefs: incidentRefs } : {}),
    ...pickTextFields(record, ["ownerPartyId"]),
  };
}

// Fail closed on incomplete or ambiguous identity rather than producing an
// index that could lead to invented IDs or false negative duplicate checks.
function indexCollection(caseItem, collection, project) {
  const records = caseItem[collection];
  if (records === undefined) return [];
  if (!Array.isArray(records)) throw new Error(`Cannot copy case update context: invalid ${collection} collection.`);
  const seen = new Set();
  return records.map((record) => {
    const id = text(record?.id);
    if (!id.trim() || seen.has(id)) throw new Error(`Cannot copy case update context: missing or duplicate ID in ${collection}.`);
    seen.add(id);
    return project(record);
  });
}

export function buildCaseUpdateContext(caseItem, options = {}) {
  const caseId = text(caseItem?.id);
  const baseRevision = getCaseRevision(caseItem);
  if (!caseId.trim() || baseRevision == null) {
    throw new Error("Save the case before copying its update context. A valid saved case ID and revision are required.");
  }
  const issues = indexCollection(caseItem, "issues", (issue) => ({
    id: issue.id, reference: text(issue.reference), name: text(issue.name),
    ...pickTextFields(issue, ["status", "updatedAt"]),
  }));
  const parties = indexCollection(caseItem, "parties", (party) => ({
    id: party.id,
    displayName: text(party.displayName) || text(party.name),
    ...pickLinks(party, ["aliases", "roles"]),
    ...pickTextFields(party, ["entityType", "jobTitle", "status"]),
  }));
  const records = Object.fromEntries(COLLECTIONS.map((collection) => [collection, indexCollection(caseItem, collection, indexRecord)]));
  return {
    app: "proveit",
    exportType: "CASE_UPDATE_CONTEXT",
    contractVersion: CASE_UPDATE_CONTEXT_VERSION,
    importable: false,
    indexOnly: true,
    includesBinaryData: false,
    caseId,
    caseName: text(caseItem.name),
    baseRevision,
    exportedAt: options.exportedAt || new Date().toISOString(),
    ...pickTextFields(caseItem, ["updatedAt"]),
    usage: "Current saved identity, revision and record-link index for narrow reviewed GPT creates/links using known source content. Compare against prior context; do not infer omitted content or overwrite unknown fields. Obtain CURRENT_CASE.json for full reasoning, specialist reconciliation, ambiguous duplicates or unknown record content. Use target.caseId and target.baseRevision exactly; copy fresh context after any case change. Not an import or backup.",
    counts: Object.fromEntries([["issues", issues.length], ["parties", parties.length], ...COLLECTIONS.map((collection) => [collection, records[collection].length])]),
    issues,
    parties,
    records,
  };
}

// Use the current case at the point of the user's click. A failed clipboard
// operation must not report success or mutate any case state.
export async function copyCaseUpdateContext(caseItem, clipboard) {
  const context = buildCaseUpdateContext(caseItem);
  if (typeof clipboard?.writeText !== "function") {
    throw new Error("Clipboard access is unavailable. Use AI Workspace to download CURRENT_CASE.json instead.");
  }
  await clipboard.writeText(JSON.stringify(context));
  return context;
}
