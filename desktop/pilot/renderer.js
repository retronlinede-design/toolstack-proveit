/* global proveitPilot */
// No filesystem, fetch, user content, or arbitrary IPC. Render results as text.
const buttons = [...document.querySelectorAll("button[data-action]")];
const el = id => document.getElementById(id);
let busy = false;
let current = null;
function render() {
  for (const key of ["caseCount", "incidentCount", "originalCount", "revision"]) el(key).textContent = current?.[key] ?? "—";
  const good = current?.databaseVerified === true;
  el("verified").textContent = good ? "Database verified" : "Not verified";
  el("verified").dataset.good = String(good);
  el("reopenState").textContent = current?.reopened ? "Passed — committed workspace matches after reopening." : "Check committed records and file hashes after closing SQLite.";
  el("checkpointState").textContent = current?.hasCheckpoint ? "Verified checkpoint · revision " + current.checkpointRevision + " · " + Math.round(current.checkpointBytes / 1024) + " KiB" : "Write and verify a separate database checkpoint.";
  el("restoreState").textContent = current?.restored ? "Passed — separate copy matches its checkpoint." : "Verify the checkpoint without replacing the active vault.";
  for (const button of buttons) {
    const action = button.dataset.action;
    button.disabled = busy || !good || (action === "saveSample" ? !current.canSave : action === "restoreCheck" ? !current.hasCheckpoint : current.caseCount === 0);
  }
}
async function run(action) {
  if (busy) return;
  busy = true;
  render();
  el("message").textContent = "Working…";
  try {
    const result = await proveitPilot[action]();
    if (result?.error) { el("message").textContent = result.error; return; }
    current = result;
    el("message").textContent = current.message;
  } catch {
    el("message").textContent = "The desktop connection is unavailable. Restart this synthetic pilot.";
    current = null;
  } finally { busy = false; render(); }
}
for (const button of buttons) button.addEventListener("click", () => run(button.dataset.action));
run("status");
