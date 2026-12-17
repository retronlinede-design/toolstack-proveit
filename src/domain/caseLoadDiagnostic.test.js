import test from "node:test";
import assert from "node:assert/strict";
import { caseLoadDiagnostic } from "./caseLoadDiagnostic.js";
test("reader diagnoses the failing stage without disclosing raw exception, case value, path or ID",()=>{
  const secret="generated confidential item /path/key";
  const result=caseLoadDiagnostic("SORT",new TypeError("Cannot assign to read only property '0' "+secret),10,0);
  assert.equal(result,"09B-D1 / SORT / TypeError / IMMUTABLE_INPUT / cases=10 / ordinal=0");
  assert.doesNotMatch(result,/confidential|path\/key/);
  assert.equal(caseLoadDiagnostic("SNAPSHOT",new Error("Encrypted workspace snapshot unavailable.")),"09B-D1 / SNAPSHOT / Error / SNAPSHOT_UNAVAILABLE / cases=0 / ordinal=0");
  assert.equal(caseLoadDiagnostic("NORMALIZATION",new TypeError(secret+" is not a function"),10,3),"09B-D1 / NORMALIZATION / TypeError / FIELD_TYPE / cases=10 / ordinal=3");
  assert.equal(caseLoadDiagnostic(secret,{name:secret,message:secret},-1,secret),"09B-D1 / UNKNOWN / UnknownError / UNCLASSIFIED / cases=0 / ordinal=0");
});
