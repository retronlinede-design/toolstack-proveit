// Standalone CLI; intentionally no file/password/recipient arguments.
if (process.argv.length !== 2) {
  console.error("Synthetic pilot accepts no arguments or user data.");
  process.exitCode = 1;
} else {
  let AssertionError;
  let lastPass = "startup";
  try {
    const { runSecurityPilot, SecurityPilotAssertionError } = await import("./securityPilot.mjs");
    AssertionError = SecurityPilotAssertionError;
    const report = await runSecurityPilot({ onProgress: label => { lastPass = label; console.log("PASS: " + label); } });
    console.log(JSON.stringify({ passed: report.passed, cipher: report.cipher, cases: report.caseCount,
      originals: report.originalCount, activeRevision: report.activeRevision,
      checkpointRevision: report.checkpointRevision, checkpointBytes: report.checkpointBytes }, null, 2));
  } catch (error) {
    // Native exceptions can include SQL or paths; never print them raw.
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : "CHECK_FAILED";
    console.error("SYNTHETIC SECURITY PILOT FAILED: " + code + " after: " + lastPass);
    if (AssertionError && error instanceof AssertionError) console.error("Check: " + error.message);
    process.exitCode = 1;
  }
}
