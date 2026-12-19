import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const app=readFileSync(new URL("./App.jsx",import.meta.url),"utf8");
const detail=readFileSync(new URL("./components/CaseDetail.jsx",import.meta.url),"utf8");
const ai=readFileSync(new URL("./components/caseDetail/AiWorkspaceTab.jsx",import.meta.url),"utf8");
const library=readFileSync(new URL("./components/caseDetail/IntelligenceLibraryPanel.jsx",import.meta.url),"utf8");
const button=readFileSync(new URL("./components/caseDetail/CopyCaseUpdateContextButton.jsx",import.meta.url),"utf8");
test("live desktop retains a single case-navigation entry and an explicit secure dashboard action",()=>{
  assert.match(app,/const sidebarItems = desktopLive \? \[\s*\{ label: "Cases", icon: FolderOpen, onClick: \(\) => navigateDashboard\("all"\)/);
  assert.match(app,/desktopLive \? \(\s*<button type="button" title="Lock workspace and return to backups"/);
  assert.match(app,/await returnToSecureDashboard\(\)/);
  assert.match(app,/Workspace &amp; backups/);
  assert.match(app,/!desktopPilot && exportImportOpen/);
  assert.match(app,/!desktopPilot && settingsOpen/);
  assert.match(app,/!desktopPilot && storageDiagnosticsOpen/);
});
test("live desktop enables safe organization but keeps destructive actions hidden",()=>{
  assert.match(app,/\{!desktopReadOnly && <div className="proveit-sidebar-new-case-wrap"/);
  assert.match(app,/\{!desktopReadOnly && <button\s+type="button"\s+onClick=\{\(\) => desktopLive \? setDesktopFolderEditor\(\{ folder: null \}\) : setFolderModalOpen\(true\)\}/);
  assert.match(app,/\{!desktopLive && <div className="relative mt-2.5 flex justify-end"/);
  assert.match(app,/\{!desktopLive && <button\s+onClick=\{\(e\) => \{ e.stopPropagation\(\); handleDeleteCase\(c.id\)/);
  assert.match(app,/!desktopReadOnly && !c.privacyLock\?\.pin.*<label/);
  assert.match(app,/renameOnly=\{desktopLive && !!editingCase\}/);
  assert.match(detail,/desktopLive \? "Rename" : "Edit"/);
});
test("live case header removes duplicate and obsolete menus but retains review navigation",()=>{
  assert.match(detail,/!desktopLive && shouldShowFloatingWorkspaceMenu\(/);
  assert.match(detail,/\{!desktopLive && <div className="case-toolbar-group">\s*<div className="case-toolbar-label">Case/);
  assert.match(detail,/onClick=\{openSequenceGroupManager\}/);
  assert.match(detail,/\(!desktopLive \|\| !isPinLocked\) && <CopyCaseUpdateContextButton/);
  assert.match(detail,/onClick=\{\(\) => setSelectedCaseId\(null\)\}/);
  assert.match(app,/onOpenGptDeltaModal=\{desktopLive && !selectedCaseLocked \? openGptDeltaModal : desktopPilot \? undefined : openGptDeltaModal\}/);
  assert.match(button,/desktopLive \? await copyDesktopCaseContext\(caseItem\) : await copyCaseUpdateContext\(caseItem, navigator.clipboard\)/);
});
test("live AI Workspace preserves read-only context and saved intelligence, but hides unavailable actions",()=>{
  assert.match(detail,/streamlinedDesktop=\{desktopLive\}/);
  assert.match(detail,/useState\(desktopLive \? "case-intelligence-context-inspector" : "download-ai-workspace-snapshot"\)/);
  assert.match(ai,/\{!streamlinedDesktop && <nav data-ai-workspace-tool-navigation/);
  assert.match(ai,/<ContextInspectorPanel/);
  assert.match(ai,/readOnly=\{streamlinedDesktop\}/);
  assert.match(library,/\{!readOnly && <form data-intelligence-library-form/);
  assert.match(library,/<section data-intelligence-library-browser/);
});
test("live GPT updates use only the native reviewed modal, not the browser importer",()=>{
  const modal=readFileSync(new URL("./components/gpt/DesktopGptDeltaModal.jsx",import.meta.url),"utf8");
  assert.match(app,/showGptDeltaModal && desktopLive && selectedCase && !selectedCaseLocked/);
  assert.match(app,/showGptDeltaModal && !desktopPilot/);
  assert.match(detail,/onOpenGptUpdate=\{desktopLive \? undefined : onOpenGptDeltaModal\}/);
  assert.match(modal,/previewDesktopDelta\(caseItem,text\)/);
  assert.match(modal,/applyDesktopDelta\(token\)/);
  assert.match(modal,/disabled=\{!!busy\|\|!review\?\.backupCurrent\}/);
  assert.doesNotMatch(modal,/saveCase|ingestGptDelta|localStorage|indexedDB|applyWithoutBackup/);
});
test("live document and party editing avoids the browser save and keeps unsupported actions unavailable",()=>{
  const docs=readFileSync(new URL("./components/caseDetail/DocumentsTab.jsx",import.meta.url),"utf8");
  const parties=readFileSync(new URL("./components/caseDetail/PartiesTab.jsx",import.meta.url),"utf8");
  const records=readFileSync(new URL("./components/caseDetail/RecordsTab.jsx",import.meta.url),"utf8");
  assert.match(app,/if \(desktopPilot\) updatedCase = await savePilotRecord\(\{caseId:currentCase.id,baseRevision:currentCase.revision,recordType:"documents"/);
  assert.match(app,/if \(desktopPilot\) updatedCase = await savePilotRecord\(\{caseId:targetCase.id,baseRevision:targetCase.revision,recordType:"parties"/);
  assert.match(app,/if \(desktopLive\) \{ documentBusyRef.current = true; setDocumentBusy\(true\); \}/);
  assert.match(app,/if \(desktopLive\) \{ showAppNotice\("warning", "Tracking records are review-only/);
  assert.match(detail,/preserveOriginals=\{desktopLive\}/);
  assert.match(detail,/preserveParties=\{desktopLive\}/);
  assert.match(detail,/<RecordsTab\s+readOnly=\{desktopLive\}/);
  assert.match(docs,/filter\(action => !preserveOriginals \|\| !\["convert","delete"\].includes\(action.key\)\)/);
  assert.match(parties,/filter\(action => !preserveParties \|\| action.key !== "delete"\)/);
  assert.match(records,/Tracking records are available to review/);
});
