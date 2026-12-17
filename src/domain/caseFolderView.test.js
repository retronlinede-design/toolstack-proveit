import test from "node:test";
import assert from "node:assert/strict";
import { casesForFolder, effectiveCaseFolderId } from "./caseFolderView.js";

test("all cases are discoverable independently of folder assignment, including missing folders", () => {
  const folders = [{id:"folder-a",name:"Test folder"}];
  const cases = [{id:"one",folderId:null},{id:"two",folderId:"folder-a"},{id:"three",folderId:"missing-folder"}];
  const initial = structuredClone(cases);
  assert.deepEqual(casesForFolder(cases,folders,"all"),cases);
  assert.deepEqual(casesForFolder(cases,folders,"folder-a"),[cases[1]]);
  assert.deepEqual(casesForFolder(cases,folders,"unfiled"),[cases[0],cases[2]]);
  assert.equal(effectiveCaseFolderId(cases[2],folders),"unfiled");
  assert.deepEqual(cases,initial);
});
