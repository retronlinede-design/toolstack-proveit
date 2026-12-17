import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const app=readFileSync(new URL("./App.jsx",import.meta.url),"utf8");
test("desktop Home defaults to all cases and hydrates cases and folders together",()=>{
  assert.match(app,/useState\(desktopPilot \? "all" : null\)/);
  assert.match(app,/navigateDashboard = \(folderId = desktopPilot \? "all" : null\)/);
  assert.match(app,/const filteredCases = casesForFolder\(cases, caseFolders, activeFolderId\)/);
  assert.match(app,/desktopPilot \? await readPilotWorkspace\(\) : null/);
  assert.match(app,/setCaseFolders\(desktopSnapshot.workspace.folders.map\(normalizeCaseFolder\)/);
  assert.match(app,/onClick=\{\(\) => toggleFolderView\("all"\)\}/);
});

test("failed real case load exposes copy-safe in-app diagnostic without raw error logging",()=>{
  assert.match(app,/desktopPilot \? caseLoadDiagnostic\(phase, error, receivedCount, ordinal\) : true/);
  assert.match(app,/if \(!desktopPilot\) console.error\("Failed to load cases", error\)/);
  assert.match(app,/Diagnostic: \{caseLoadError\}/);
});
