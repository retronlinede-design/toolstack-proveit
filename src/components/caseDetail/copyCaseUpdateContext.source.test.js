import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const caseDetail = readFileSync(new URL("../CaseDetail.jsx", import.meta.url), "utf8");
const button = readFileSync(new URL("./CopyCaseUpdateContextButton.jsx", import.meta.url), "utf8");

test("one-click copy is in the shared case toolbar adjacent to GPT Update", () => {
  const start = caseDetail.indexOf('<div className="case-toolbar-label">Analysis</div>');
  const toolbar = caseDetail.slice(start, start + 3400);
  assert.match(toolbar, /<CopyCaseUpdateContextButton key=\{\x60\$\{selectedCase\.id\}:\$\{selectedCase\.revision\}\x60\} caseItem=\{selectedCase\}/);
  assert.match(toolbar, /GPT Update/);
  assert.match(button, /Copy Case Update Context/);
  assert.match(button, /copyCaseUpdateContext\(caseItem, navigator\.clipboard\)/);
  assert.match(button, /role="status"/);
  assert.match(button, /Paste into your AI chat/);
});
