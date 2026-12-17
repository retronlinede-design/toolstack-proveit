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
  assert.equal(handlers.size,9);assert(!handlers.has(FULL_PREFIX+"saveCase"));
  assert.equal((await handlers.get(FULL_PREFIX+"snapshot")({sender:{},senderFrame:frame})).code,"REJECTED_SENDER");
  assert.equal((await handlers.get(FULL_PREFIX+"record")(sender,{caseId:CASE_ID})).code,"INVALID_REQUEST");
  assert.equal((await handlers.get(FULL_PREFIX+"snapshot")(sender,"extra")).code,"INVALID_REQUEST");
  assert.equal((await handlers.get(FULL_PREFIX+"stage")(sender,{caseId:CASE_ID,path:"C:/private.txt"})).code,"INVALID_REQUEST");
  assert.equal((await handlers.get(FULL_PREFIX+"discard")(sender,"extra")).code,"INVALID_REQUEST");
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
    configureCaseSession({setPermissionCheckHandler(){},setPermissionRequestHandler(){},setDevicePermissionHandler(){},webRequest:{onBeforeRequest(fn){filter=fn;}},on(){},protocol:{handle(_,fn){respond=fn;}}},caseAssets(root),{generatedImages:true});
    const response=await respond({url:CASE_URL,method:"GET"});
    const csp=response.headers.get("Content-Security-Policy");
    assert(csp.includes("img-src 'self' data:"));assert(csp.includes("frame-src 'none'"));assert(csp.includes("connect-src 'none'"));
    filter({url:"data:image/png;base64,AA==",resourceType:"image"},r=>assert.equal(r.cancel,false));
    filter({url:"data:image/png;base64,AA==",resourceType:"mainFrame"},r=>assert.equal(r.cancel,true));
    filter({url:"data:text/html;base64,AA==",resourceType:"image"},r=>assert.equal(r.cancel,true));
    filter({url:"file:///C:/Users/private.jpg",resourceType:"image"},r=>assert.equal(r.cancel,true));
  }finally{rmSync(root,{recursive:true,force:true});}
});
test("desktop renderer platform uses only bridge, memory preferences, and fails closed on generic writes",async()=>{
  const {workspaceRepository:repo}=await import("./full-app/repository.js");
  const runtime=await import("./full-app/runtime.js");
  const calls=[];
  globalThis.proveitFullApp={snapshot:async()=>{calls.push("snapshot");return{syntheticOnly:true,cases:[{id:CASE_ID,revision:1}],workspace:{folders:[]},images:[],diagnostics:{},inventory:{}};},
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
    assert.equal((await runtime.readPilotWorkspace()).cases[0].id,CASE_ID);
    assert.deepEqual(calls,["snapshot","incidents","snapshot"]);
    globalThis.proveitFullApp.snapshot=async()=>({cases:[],workspace:{folders:[]}});
    await assert.rejects(runtime.readPilotWorkspace(),/snapshot unavailable/);
    delete globalThis.proveitFullApp;
    await assert.rejects(repo.getAllCases(),/unavailable/);
  }finally{delete globalThis.proveitFullApp;}
});

test("generated file picker and encrypted form attachment transaction: cancel, tamper, save, append, reopen and restore", {skip:!api}, async()=>{
  const {createHash}=await import("node:crypto");
  const {readdirSync}=await import("node:fs");
  let root, selected, mode="all", pickerDir, chosenHashes={};
  let c=api.createSecureDesktopController({chooseDirectory:async()=>selected,chooseTestFiles:async({directory})=>{
    pickerDir=directory;
    const files=readdirSync(directory).sort();
    assert.deepEqual(files,["generated-test-document.docx","generated-test-image.png","generated-test-note.txt","generated-test-report.pdf"]);
    if(mode==="cancel")return [];
    if(mode==="outside")return [join(directory,"private.txt")];
    if(mode==="tamper"){const file=join(directory,files[0]);writeFileSync(file,Buffer.from("not generated"));return[file];}
    const selectedFiles=mode==="png"?files.filter(f=>f.endsWith(".png")):files;
    for(const name of selectedFiles) chosenHashes[name]=createHash("sha256").update(readFileSync(join(directory,name))).digest("hex");
    return selectedFiles.map(name=>join(directory,name));
  }});
  const run=(action,...args)=>c.fullView(action,...args);
  const context=(item,type,recordId=null)=>({caseId:item.id,baseRevision:item.revision,recordType:type,recordId});
  function form(item,attachments,old=null) {
    return intent(item,"evidence",{...structuredClone(defaults),...old,title:"Test selected file originals",description:"Generated attachment transaction",linkedIncidentIds:[RECORD_ID],
      evidenceType:"documented",attachments,files:attachments,availability:{physical:{hasOriginal:false,location:"",notes:""},digital:{hasDigital:!!attachments.length,files:attachments}}},old?.id||null);
  }
  try {
    const created=await c.execute("create",password);root=join(realpathSync(tmpdir()),created.workspace);selected=root;
    await c.execute("acknowledge");
    let start=await run("prepare"), item=start.cases[0], ctx=context(item,"evidence");
    const count=start.images.length;
    mode="outside";await assert.rejects(run("stage",ctx),code("TEST_FILE_ONLY"));
    mode="tamper";await assert.rejects(run("stage",ctx),code("TEST_FILE_ONLY"));
    mode="cancel";assert.deepEqual((await run("stage",ctx)).attachments,[]);
    assert.throws(()=>readFileSync(join(pickerDir,"generated-test-image.png")),/ENOENT/);
    mode="all";let staged=(await run("stage",ctx)).attachments;
    assert.equal(staged.length,4);assert(staged.every(a=>a.size>0&&!Object.hasOwn(a,"dataUrl")));
    assert.equal((await c.execute("status")).originalCount,count);
    assert.deepEqual((await run("snapshot")).cases,start.cases);
    for(const a of staged)await assert.rejects(run("original",a.storage.imageId),code("INVALID_REQUEST"));
    await run("discard");
    await assert.rejects(run("record",form(item,staged)),code("INVALID_ATTACHMENT"));
    staged=(await run("stage",ctx)).attachments;
    const malformed=structuredClone(staged);malformed[0].name="different.docx";
    await assert.rejects(run("record",form(item,malformed)),code("INVALID_ATTACHMENT"));
    await assert.rejects(run("record",form(item,[staged[0],staged[0]])),code("INVALID_ATTACHMENT"));
    await assert.rejects(run("record",{...form(item,staged),baseRevision:item.revision+1}),code("STALE_REVISION"));
    await assert.rejects(run("record",{...form(item,staged),input:{...form(item,staged).input,linkedIncidentIds:["unknown"]}}),code("INVALID_LINK"));
    assert.deepEqual((await run("snapshot")).cases,start.cases);
    assert.equal((await c.execute("status")).originalCount,count);
    const saved=await run("record",form(item,staged));item=saved.case;
    const id=saved.recordId;let evidence=item.evidence.find(x=>x.id===id);
    assert.equal(item.revision,start.cases[0].revision+1);
    assert.equal(evidence.attachments.length,4);
    assert(item.incidents.find(x=>x.id===RECORD_ID).linkedEvidenceIds.includes(id));
    const after=await run("snapshot");
    assert.equal(after.images.length,count+4);
    assert.equal(after.inventory.summary.missingReferences,0);
    assert.deepEqual((await c.execute("status")).sampleAttachments,{image:1,pdf:1,text:1,word:1});
    for(const a of evidence.attachments){
      const o=(await run("original",a.storage.imageId)).image;
      assert.equal(o.sha256,chosenHashes[a.name]);assert(o.dataUrl.startsWith("data:"+a.mimeType+";base64,"));
      assert.equal(Buffer.from(o.dataUrl.split(",")[1],"base64").length,a.size);
    }
    await assert.rejects(run("record",form(item,evidence.attachments.slice(1),evidence)),code("ATTACHMENTS_DISABLED"));
    mode="png";
    const more=(await run("stage",context(item,"evidence",id))).attachments;
    const edited=await run("record",form(item,[...evidence.attachments,...more],evidence));item=edited.case;
    evidence=item.evidence.find(x=>x.id===id);
    assert.equal(evidence.attachments.length,5);
    assert.deepEqual(evidence.attachments.slice(0,4),staged);
    const stable=await run("snapshot");
    assert.equal(stable.images.length,count+5);
    const backup=await c.execute("checkpoint");assert.equal(backup.backup.revision,item.revision);
    // Newer active data must survive an older independent recovered generation.
    const extra=await run("record",intent(item,"incidents",{...structuredClone(defaults),title:"Test after checkpoint"}));
    const recovery=await c.execute("restoreRecovery",created.recoveryKey);
    assert.equal(recovery.restored.revision,item.revision);
    assert.equal(recovery.restored.originalsVerified,count+5);
    assert.equal(recovery.restored.logicalMatch,true);
    assert.equal(recovery.revision,extra.case.revision);
    await c.execute("lock");await c.close();c=api.createSecureDesktopController({chooseDirectory:async()=>selected});
    await c.execute("choose");await c.execute("unlockPassword",password);
    const reopened=await run("prepare");
    assert.deepEqual(reopened.cases,[extra.case]);assert.deepEqual(reopened.images,stable.images);
    // No synthetic original marker in the actual encrypted DB.
    await c.execute("lock");
    assert(!readFileSync(join(root,"workspace.sqlite")).includes(Buffer.from("PROVEIT-07B-SYNTHETIC")));
  }finally{await c.close();if(root)rmSync(root,{recursive:true,force:true});}
});

test("attachment record transaction rolls back when the encrypted original insert fails after staging", {skip:!api}, async()=>{
  const {randomBytes,randomUUID}=await import("node:crypto");
  const {createEncryptedWorkspaceAdapter,WORKSPACE_KEY_FORMAT}=await import("../encryptedWorkspaceProvider.mjs");
  const {createAttachmentDraft}=await import("./generatedAttachments.mjs");
  const {executeFullAction}=await import("./fullWorkspace.mjs");
  const adapter=createEncryptedWorkspaceAdapter({format:WORKSPACE_KEY_FORMAT,vaultId:randomUUID(),databaseKey:randomBytes(32).toString("hex")});
  const paths=adapter.createDirectory(), vault=adapter.create(paths.databasePath);
  const draft=createAttachmentDraft(async({directory})=>[join(directory,"generated-test-note.txt")]);
  try {
    const initial=await executeFullAction(vault,draft,"prepare"), item=initial.cases[0];
    const ctx={caseId:CASE_ID,baseRevision:item.revision,recordType:"incidents",recordId:null};
    const staged=(await executeFullAction(vault,draft,"stage",ctx)).attachments;
    const conflicting=await vault.repository.getImageById(IMAGE_ID);
    const fault={...vault,repository:{...vault.repository,saveCasesAndImages:(cases,images,options)=>vault.repository.saveCasesAndImages(cases,[...images,conflicting],options)}};
    const request=intent(item,"incidents",{...structuredClone(defaults),title:"Test rollback",attachments:staged});
    await assert.rejects(executeFullAction(fault,draft,"record",request),/Attachment ID already exists/);
    assert.deepEqual(await vault.repository.getAllCases(),[item]);
    assert.equal(await vault.repository.getImageById(staged[0].storage.imageId),undefined);
    assert.equal(vault.verify().imageCount,initial.images.length);
    const saved=await executeFullAction(vault,draft,"record",request);
    assert.equal(saved.case.revision,item.revision+1);
    assert.equal(vault.verify().imageCount,initial.images.length+1);
  }finally{vault.close();rmSync(paths.root,{recursive:true,force:true});}
});

test("generated multi-case commands isolate case revisions, originals, folders and navigation across restore and reopen", {skip:!api}, async()=>{
  let root, selected;
  let c=api.createSecureDesktopController({chooseDirectory:async()=>selected,
    chooseTestFiles:async({directory})=>[join(directory,"generated-test-report.pdf")]});
  const run=(action,...args)=>c.fullView(action,...args);
  const metadata={name:"Test second case",category:"work",description:"Generated description",notes:"Generated notes"};
  const request=(item,recordType,input,recordId=null)=>({caseId:item.id,baseRevision:item.revision,recordType,recordId,input});
  try {
    const created=await c.execute("create",password);root=join(realpathSync(tmpdir()),created.workspace);selected=root;
    await c.execute("acknowledge");
    const initial=await run("prepare"), first=structuredClone(initial.cases[0]);
    await assert.rejects(run("case",{caseId:null,baseRevision:null,input:{...metadata,name:"Private case"}}),code("INVALID_REQUEST"));
    let item=(await run("case",{caseId:null,baseRevision:null,input:metadata})).case;
    assert.notEqual(item.id,CASE_ID);assert.equal(item.revision,1);assert.equal(item.name,metadata.name);
    const originalSecond=structuredClone(item);
    const folder=(await run("folder",{folderId:null,input:{name:"Test folder",description:"Generated folder",color:"#123456"}})).workspace.folders.find(f=>f.name==="Test folder");
    assert(folder);
    const editedFolder=(await run("folder",{folderId:folder.id,input:{name:"Test renamed folder",description:"Generated folder updated",color:"#654321"}})).workspace.folders.find(f=>f.id===folder.id);
    assert.equal(editedFolder.name,"Test renamed folder");
    const patched=(await run("folder",{folderId:folder.id,input:{description:"Generated folder patch"}})).workspace.folders.find(f=>f.id===folder.id);
    assert.equal(patched.name,editedFolder.name);assert.equal(patched.color,editedFolder.color);assert.equal(patched.description,"Generated folder patch");
    await assert.rejects(run("assignFolder",{caseId:item.id,baseRevision:item.revision,folderId:"unknown"}),code("INVALID_REQUEST"));
    item=(await run("assignFolder",{caseId:item.id,baseRevision:item.revision,folderId:folder.id})).case;
    assert.equal(item.folderId,folder.id);
    await assert.rejects(run("case",{caseId:item.id,baseRevision:originalSecond.revision,input:metadata}),code("STALE_REVISION"));
    item=(await run("case",{caseId:item.id,baseRevision:item.revision,input:{...metadata,name:"Test second case revised"}})).case;
    const parties=await import("../../../src/components/caseDetail/partiesViewHelpers.js");
    const partyInput=parties.formToPartyInput({...parties.createEmptyPartyForm?.(),displayName:"Test party",entityType:"person",roles:["witness"],status:"active",confidentiality:"normal"});
    // Form helpers emit a restricted native party input with no renderer ID.
    for(const k of Object.keys(partyInput)) if(partyInput[k]===undefined)delete partyInput[k];
    const party=await run("record",request(item,"parties",partyInput));
    item=party.case;assert.equal(item.parties[0].displayName,"Test party");
    item=(await run("record",request(item,"parties",{...partyInput,displayName:"Test party edited"},party.recordId))).case;
    assert.equal(item.parties[0].displayName,"Test party edited");
    const ctx={caseId:item.id,baseRevision:item.revision,recordType:"documents",recordId:null};
    const staged=(await run("stage",ctx)).attachments;assert.equal(staged.length,1);
    const documentForm={id:"",title:"Test document",category:"other",documentDate:"2026-01-16",source:"Generated source",summary:"Generated summary",textContent:"Generated content",attachments:staged,linkedRecordIds:[],linkedPartyIds:[party.recordId],basedOnEvidenceIds:[],sequenceGroup:""};
    await assert.rejects(run("record",request(item,"documents",{...documentForm,linkedRecordIds:[RECORD_ID]})),code("INVALID_LINK"));
    const doc=await run("record",request(item,"documents",documentForm));item=doc.case;
    assert.equal(item.documents[0].attachments[0].storage.imageId,staged[0].storage.imageId);
    assert.equal((await run("original",staged[0].storage.imageId)).image.verified,true);
    item=(await run("record",request(item,"documents",{...item.documents[0],title:"Test document edited"},doc.recordId))).case;
    assert.equal(item.documents[0].title,"Test document edited");
    const strategyForm={...structuredClone(defaults),title:"Test strategy",strategyType:"analysis",ownerPartyId:party.recordId,linkedRecordIds:[doc.recordId],linkedPartyIds:[party.recordId]};
    const strategy=await run("record",intent(item,"strategy",strategyForm));item=strategy.case;
    assert.equal(item.strategy[0].title,"Test strategy");
    item=(await run("record",intent(item,"strategy",{...strategyForm,...item.strategy[0],title:"Test strategy edited"},strategy.recordId))).case;
    assert.equal(item.strategy[0].title,"Test strategy edited");
    const ledgerForm={id:"",category:"other",subType:"",label:"Test ledger",period:"",expectedAmount:"120",paidAmount:"20",currency:"EUR",dueDate:"",paymentDate:"",status:"planned",method:"bank_transfer",reference:"",counterparty:"",proofType:"other",proofStatus:"missing",notes:"",batchLabel:"",groupMode:"none",linkedRecordIds:[doc.recordId],linkedPartyIds:[party.recordId]};
    const ledger=await run("record",request(item,"ledger",ledgerForm));item=ledger.case;
    assert.equal(item.ledger[0].expectedAmount,120);assert.equal(item.ledger[0].paidAmount,20);
    item=(await run("record",request(item,"ledger",{...ledgerForm,id:ledger.recordId,paidAmount:"50"},ledger.recordId))).case;
    assert.equal(item.ledger[0].paidAmount,50);
    await assert.rejects(run("navigation",{selectedCaseId:item.id,activeTab:"unknown"}),code("INVALID_REQUEST"));
    await run("navigation",{selectedCaseId:item.id,activeTab:"ledger"});
    const snapshot=await run("snapshot");
    assert.deepEqual(snapshot.cases.find(x=>x.id===CASE_ID),first);
    assert.deepEqual(snapshot.cases.find(x=>x.id===item.id),item);
    assert.equal(snapshot.images.length,initial.images.length+1);
    assert.equal(snapshot.workspace.selectedCaseId,item.id);
    assert.equal(snapshot.workspace.activeTab,"ledger");
    assert.equal(snapshot.workspace.folders.find(f=>f.id===folder.id).name,"Test renamed folder");
    const status=await c.execute("status");assert.equal(status.caseCount,2);assert.equal(status.folderCount,snapshot.workspace.folders.length);
    assert.equal(status.recordCounts.documents,1);assert.equal(status.recordCounts.parties,1);
    assert.deepEqual(status.savedCases.find(x=>x.id===item.id),{id:item.id,name:item.name,revision:item.revision,folderId:folder.id,folderName:"Test renamed folder"});
    const {casesForFolder}=await import("../../../src/domain/caseFolderView.js");
    assert.deepEqual(casesForFolder(snapshot.cases,snapshot.workspace.folders,"all"),snapshot.cases);
    assert.deepEqual(casesForFolder(snapshot.cases,snapshot.workspace.folders,folder.id),[item]);
    const checkpoint=await c.execute("checkpoint");assert.equal(checkpoint.backup.verified,true);
    assert.deepEqual(checkpoint.backup.caseRevisions,status.caseRevisions);
    assert.equal(checkpoint.backup.workspaceRevision,status.workspaceRevision);
    const restored=await c.execute("restorePassword",password);
    assert.equal(restored.restored.logicalMatch,true);assert.equal(restored.restored.caseCount,2);assert.equal(restored.restored.originalsVerified,snapshot.images.length);
    assert.deepEqual(restored.restored.caseRevisions,status.caseRevisions);
    await c.execute("lock");await c.close();c=api.createSecureDesktopController({chooseDirectory:async()=>selected});
    await c.execute("choose");await c.execute("unlockPassword",password);
    const reopened=await run("prepare");
    assert.deepEqual(reopened.cases,snapshot.cases);assert.deepEqual(reopened.workspace,snapshot.workspace);
    assert.deepEqual((await c.execute("status")).savedCases,status.savedCases);assert.deepEqual(reopened.images,snapshot.images);
  } finally {await c.close();if(root)rmSync(root,{recursive:true,force:true});}
});
