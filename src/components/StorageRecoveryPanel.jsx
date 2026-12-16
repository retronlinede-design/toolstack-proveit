import { useEffect, useRef, useState } from "react";
import { visibleMissingAttachmentReport } from "../storage/attachmentInventory.js";
import { verifySavedBackupFile } from "../backup/verifySavedBackup.js";

function formatCheckedAt(value) {
  return value ? new Date(value).toLocaleString() : "Unavailable";
}

export default function StorageRecoveryPanel({ inventory, inventoryError, unlockedCaseIds = [], currentCaseAccess = null }) {
  const inputRef = useRef(null);
  const verificationToken = useRef(0);
  const [backupName, setBackupName] = useState("");
  const [verification, setVerification] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");

  useEffect(() => () => { verificationToken.current++; }, []);

  const report = visibleMissingAttachmentReport(inventory, unlockedCaseIds, currentCaseAccess);
  const summary = report.summary;
  const copy = async (value, label) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(value, null, 2));
      setCopyStatus(`${label} copied.`);
    } catch {
      setCopyStatus(`Could not copy ${label.toLowerCase()}.`);
    }
  };

  const handleVerify = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const token = ++verificationToken.current;
    setBackupName(file.name);
    setVerification(null);
    setVerifying(true);
    const result = await verifySavedBackupFile(file, { missingReferences: report.missingReferences });
    if (token !== verificationToken.current) return;
    setVerification(result);
    setVerifying(false);
  };

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <section className="proveit-storage-diagnostics-card" aria-labelledby="storage-attachment-inventory-heading">
        <h3 id="storage-attachment-inventory-heading">Attachment inventory</h3>
        {inventoryError ? <p className="proveit-storage-diagnostics-error mt-3" role="alert">{inventoryError}</p> : summary ? (
          <>
            <dl className="proveit-storage-diagnostics-metrics">
              <div><dt>Referenced files</dt><dd>{summary.expectedReferences}</dd></div>
              <div><dt>Present references</dt><dd>{summary.availableReferences}</dd></div>
              <div><dt>Missing references</dt><dd>{summary.missingReferences}</dd></div>
            </dl>
            <p className="proveit-storage-diagnostics-note">
              Checked {formatCheckedAt(report.checkedAt)}. This checks stored file IDs, not file contents.
            </p>
            {!summary.quickCapturesAvailable ? <p className="proveit-storage-diagnostics-integrity is-incomplete">Quick capture data could not be read; inventory is incomplete.</p> : null}
            {summary.missingReferences > 0 ? (
              <>
                <p className="proveit-storage-diagnostics-integrity is-incomplete">
                  {summary.missingUniqueBinaries} missing unique file(s){summary.missingStorageIds ? `; ${summary.missingStorageIds} reference(s) have no stored file ID` : ""}.
                </p>
                {report.hiddenLockedReferences ? <p className="proveit-storage-diagnostics-note">{report.hiddenLockedReferences} reference(s) in locked or unavailable cases are hidden. Unlock the relevant case to view its details.</p> : null}
                {report.missingReferences.length ? (
                  <details className="proveit-storage-diagnostics-technical mt-3">
                    <summary>Missing attachment details</summary>
                    <ul className="space-y-2 p-3 text-xs">
                      {report.missingReferences.map((row, index) => (
                        <li key={`${row.caseId}-${row.recordId}-${row.attachmentId}-${row.location}-${index}`} className="rounded-lg border border-slate-600 p-2">
                          <p className="break-all font-semibold text-slate-100">{row.fileName || "Unnamed attachment"}</p>
                          <p className="mt-1 break-words text-slate-300">{row.caseName || row.caseId} · {row.recordType} · {row.recordTitle || row.recordId}</p>
                          <p className="mt-1 break-all text-slate-400">{row.imageId || "No stored file ID"}</p>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
                <button type="button" className="proveit-storage-diagnostics-refresh mt-3"
                  onClick={() => copy(report, "Missing Attachment Report")}>
                  Copy Missing Attachment Report
                </button>
                <p className="proveit-storage-diagnostics-note">Includes visible record names and file identifiers. Share only if intended.</p>
              </>
            ) : <p className="proveit-storage-diagnostics-integrity">No missing references in the scanned records.</p>}
          </>
        ) : <p className="proveit-storage-diagnostics-note">Refresh diagnostics to scan saved file references.</p>}
      </section>
      <section className="proveit-storage-diagnostics-card" aria-labelledby="storage-backup-verification-heading">
        <h3 id="storage-backup-verification-heading">Verify a saved backup</h3>
        <p className="proveit-storage-diagnostics-note">Select a downloaded ProveIt JSON backup to check its contents locally. This is not an import and will not change your cases.</p>
        <input ref={inputRef} type="file" accept=".json,application/json" hidden aria-label="Select saved backup to verify" onChange={handleVerify} disabled={verifying} />
        <button type="button" className="proveit-storage-diagnostics-refresh mt-3" onClick={() => inputRef.current?.click()} disabled={verifying}>
          {verifying ? "Verifying backup…" : "Verify Saved Backup"}
        </button>
        {verifying ? <p role="status" className="proveit-storage-diagnostics-note">Reading and checking backup. Large files may take a moment.</p> : null}
        {verification ? (
          <div className="mt-3 space-y-2" role="status">
            <p className="break-all text-xs text-slate-300">{backupName}</p>
            {!verification.ok ? <p className="proveit-storage-diagnostics-error" role="alert">{verification.reason}</p> : (
              <>
                <p className={`proveit-storage-diagnostics-integrity ${verification.incomplete || !verification.checksumManifest ? "is-incomplete" : ""}`}>
                  {verification.empty ? "Empty backup — no case data." :
                    verification.incomplete ? "Readable backup — incomplete or declared partial." :
                    verification.checksumManifest ? "Included attachment bytes passed checksum verification." :
                    "Readable legacy backup — original checksums were not supplied."}
                </p>
                <dl className="proveit-storage-diagnostics-metrics">
                  <div><dt>Cases</dt><dd>{verification.caseCount}</dd></div>
                  <div><dt>Included references</dt><dd>{verification.attachments.included} / {verification.attachments.expected}</dd></div>
                  <div><dt>Missing references</dt><dd>{verification.attachments.missing}</dd></div>
                </dl>
                <p className="proveit-storage-diagnostics-note">{verification.attachments.verifiedUniquePayloads} of {verification.attachments.uniquePayloadCount} unique payloads checked against stored digests. {verification.scope === "selected-case" ? "Selected-case backup only. " : ""}This is not a restore test, and it does not prove that the file covers all current cases.</p>
                {verification.recoveryMatches.checkedMissingReferences > 0 ? <p className="proveit-storage-diagnostics-note">Missing-file comparison: {verification.recoveryMatches.matchingUniqueFiles} candidate file(s) for {verification.recoveryMatches.matchingReferences} of {verification.recoveryMatches.checkedMissingReferences} visible missing references. No files restored.</p> : null}
                <button type="button" className="proveit-storage-diagnostics-refresh" onClick={() => copy(verification, "Backup Verification")}>Copy Backup Verification</button>
              </>
            )}
          </div>
        ) : null}
      </section>
      {copyStatus ? <p role="status" className="text-xs text-slate-300 lg:col-span-2">{copyStatus}</p> : null}
    </div>
  );
}
