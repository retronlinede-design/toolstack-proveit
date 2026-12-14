import test from "node:test";
import assert from "node:assert/strict";
import { shouldShowFloatingWorkspaceMenu } from "./workspaceMenuVisibility.js";

const selectedCase = {
  id: "case_pin_001",
  name: "PIN case",
  privacyLock: {
    enabled: true,
  },
};

test("hides floating workspace menu while PIN case is currently locked", () => {
  assert.equal(
    shouldShowFloatingWorkspaceMenu({
      selectedCase,
      isCaseCurrentlyLocked: true,
    }),
    false
  );
});

test("shows floating workspace menu for unlocked PIN-protected case", () => {
  assert.equal(
    shouldShowFloatingWorkspaceMenu({
      selectedCase,
      isCaseCurrentlyLocked: false,
    }),
    true
  );
});

test("keeps existing modal hide conditions for floating workspace menu", () => {
  assert.equal(
    shouldShowFloatingWorkspaceMenu({
      selectedCase,
      isCaseCurrentlyLocked: false,
      incidentDateRepairOpen: true,
    }),
    false
  );
  assert.equal(
    shouldShowFloatingWorkspaceMenu({
      selectedCase,
      isCaseCurrentlyLocked: false,
      sequenceGroupAuditExportOpen: true,
    }),
    false
  );
});

test("only current modal overlays hide the floating workspace menu", () => {
  for (const overlay of ["actionSummaryEditOpen", "sequenceGroupManagerOpen", "sequenceGroupAuditExportOpen", "incidentDateRepairOpen", "activeLedgerRecord"]) {
    assert.equal(shouldShowFloatingWorkspaceMenu({ selectedCase, [overlay]: true }), false, overlay);
  }
  assert.equal(shouldShowFloatingWorkspaceMenu({ selectedCase }), true);
});
