// Standalone synthetic CLI: no user paths, records, credentials or other input.
if (process.argv.length !== 2) {
  console.error("Synthetic workspace pilot accepts no arguments or user data.");
  process.exitCode = 1;
} else {
  let lastPass = "startup", AssertionError;
  try {
    const { SecurityPilotAssertionError } = await import("./securityPrimitives.mjs");
    AssertionError = SecurityPilotAssertionError;
    const { runEncryptedWorkspacePilot } = await import("./encryptedWorkspacePilot.mjs");
    const { tests: _tests, ...report } = await runEncryptedWorkspacePilot({
      onProgress: label => { lastPass = label; console.log("PASS: " + label); },
    });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : "CHECK_FAILED";
    console.error("SYNTHETIC ENCRYPTED WORKSPACE FAILED: " + code + " after: " + lastPass);
    if (AssertionError && error instanceof AssertionError) console.error("Check: " + error.message);
    process.exitCode = 1;
  }
}
