import test from "node:test";
import assert from "node:assert/strict";
import { rmSync, realpathSync, readFileSync, mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASE_URL, CASE_PREFIX, installCaseHandlers, caseAssets, configureCaseSession } from "./caseViewSecurity.mjs";
import { RECORD_ID, IMAGE_ID, TITLES, validateCaseArgs } from "./caseWorkspace.mjs";
let controllerApi;
try { controllerApi = await import("./controller.mjs"); }
catch (error) { if (error.code !== "ERR_MODULE_NOT_FOUND" || !/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message)) throw error; }
const password = "throwaway-06b-generated-passphrase";
test("generated case view preserves prior records, previews exact original, rejects stale writes, and persists edit through independent reopen", { skip: !controllerApi }, async () => {
  let root, selected;
  let c = controllerApi.createSecureDesktopController({ chooseDirectory: async () => selected });
  const call = (action,...args) => c.caseView(action,...args);
  const matchCode = (code) => error => error.code === code;
  try {
    await assert.rejects(call("snapshot"),matchCode("LOCKED"));
    const created = await c.execute("create",password); root = join(realpathSync(tmpdir()),created.workspace); selected = root;
    await assert.rejects(call("prepare"),matchCode("LOCKED"));
    await c.execute("acknowledge");
    await c.execute("saveSample");
    const prepared = await call("prepare");
    assert.equal(prepared.case.incidents.length,2);
    assert.equal(prepared.case.evidence.length,1);
    assert.equal(prepared.originalCount,2);
    assert.equal(prepared.missingReferences,0);
    assert.equal(prepared.revision,2);
    assert.deepEqual(await call("prepare"), prepared);
    const original = await call("original",IMAGE_ID);
    assert.equal(original.verified,true); assert.match(original.text,/PROVEIT-06B-GENERATED-ORIGINAL/);
    await assert.rejects(call("original","unrelated"),matchCode("INVALID_REQUEST"));
    await assert.rejects(call("edit",{recordId:RECORD_ID,baseRevision:1,title:TITLES[1]}),matchCode("STALE_REVISION"));
    await assert.rejects(call("edit",{recordId:RECORD_ID,baseRevision:2,title:"arbitrary private text"}),matchCode("INVALID_REQUEST"));
    const before = await c.execute("checkpoint");
    const edited = await call("edit",{recordId:RECORD_ID,baseRevision:2,title:TITLES[1]});
    assert.equal(edited.revision,3);
    const expected = structuredClone(prepared.case); expected.revision=3; expected.incidents.find(x=>x.id===RECORD_ID).title=TITLES[1];
    assert.deepEqual(edited.case,expected);
    assert.deepEqual(await call("original",IMAGE_ID),original);
    assert.equal((await c.execute("restoreRecovery",created.recoveryKey)).restored.revision,before.revision);
    assert.deepEqual(await call("snapshot"),edited);
    await c.execute("lock");
    await assert.rejects(call("snapshot"),matchCode("LOCKED"));
    await c.close();
    c = controllerApi.createSecureDesktopController({ chooseDirectory:async()=>selected });
    await c.execute("choose"); await c.execute("unlockPassword",password);
    assert.deepEqual(await call("snapshot"),edited);
    assert.deepEqual(await call("original",IMAGE_ID),original);
    const db = readFileSync(join(root,"workspace.sqlite"));
    assert.equal(db.includes(Buffer.from(TITLES[1])),false);
    assert.equal(db.includes(Buffer.from(original.text)),false);
  } finally { await c.close(); if(root) rmSync(root,{recursive:true,force:true}); }
});
test("case renderer IPC is exact, bounded, and owner-frame only",async()=>{
  const frame={url:CASE_URL,parent:null}, contents={mainFrame:frame,isDestroyed:()=>false};
  const valid={sender:contents,senderFrame:frame}; const handlers=new Map();
  const ipc={handle:(k,v)=>handlers.set(k,v),removeHandler:k=>handlers.delete(k)};
  const calls=[]; const remove=installCaseHandlers(ipc,contents,{caseView:async(...a)=>{calls.push(a);return {ok:true};}});
  assert.equal(handlers.size,3);
  assert.equal((await handlers.get(CASE_PREFIX+"snapshot")({sender:{},senderFrame:frame})).code,"REJECTED_SENDER");
  assert.equal((await handlers.get(CASE_PREFIX+"snapshot")(valid,"extra")).code,"INVALID_REQUEST");
  assert.equal((await handlers.get(CASE_PREFIX+"original")(valid,"other")).code,"INVALID_REQUEST");
  assert.equal((await handlers.get(CASE_PREFIX+"edit")(valid,{recordId:RECORD_ID,title:TITLES[0],baseRevision:2,extra:true})).code,"INVALID_REQUEST");
  assert.equal(calls.length,0);
  assert.equal((await handlers.get(CASE_PREFIX+"snapshot")(valid)).ok,true);
  assert.throws(()=>validateCaseArgs("getAllCases",[]));
  remove(); assert.equal(handlers.size,0);
});
test("desktop protocol serves only bundled exact local assets and denies network or traversal",async()=>{
  const root=mkdtempSync(join(tmpdir(),"case-assets-"));
  try {
    mkdirSync(join(root,"assets"));
    writeFileSync(join(root,"index.html"),"<html></html>");
    writeFileSync(join(root,"assets","index-abc.js"),"//generated");
    writeFileSync(join(root,"assets","index-abc.css"),"/*generated*/");
    let filter, respond;
    configureCaseSession({setPermissionCheckHandler(){},setPermissionRequestHandler(){},setDevicePermissionHandler(){},webRequest:{onBeforeRequest(fn){filter=fn;}},on(){},protocol:{handle(_,fn){respond=fn;}}},caseAssets(root));
    assert.equal((await respond({url:CASE_URL,method:"GET"})).status,200);
    for(const url of ["https://example.com","file:///etc/passwd","proveit-case://workspace/../index.html",CASE_URL+"?anything"]){
      filter({url},result=>assert.equal(result.cancel,true));
      assert.equal((await respond({url,method:"GET"})).status,404);
    }
    assert.equal((await respond({url:CASE_URL,method:"POST"})).status,404);
  } finally {rmSync(root,{recursive:true,force:true});}
});
