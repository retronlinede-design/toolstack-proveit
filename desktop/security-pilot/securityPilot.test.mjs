import test from "node:test";
import assert from "node:assert/strict";
let pilot;
try { pilot = await import("./securityPilot.mjs"); }
catch (error) {
  // The main browser project's test run can omit the separate pilot dependencies.
  // Never mask a native driver load error after the dependencies are installed.
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message)) throw error;
}
test("encrypted synthetic vault rejects unauthorised reads and supports portable independent recovery", { skip: !pilot }, async () => {
  const result = await pilot.runSecurityPilot();
  assert.equal(result.passed, true);
  assert.equal(result.syntheticOnly, true);
  assert.equal(result.caseCount, 1);
  assert.equal(result.originalCount, 2);
  assert.equal(result.activeRevision, 2);
  assert.equal(result.checkpointRevision, 1);
  assert.equal(result.tests.length, 8);
});
test("encrypted synthetic vault scale proof (81 original files)", { skip: !pilot || process.env.PROVEIT_SECURITY_SCALE !== "1" }, async t => {
  const start = performance.now();
  const result = await pilot.runSecurityPilot({ scale: true });
  assert.equal(result.passed, true);
  assert.equal(result.originalCount, 82);
  assert.equal(result.checkpointRevision, 81);
  assert.equal(result.activeRevision, 82);
  t.diagnostic(JSON.stringify({ originalBytes: 81 * 1_500_000, checkpointBytes: result.checkpointBytes, elapsedMs: Math.round(performance.now() - start) }));
});
