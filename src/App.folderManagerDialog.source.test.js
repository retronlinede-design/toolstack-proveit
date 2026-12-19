import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const app = readFileSync(new URL("./App.jsx", import.meta.url), "utf8");

test("Manage Folders retains its existing create, rename, colour, description, and delete wiring", () => {
  assert.match(app, /onClick=\{createFolder\}/);
  assert.match(app, /event\.key === "Enter"\) createFolder\(\)/);
  assert.match(app, /updateFolder\(folder\.id, \{ name: event\.target\.value \}\)/);
  assert.match(app, /updateFolder\(folder\.id, \{ color: event\.target\.value \}\)/);
  assert.match(app, /updateFolder\(folder\.id, \{ description: event\.target\.value \}\)/);
  assert.match(app, /deleteFolder\(folder\.id\)/);
  assert.match(app, /window\.confirm\(`Delete folder/);
});

test("Manage Folders uses the shared dialog dismissal and initial-focus contract", () => {
  assert.match(app, /const folderNameInputRef = useRef\(null\)/);
  assert.match(app, /ref=\{folderNameInputRef\}/);
  assert.match(app, /onRequestClose=\{\(\) => setFolderModalOpen\(false\)\}/);
  assert.match(app, /dismissOnBackdrop=\{false\}/);
});

test("live desktop folder controls expose direct create and rename with explicit save and cancel", () => {
  const component = app.slice(app.indexOf("function DesktopFolderNameDialog"), app.indexOf("export default function ProveItApp"));
  assert.match(app, /desktopLive \? "New folder" : "Manage Folders"/);
  assert.match(app, /aria-label=\{`Rename folder \$\{folder.name\}\x60\}/);
  assert.match(app, /folderModalOpen && !desktopLive/);
  assert.match(component, /type="submit" form="desktop-folder-name-form"/);
  assert.match(component, /onClick=\{dismiss\} disabled=\{busy\}>Cancel/);
  assert.match(component, /await onSave\(folder, trimmed\);\s+onDismiss\(\);/);
  assert.match(component, /role="alert"/);
  assert.doesNotMatch(component, /onBlur/);
});
