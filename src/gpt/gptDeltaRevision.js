import { getCaseRevision, INITIAL_CASE_REVISION } from "../domain/caseRevision.js";

const RECEIPT_TYPE = "gpt_delta_applied";
const receiptId = (baseRevision) => `gpt-delta-application:${baseRevision}`;
const hasReceipt = (caseItem, baseRevision) => (Array.isArray(caseItem?.auditLog) ? caseItem.auditLog : [])
  .some((entry) => entry?.type === RECEIPT_TYPE && entry.id === receiptId(baseRevision));

// CURRENT_CASE exports use INITIAL_CASE_REVISION for pre-revision cases. Never
// substitute a revision (or case identity) on behalf of an incoming package.
export function validateGptDeltaRevision(caseItem, payload) {
  const baseRevision = payload?.target?.baseRevision;
  if (!Number.isSafeInteger(baseRevision) || baseRevision < INITIAL_CASE_REVISION) {
    return { ok: false, reason: "GPT delta target.baseRevision must be a positive integer from the current CURRENT_CASE.json export or Copy Case Update Context. Copy fresh context and regenerate the update." };
  }
  const currentRevision = getCaseRevision(caseItem) || INITIAL_CASE_REVISION;
  if (baseRevision !== currentRevision) {
    return { ok: false, reason: `GPT delta is stale or mismatched: source revision ${baseRevision}, current case revision ${currentRevision}. Copy fresh case update context or export a fresh snapshot and regenerate the update.` };
  }
  if (hasReceipt(caseItem, baseRevision)) {
    return { ok: false, reason: "A GPT update has already been applied or prepared against this case revision. Use a fresh saved case snapshot; do not replay the package." };
  }
  return { ok: true };
}

// Store only a revision receipt, not the GPT payload or any source text. The
// existing audit log survives normalization/backup and the receipt commits
// atomically with the candidate case. Previewing alone never persists anything.
export function withGptDeltaReceipt(caseItem, payload) {
  const baseRevision = payload.target.baseRevision;
  if (hasReceipt(caseItem, baseRevision)) return caseItem;
  const now = new Date().toISOString();
  return {
    ...caseItem,
    auditLog: [...(Array.isArray(caseItem.auditLog) ? caseItem.auditLog : []), {
      id: receiptId(baseRevision), type: RECEIPT_TYPE,
      message: `GPT update based on case revision ${baseRevision}.`,
      title: String(payload.contractVersion || "").trim(), createdAt: now,
    }],
    updatedAt: now,
  };
}
