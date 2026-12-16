import test from "node:test";
import assert from "node:assert/strict";
let pilot;
try { pilot = await import("./encryptedWorkspacePilot.mjs"); }
catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message)) throw error;
}
function check(result, cases, originals, references) {
  assert.equal(result.passed, true);
  assert.equal(result.syntheticOnly, true);
  assert.equal(result.encrypted, true);
  assert.equal(result.caseCount, cases);
  assert.equal(result.folders, 4);
  assert.equal(result.originals, originals);
  assert.equal(result.expectedReferences, references);
  assert.equal(result.availableReferences, references - 1);
  assert.equal(result.missingReferences, 1);
  assert.equal(result.checkpointCaseRevision, 8);
  assert.equal(result.activeCaseRevision, 9);
  assert.equal(result.tests.length, 7);
}
test("encrypted full repository migrates, commits, verifies and restores independently", { skip: !pilot }, async () => {
  check(await pilot.runEncryptedWorkspacePilot(), 2, 2, 4);
});
test("encrypted full repository scale proof: ten cases and 81 originals", {
  skip: !pilot || process.env.PROVEIT_ENCRYPTED_WORKSPACE_SCALE !== "1",
}, async t => {
  const started = performance.now();
  const result = await pilot.runEncryptedWorkspacePilot({ scale: true });
  check(result, 10, 81, 158);
  t.diagnostic(JSON.stringify({ originalBytes: 81 * 1_500_000, checkpointBytes: result.checkpointBytes, elapsedMs: Math.round(performance.now() - started) }));
});
