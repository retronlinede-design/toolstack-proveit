import test from "node:test";
import assert from "node:assert/strict";
import { cloneSnapshot, prepareCandidateView, safeCandidateViewError } from "./candidateViewData.js";
import { initializeDesktopSnapshot, readPilotWorkspace, readDiagnosticImages, setDesktopReadOnly, savePilotManagement, savePilotRecord } from "./runtime.js";
import { normalizeStoredCase } from "../../../../src/domain/caseNormalization.js";
const freeze = value => {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
function fixture() {
  return {syntheticOnly:false,readOnly:true, cases:Array.from({length:10},(_,i)=>({
    id:"test-case-"+i,name:"Generated case "+i,revision:i+1,folderId:i%2?"folder":"",createdAt:"2026-01-01",
    incidents:[{id:"incident-"+i,title:"Generated incident",date:"2026-01-01"}],
    tasks:[{id:"retired-"+i,title:"Generated retired task"}], evidence:[], documents:[], ledger:[], strategy:[], parties:[],issues:[],
  })),workspace:{folders:[{id:"folder",name:"Generated folder"}],quickCaptures:[],sequenceGroupMeta:{},selectedCaseId:null,activeTab:"overview"},images:[{id:"original"}]};
}
test("frozen native result reproduces the multi-case in-place sort failure; independent mutable views load every case without writes",async()=>{
  const original=freeze(fixture()), before=JSON.stringify(original);
  assert.throws(()=>original.cases.sort((a,b)=>b.revision-a.revision),TypeError);
  const old=globalThis.proveitFullApp;
  let calls=0;
  globalThis.proveitFullApp={snapshot:async()=>{calls++;throw Error("Read-only session must not resend snapshot.");}};
  try {
    initializeDesktopSnapshot(original);
    const view=await readPilotWorkspace();
    assert.equal(view.cases.length,10);
    const records=view.cases.sort((a,b)=>b.revision-a.revision).map(item=>normalizeStoredCase(item));
    assert.equal(records[0].revision,10);
    assert.equal(records.reduce((n,item)=>n+item.incidents.length+item.tasks.length,0),20);
    assert.deepEqual((await readPilotWorkspace()).cases.map(c=>c.id),original.cases.map(c=>c.id));
    assert.deepEqual(await readDiagnosticImages(),original.images);
    await assert.rejects(savePilotRecord({}),/Read-only/);
    await assert.rejects(savePilotManagement("createCase",{}),/Read-only/);
    assert.equal(calls,0);
    assert.equal(JSON.stringify(original),before);
  } finally {setDesktopReadOnly(false);globalThis.proveitFullApp=old;}
});
test("unsupported stored case is reported with fixed stage and ordinal, never skipped or mutated",()=>{
  const original=fixture();
  original.cases[2].name=""; const before=JSON.stringify(original);
  assert.throws(()=>prepareCandidateView(original),error=>safeCandidateViewError(error)==="VIEW_CASE_SHAPE-3");
  assert.equal(JSON.stringify(original),before);
  original.cases[2].name="Generated case";
  original.cases[2].category={private:"GENERATED PRIVATE VALUE"};
  assert.throws(()=>prepareCandidateView(original),error=>safeCandidateViewError(error)==="VIEW_CASE_NORMALIZATION-3");
  assert.equal(safeCandidateViewError({code:"UNTRUSTED",message:"GENERATED PRIVATE VALUE"}),"VIEW_OPEN");
  assert.equal(cloneSnapshot(freeze(fixture())).cases.length,10);
});

test("an independently imported renderer runtime recognizes the trusted candidate preload and loads the verified snapshot without startup state",async()=>{
  const original=freeze(fixture());
  const old=globalThis.proveitFullApp;
  let calls=0;
  globalThis.proveitFullApp={readOnly:true,snapshot:async()=>{calls++;return original;}};
  try {
    const separate=await import("./runtime.js?independent-renderer-runtime");
    assert.equal(separate.desktopReadOnly,true);
    const loaded=await separate.readPilotWorkspace();
    assert.equal(loaded.cases.length,10);
    assert.deepEqual(await separate.readDiagnosticImages(),original.images);
    await assert.rejects(separate.savePilotRecord({}),/Read-only/);
    await assert.rejects(separate.savePilotManagement("createCase",{}),/Read-only/);
    assert.equal(calls,1);
  } finally {globalThis.proveitFullApp=old;}
});

test("live renderer mode requires explicit trusted preload and sends only bounded record fields",async()=>{
  const old=globalThis.proveitFullApp;
  const snapshot={...fixture(),readOnly:false,liveWorkspace:true};
  let written,organized,copied,returned=0;
  globalThis.proveitFullApp={liveWorkspace:true,snapshot:async()=>freeze(snapshot),record:async request=>{written=request;return {case:{id:"test-case-0",revision:2}};},
    organize:async (action,payload)=>{organized={action,payload};return {case:{id:"test-case-0",revision:2}};},
    copyContext:async request=>{copied=request;return {baseRevision:request.baseRevision};},
    returnToDashboard:async()=>{returned++;return {cancelled:true};}};
  try{
    const live=await import("./runtime.js?live-renderer-runtime");
    assert.equal(live.desktopLive,true);assert.equal(live.desktopReadOnly,false);
    live.initializeDesktopSnapshot(snapshot);
    assert.equal((await live.readPilotWorkspace()).cases.length,10);
    await assert.rejects(live.savePilotManagement("deleteCase",{}),/not enabled/);
    const rename={caseId:"test-case-0",baseRevision:1,input:{name:"New case name"}};
    await live.savePilotManagement("case",rename);
    assert.deepEqual(organized,{action:"case",payload:rename});
    await live.savePilotManagement("navigation",{});
    const result=await live.savePilotRecord({caseId:"test-case-0",baseRevision:1,recordType:"incidents",recordId:null,input:{title:"Actual title",attachments:[],dataUrl:"not allowed",id:"not authoritative",legacy:"not forwarded"}});
    assert.equal(result.revision,2);assert.deepEqual(written.input,{title:"Actual title",attachments:[]});
    await live.savePilotRecord({caseId:"test-case-0",baseRevision:2,recordType:"documents",recordId:null,input:{title:"Actual document",attachments:[],documentDate:"2026-12-10",id:"not authoritative",basedOnEvidenceIds:["not enabled"],legacy:"not forwarded"}});
    assert.deepEqual(written.input,{title:"Actual document",documentDate:"2026-12-10",attachments:[]});
    await live.savePilotRecord({caseId:"test-case-0",baseRevision:2,recordType:"parties",recordId:null,input:{displayName:"Actual party",contact:{email:"generated@example.invalid",preferredMethod:"ignored",notes:"ignored"},address:{line1:"not exposed"},legacy:"not forwarded"}});
    assert.deepEqual(written.input,{displayName:"Actual party",contact:{email:"generated@example.invalid"}});
    assert.deepEqual(await live.copyDesktopCaseContext({id:"test-case-0",revision:2,description:"not forwarded"}),{baseRevision:2});
    assert.deepEqual(copied,{caseId:"test-case-0",baseRevision:2});
    assert.deepEqual(await live.returnToSecureDashboard(),{cancelled:true});assert.equal(returned,1);
    live.setDesktopReadOnly(true);
    await assert.rejects(live.copyDesktopCaseContext({id:"test-case-0",revision:2}),/not available/);
    await assert.rejects(live.returnToSecureDashboard(),/Close this window/);
    live.setDesktopReadOnly(false);
    await live.savePilotRecord({caseId:"test-case-0",baseRevision:2,recordType:"strategy",recordId:null,input:{title:"Actual Strategy",goalIds:["goal"],attachments:[],nextSteps:["Next"],legacy:"not forwarded"}});
    assert.deepEqual(written.input,{title:"Actual Strategy",goalIds:["goal"],attachments:[],nextSteps:["Next"]});
    await live.savePilotRecord({caseId:"test-case-0",baseRevision:2,recordType:"ledger",recordId:null,input:{label:"Actual payment",expectedAmount:"120.25",paidAmount:"80.10",differenceAmount:0,sourceTrackingRecordId:"not forwarded"}});
    assert.deepEqual(written.input,{label:"Actual payment",expectedAmount:"120.25",paidAmount:"80.10"});
    await assert.rejects(live.savePilotRecord({recordType:"goals",input:{}}),/not enabled in the encrypted desktop/);
    assert.throws(()=>live.initializeDesktopSnapshot({...snapshot,liveWorkspace:false}),/Live workspace/);
  }finally{globalThis.proveitFullApp=old;}
});
