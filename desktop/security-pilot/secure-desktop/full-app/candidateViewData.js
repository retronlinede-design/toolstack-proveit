// A verified native snapshot is immutable input, not a mutable UI model.
// Never repair or persist real case data at this boundary.
import { validateStoredCaseForNormalization } from "../../../../src/backup/importPreflight.js";
import { normalizeStoredCase } from "../../../../src/domain/caseNormalization.js";
import { getSequenceGroupMetaForCase } from "../../../../src/sequenceGroupMeta.js";

export function cloneSnapshot(snapshot) {
  // Native case records are JSON. Context-bridge results can be immutable;
  // give every consumer a fresh mutable copy, never the canonical snapshot.
  return JSON.parse(JSON.stringify(snapshot));
}

function failure(code, index) {
  return Object.assign(new Error(code), { code, ...(index == null ? {} : { ordinal: index + 1 }) });
}

export function prepareCandidateView(snapshot) {
  if (snapshot?.syntheticOnly !== false || snapshot.readOnly !== true ||
      !Array.isArray(snapshot.cases) || !Array.isArray(snapshot.workspace?.folders) ||
      !Array.isArray(snapshot.images)) throw failure("VIEW_SNAPSHOT");
  let copy;
  try { copy = cloneSnapshot(snapshot); }
  catch { throw failure("VIEW_COPY"); }
  for (const [index, item] of copy.cases.entries()) {
    // Match the existing App load boundary. Never return a partial case list.
    try {
      if (!validateStoredCaseForNormalization(item).ok) throw new Error();
    } catch { throw failure("VIEW_CASE_SHAPE", index); }
    try {
      normalizeStoredCase(cloneSnapshot(item), {
        sequenceGroupMeta: getSequenceGroupMetaForCase(item.id, copy.workspace.sequenceGroupMeta),
      });
    } catch { throw failure("VIEW_CASE_NORMALIZATION", index); }
  }
  return copy;
}

export function safeCandidateViewError(error) {
  const valid = ["VIEW_SNAPSHOT", "VIEW_COPY", "VIEW_CASE_SHAPE", "VIEW_CASE_NORMALIZATION"];
  if (!valid.includes(error?.code)) return "VIEW_OPEN";
  const ordinal = Number.isSafeInteger(error.ordinal) && error.ordinal > 0 ? "-" + error.ordinal : "";
  return error.code + ordinal;
}
