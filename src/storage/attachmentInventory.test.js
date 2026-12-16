import test from "node:test";
import assert from "node:assert/strict";
import { buildAttachmentInventory, visibleMissingAttachmentReport } from "./attachmentInventory.js";
import { buildShareableStorageDiagnostics } from "../storageDiagnostics.js";

const att = (id, name = id) => ({ id: `ref-${id}`, name, storage: { type: "indexeddb", imageId: id } });
const open = { id: "open-case", name: "Open case", evidence: [{ id: "record", title: "Record", attachments: [att("present"), att("missing", "missing.pdf")], availability: { digital: { files: [att("missing", "missing.pdf")] } } }] };
const locked = { id: "private-case", name: "Private case", privacyLock: { pin: "1234" }, documents: [{ id: "private-record", title: "Private document", attachments: [att("private-image", "private.pdf")] }] };

test("inventory counts references and unique binaries separately and locates exact owners", () => {
  const scan = buildAttachmentInventory({
    cases: [open, locked], imageIds: ["present", "unreferenced"],
    quickCaptures: [{ id: "capture", caseId: "open-case", attachments: [att("capture-missing")] }],
  });
  assert.equal(scan.summary.expectedReferences, 5);
  assert.equal(scan.summary.availableReferences, 1);
  assert.equal(scan.summary.missingReferences, 4);
  assert.equal(scan.summary.missingUniqueBinaries, 3);
  assert.equal(scan.summary.uniqueReferencedBinaries, 4);
  assert.equal(scan.summary.storedBinaryKeys, 2);
  assert.equal(scan.missingReferences[0].caseId, "open-case");
  assert.equal(scan.missingReferences[0].recordId, "record");
  assert.equal(scan.missingReferences[0].fileName, "missing.pdf");
  assert.equal(scan.missingReferences[1].location, "availability.digital.files");
  assert.equal(scan.missingReferences.at(-1).recordType, "quick-capture");
  assert.doesNotMatch(JSON.stringify(scan), /1234|privacyLock|backupDataUrl/);
});

test("detailed report hides locked-case names and IDs until explicitly unlocked", () => {
  const scan = buildAttachmentInventory({ cases: [open, locked] });
  const hidden = visibleMissingAttachmentReport(scan);
  assert.equal(hidden.hiddenLockedReferences, 1);
  assert.doesNotMatch(JSON.stringify(hidden), /private-case|Private case|private.pdf|private-image/);
  const unlocked = visibleMissingAttachmentReport(scan, ["private-case"]);
  assert.equal(unlocked.hiddenLockedReferences, 0);
  assert.match(JSON.stringify(unlocked), /private.pdf/);
  assert.doesNotMatch(JSON.stringify(unlocked), /1234/);
});

test("ordinary diagnostics shares numeric inventory counts, never detailed references", () => {
  const scan = buildAttachmentInventory({ cases: [open, locked] });
  const share = buildShareableStorageDiagnostics({
    recordCounts: { cases: 2 },
    attachmentInventory: { ...scan.summary, extra: "private.pdf", missingReferences: scan.summary.missingReferences },
    missingReferences: scan.missingReferences,
    attachmentReport: scan,
  }, null);
  assert.equal(share.attachmentInventory.missingReferences, 4);
  assert.doesNotMatch(JSON.stringify(share), /private|missing.pdf|open-case|attachmentReport/);
});

test("unbound IndexedDB file references are missing, unavailable captures are not reported as zero", () => {
  const scan = buildAttachmentInventory({ cases: [{ id: "case", evidence: [{ id: "e", attachments: [{ id: "a", storage: { type: "indexeddb" } }] }] }], quickCapturesAvailable: false });
  assert.equal(scan.summary.missingStorageIds, 1);
  assert.equal(scan.summary.missingUniqueBinaries, 0);
  assert.equal(scan.summary.missingReferences, 1);
  assert.equal(scan.summary.quickCaptureCount, null);
  assert.equal(scan.missingReferences[0].reason, "missing-storage-id");
});

test("a case locked or removed after the scan does not disclose stale private details", () => {
  const inventory = buildAttachmentInventory({ cases: [open] });
  assert.equal(visibleMissingAttachmentReport(inventory, [], [{ id: "open-case", locked: true }]).missingReferences.length, 0);
  assert.equal(visibleMissingAttachmentReport(inventory, ["open-case"], []).missingReferences.length, 0);
  assert.equal(visibleMissingAttachmentReport(inventory, ["open-case"], [{ id: "open-case", locked: true }]).missingReferences.length, 3);
});
