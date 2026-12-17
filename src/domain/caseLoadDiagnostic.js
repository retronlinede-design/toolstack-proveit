// Fixed, copy-safe reader diagnostics. Never include a raw exception, case
// identifier, title, path, credential, record content or original filename.
const STAGES = new Set(["SNAPSHOT","CASE_LIST","FOLDERS","SORT","METADATA","VALIDATION","NORMALIZATION","PUBLISH"]);
export function caseLoadDiagnostic(stage, error, count=0, ordinal=0) {
  const name = ["TypeError","RangeError","ReferenceError","SyntaxError","Error"].includes(error?.name) ? error.name : "UnknownError";
  const message = typeof error?.message === "string" ? error.message : "";
  let reason = "UNCLASSIFIED";
  if (message === "Encrypted workspace snapshot unavailable.") reason = "SNAPSHOT_UNAVAILABLE";
  else if (message === "Stored case structure could not be displayed; no data was changed.") reason = "CASE_SHAPE";
  else if (/read only property|object is not extensible|Cannot delete property/i.test(message)) reason = "IMMUTABLE_INPUT";
  else if (/Cannot read properties of (undefined|null)/i.test(message)) reason = "MISSING_VALUE";
  else if (/is not a function/i.test(message)) reason = "FIELD_TYPE";
  else if (/maximum call stack/i.test(message)) reason = "RECURSION";
  else if (/out of memory|invalid string length/i.test(message)) reason = "SIZE_LIMIT";
  const safeInt = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  return ["09B-D1", STAGES.has(stage) ? stage : "UNKNOWN", name, reason, "cases="+safeInt(count), "ordinal="+safeInt(ordinal)].join(" / ");
}
