import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync, rmSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateFullArgs } from "./fullWorkspace.mjs";
import { installFullHandlers, FULL_PREFIX } from "./fullAppSecurity.mjs";
import { CASE_ID, RECORD_ID, IMAGE_ID } from "./caseWorkspace.mjs";
import { CASE_URL, caseAssets, configureCaseSession } from "./caseViewSecurity.mjs";
import { runAttachmentIntegrityCheck } from "../../../src/diagnostics/caseDiagnostics.js";
import { prepareRecordFormForSave } from "../../../src/domain/recordFormDomain.js";
let api;
try {api=await import("./controller.mjs");}
catch(error){if(error.code!=="ERR_MODULE_NOT_FOUND"||!/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message))throw error;}
const password="throwaway-07a-generated-passphrase";
const code=expected=>error=>error.code===expected;
const defaults={title:"",date:"2026-01-16",description:"",notes:"",attachments:[],linkedRecordIds:[],linkedPartyIds:[],linkedIncidentIds:[],linkedEvidenceIds:[],evidenceStatus:"needs_evidence",linkedIncidentRefs:[],isMilestone:false,importance:"unreviewed",relevance:"medium",status:"needs_review",usedIn:[],reviewNotes:"",evidenceRole:"OTHER",evidenceType:"",sequenceGroup:"",strategyType:"",objective:"",rationale:"",desiredOutcome:"",priority:"",reviewDate:"",decisionStatus:"",ownerPartyId:"",assumptions:[],risks:[],nextSteps:[],functionSummary:"",sourceType:"other",capturedAt:"",availability:{physical:{hasOriginal:false,location:"",notes:""},digital:{hasDigital:false,files:[]}},createFollowUpTask:false,followUpTaskTitle:""};
function intent(item,type,form,recordId=null){
  return {caseId:item.id,baseRevision:item.revision,recordType:type,recordId,input:prepareRecordFormForSave(form,type,item.parties)};
}
test("full desktop application intent: real domain create/link/edit, preserved original, backup/lock/reopen", {skip:!api}, async()=>{
  let root, selected;
  let c=api.createSecureDesktopController({chooseDirectory:async()=>selected});
  const run=(action,...args)=>c.fullView(action,...args);
  try {
    await assert.rejects(run("snapshot"),code("LOCKED"));
    const created=await c.execute("create",password);root=join(realpathSync(tmpdir()),created.workspace);selected=root;
    await c.execute("acknowledge");await c.execute("saveSample");
    const prior=await c.caseView("prepare");
    const prepared=await run("prepare");let item=prepared.cases[0];
    assert.equal(item.id,CASE_ID);assert.equal(item.incidents.length,prior.case.incidents.length);
    assert.equal(item.evidence.length,1);assert.equal(prepared.images.length,2);
    assert.equal(runAttachmentIntegrityCheck({cases:prepared.cases,images:prepared.images}).orphanedRecordReferences.length,0);
    assert.deepEqual((await run("prepare")).cases,[item]);
    const original=await run("original",IMAGE_ID);assert.equal(original.image.verified,true);
    const start=item.revision;
    const form={...structuredClone(defaults),title:"Test delivery record",description:"Synthetic description"};
    const req=intent(item,"incidents",form);
    const createdIncident=await run("record",req);item=createdIncident.case;
    assert.equal(item.revision,start+1);assert.equal(item.incidents.length,prior.case.incidents.length+1);
    const inc=createdIncident.recordId;
    assert.equal(item.incidents.find(x=>x.id===inc).description,"Synthetic description");
    await assert.rejects(run("record",req),code("STALE_REVISION"));
    // Actual form open spreads defaults/current record including a legacy files alias.
    const old=item.incidents.find(x=>x.id===RECORD_ID);
    const edited=await run("record",intent(item,"incidents",{...structuredClone(defaults),...old,files:[],title:"Generated delivery incident — revised in application"},old.id));
    item=edited.case;assert.equal(item.incidents.find(x=>x.id===RECORD_ID).title,"Generated delivery incident — revised in application");
    const evidenceForm={...structuredClone(defaults),title:"Test evidence note",description:"Synthetic corroboration",linkedIncidentIds:[inc],evidenceType:"observed"};
    const createdEvidence=await run("record",intent(item,"evidence",evidenceForm));item=createdEvidence.case;
    assert.equal(item.evidence.length,2);assert(item.incidents.find(x=>x.id===inc).linkedEvidenceIds.includes(createdEvidence.recordId));
    const ev=item.evidence.find(x=>x.id===createdEvidence.recordId);
    assert.deepEqual(ev.linkedIncidentIds,[inc]);
    const storedEvidence=item.evidence.find(x=>x.id==="generated-06b-evidence");
    const evidenceEdit=await run("record",intent(item,"evidence",{...structuredClone(defaults),...storedEvidence,files:storedEvidence.availability.digital.files,title:"Generated observation file revised"},storedEvidence.id));
    item=evidenceEdit.case;
    assert.deepEqual(item.evidence.find(x=>x.id===storedEvidence.id).attachments,storedEvidence.attachments);
    const stable=structuredClone(item);
    const invalid=[{...intent(item,"incidents",form),caseId:"other"},
      intent(item,"incidents",{...form,title:"Private entry"}),
      intent(item,"incidents",{...form,attachments:[{id:"bad",dataUrl:"data:text/plain;base64,YQ=="}]}),
      intent(item,"incidents",{...form,linkedEvidenceIds:["missing"]}),
      intent(item,"ledger",form),
      intent(item,"incidents",{...form,createFollowUpTask:true}),
      intent(item,"incidents",{...form,attachments:[{id:"new",storage:{imageId:IMAGE_ID,type:"indexeddb"}}]}),
      intent(item,"incidents",{...form,...item.incidents.find(x=>x.id===RECORD_ID),attachments:[]},RECORD_ID)];
    for(const bad of invalid)await assert.rejects(run("record",bad));
    await assert.rejects(run("original","unrelated"),code("INVALID_REQUEST"));
    await assert.rejects(run("deleteCase",CASE_ID),code("INVALID_REQUEST"));
    assert.deepEqual((await run("snapshot")).cases,[stable]);
    assert.deepEqual(await run("original",IMAGE_ID),original);
    const checkpoint=await c.execute("checkpoint");assert.equal(checkpoint.backup.verified,true);
    const restore=await c.execute("restoreRecovery",created.recoveryKey);assert.equal(restore.restored.verified,true);
    await c.execute("lock");await assert.rejects(run("snapshot"),code("LOCKED"));
    await c.close();c=api.createSecureDesktopController({chooseDirectory:async()=>selected});
    await c.execute("choose");await c.execute("unlockPassword",password);
    assert.deepEqual((await run("prepare")).cases,[stable]);
    assert.deepEqual(await run("original",IMAGE_ID),original);
    assert(!readFileSync(join(root,"workspace.sqlite")).includes(Buffer.from("Synthetic corroboration")));
  }finally{await c.close();if(root)rmSync(root,{recursive:true,force:true});}
});
test("full view IPC denies generic writes, untrusted frame and malformed intent",async()=>{
  const frame={url:CASE_URL,parent:null}, contents={mainFrame:frame,isDestroyed:()=>false}, sender={sender:contents,senderFrame:frame};
  const calls=[],handlers=new Map();
  const remove=installFullHandlers({handle:(k,v)=>handlers.set(k,v),removeHandler:k=>handlers.delete(k)},contents,{fullView:async(...a)=>{calls.push(a);return{ok:true};}});
  assert.equal(handlers.size,3);assert(!handlers.has(FULL_PREFIX+"saveCase"));
  assert.equal((await handlers.get(FULL_PREFIX+"snapshot")({sender:{},senderFrame:frame})).code,"REJECTED_SENDER");
  assert.equal((await handlers.get(FULL_PREFIX+"record")(sender,{caseId:CASE_ID})).code,"INVALID_REQUEST");
  assert.equal((await handlers.get(FULL_PREFIX+"snapshot")(sender,"extra")).code,"INVALID_REQUEST");
  assert.equal(calls.length,0);
  assert.equal((await handlers.get(FULL_PREFIX+"snapshot")(sender)).ok,true);
  assert.throws(()=>validateFullArgs("prepare",[1]),code("INVALID_REQUEST"));
  remove();assert.equal(handlers.size,0);
});
test("local app protocol supports exact bundled PNG asset and rejects external resources",async()=>{
  const root=mkdtempSync(join(tmpdir(),"full-app-assets-"));try{
    mkdirSync(join(root,"assets"));writeFileSync(join(root,"index.html"),"<html></html>");
    for(const name of ["index-a.js","index-a.css","logo-a.png"])writeFileSync(join(root,"assets",name),"test");
    let filter, respond;
    configureCaseSession({setPermissionCheckHandler(){},setPermissionRequestHandler(){},setDevicePermissionHandler(){},webRequest:{onBeforeRequest(fn){filter=fn;}},on(){},protocol:{handle(_,fn){respond=fn;}}},caseAssets(root));
    assert.equal((await respond({url:"proveit-case://workspace/assets/logo-a.png",method:"GET"})).headers.get("Content-Type"),"image/png");
    filter({url:"https://example.com/logo.png"},r=>assert.equal(r.cancel,true));
  }finally{rmSync(root,{recursive:true,force:true});}
});
test("desktop renderer platform uses only bridge, memory preferences, and fails closed on generic writes",async()=>{
  const {workspaceRepository:repo}=await import("./full-app/repository.js");
  const runtime=await import("./full-app/runtime.js");
  const calls=[];
  globalThis.proveitFullApp={snapshot:async()=>{calls.push("snapshot");return{cases:[{id:CASE_ID,revision:1}],workspace:{},images:[],diagnostics:{},inventory:{}};},
    record:async request=>{calls.push(request.recordType);return{case:{id:CASE_ID,revision:2}};}};
  try {
    assert.equal((await repo.getAllCases())[0].id,CASE_ID);
    await assert.rejects(repo.saveCase({id:CASE_ID}),/Not enabled/);
    await assert.rejects(repo.saveImage({id:IMAGE_ID}),/Not enabled/);
    await assert.rejects(repo.deleteCase(CASE_ID),/Not enabled/);
    await assert.rejects(repo.readBackupSnapshot(),/Not enabled/);
    runtime.seedWorkspace({folders:[{id:"generated-folder"}],activeTab:"evidence"});
    assert.equal(runtime.localStorage.getItem("toolstack.proveit.v1.activeTab"),"evidence");
    assert.equal(runtime.sessionStorage.getItem("toolstack.proveit.v1.activeTab"),null);
    assert.equal((await runtime.savePilotRecord({recordType:"incidents"})).revision,2);
    assert.deepEqual(calls,["snapshot","incidents"]);
    delete globalThis.proveitFullApp;
    await assert.rejects(repo.getAllCases(),/unavailable/);
  }finally{delete globalThis.proveitFullApp;}
});
