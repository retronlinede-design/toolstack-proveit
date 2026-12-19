import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync,mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync,renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { buildFullBackupAllPayload } from "../../../src/backup/fullBackup.js";
import { inspectMigrationFile } from "./migrationCheck.mjs";
let work,migration,controllerModule,security;
try{work=await import("./workingWorkspace.mjs");migration=await import("./migrationCandidate.mjs");controllerModule=await import("./controller.mjs");security=await import("./security.mjs");}
catch(error){if(error.code!=="ERR_MODULE_NOT_FOUND"||!/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message))throw error;}
const password="generated-10a-working-passphrase";
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const fingerprint=dir=>Object.fromEntries(readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()).map(x=>[x.name,hash(join(dir,x.name))]));
const rejectCode=(promise,code)=>assert.rejects(promise,error=>error.code===code);
async function setup(root,scale=false,supplemental=false,strategy=false,ledger=false){
  const paths=Object.fromEntries(["original","migrationBackup","working","workingBackup","recovery"].map(name=>[name,join(root,name)]));
  for(const path of Object.values(paths))mkdirSync(path);
  const a=(id,imageId)=>({id,name:"Generated original",storage:{type:"indexeddb",imageId}});
  const cases=[
    {id:"private-case-a",name:"PRIVATE GENERATED CASE A",revision:8,incidents:[{id:"inc",title:"PRIVATE INCIDENT",legacyRecordExtension:{retain:"original"},linkedEvidenceIds:[]}],documents:[{id:"doc",title:"PRIVATE DOCUMENT",attachments:[a("a","image-a")]}],tasks:[{id:"task",title:"Generated missing",attachments:[a("b","absent")]}],legacyCustomField:{notes:"Retain exactly"}},
    {id:"private-case-b",name:"PRIVATE GENERATED CASE B",revision:3,privacyLock:{pin:"1234"},evidence:[{id:"evidence",title:"PRIVATE EVIDENCE",attachments:[a("c","image-b")]}]},
  ];
  if(supplemental){
    Object.assign(cases[0].documents[0],{title:" PRIVATE DOCUMENT ",category:"legal",documentDate:"2026-01-15",source:"Generated source",linkedRecordIds:["inc"],linkedPartyIds:["party"],sequenceGroup:"Legacy file group",legacyDocumentExtension:{preserve:"exactly"}});
    cases[0].documents.push({id:"tracking",title:"Generated tracking record",textContent:"[TRACK RECORD]\nlegacy custom metadata",legacyField:"unchanged"});
    cases[0].parties=[{id:"party",displayName:"Generated existing party",entityType:"person",aliases:["One, Two","Other"],roles:["witness"],tags:["Existing, tag"],contact:{email:"generated@example.invalid",phone:"123",website:"",preferredMethod:"post",notes:"Hidden contact notes",legacyContact:"keep"},address:{line1:"Generated address",legacyAddress:"keep"},legacyPartyExtension:{retain:true}}];
  }
  if(strategy){
    cases[0].goals=[{id:"goal",title:"Generated outcome"}];
    cases[0].strategy=[{id:"str",title:" Generated existing Strategy ",description:"Legacy description",
      date:"2026-01-15",status:"open",ownerPartyId:"old-owner",goalIds:["goal"],assumptions:[" Retain spacing "],
      attachments:[a("strategy-file","image-a")],linkedRecordIds:["inc"],legacyStrategyExtension:{retain:true}}];
  }
  if(ledger){
    cases[0].ledger=[{id:"l1",label:" Generated rent ",category:"rent",currency:"CHF",expectedAmount:850,paidAmount:400,
      differenceAmount:450,dueDate:"2026-02-05",reference:"retained",linkedRecordIds:["doc"],legacyLedgerExtension:{retain:true}},
      {id:"tracking__derived__0",label:"Generated tracked payment",expectedAmount:15,paidAmount:15,sourceTrackingRecordId:"tracking"}];
  }
  for(const item of cases){
    item.createdAt=item.updatedAt="2026-01-15T09:00:00.000Z";
    for(const type of ["incidents","evidence","documents","tasks"])for(const record of item[type]||[]){record.date="2026-01-15";record.createdAt=record.updatedAt=item.createdAt;}
  }
  let payload;
  if(scale){
    const generated=Array.from({length:10},(_,i)=>({id:"generated-scale-case-"+i,name:"Generated scale case "+i,revision:i+1,documents:[],tasks:[]}));
    for(let i=0;i<157;i++)generated[i%10].documents.push({id:"doc-"+i,title:"Generated document",attachments:[{id:"ref-"+i,name:"Generated binary",size:1500000,storage:{type:"indexeddb",imageId:"image-"+i%81}}]});
    generated[0].tasks.push({id:"missing-task",title:"Generated missing",attachments:[a("missing","absent")]});
    payload=await buildFullBackupAllPayload({cases:generated,folders:Array.from({length:4},(_,i)=>({id:"folder-"+i,name:"Generated folder "+i}))},
      {getImageById:async id=>id==="absent"?undefined:{dataUrl:"data:application/octet-stream;base64,"+Buffer.alloc(1500000,Number(id.slice(6))+1).toString("base64")}});
  }else{
    payload=await buildFullBackupAllPayload({cases,folders:Array.from({length:4},(_,i)=>({id:"folder-"+i,name:"Generated folder "+i}))},
      {getImageById:async id=>({"image-a":{dataUrl:"data:text/plain;base64,QUxQSEE="},"image-b":{dataUrl:"data:text/plain;base64,QkVUQQ=="}}[id])});
  }
  const sourcePath=join(root,"source.json");writeFileSync(sourcePath,JSON.stringify(payload));payload=null;
  const checked=await inspectMigrationFile(sourcePath);
  const plan=await migration.prepareCandidateMigration({sourcePath,sourceSha256:checked.fileSha256,password,confirm:async()=>true,
    chooseDestination:async purpose=>purpose==="migration-workspace"?paths.original:paths.migrationBackup});
  return {...paths,created:await migration.migrateCandidate(plan),identity:plan.recoveryIdentity};
}
const moduleUrl=new URL("./workingWorkspace.mjs",import.meta.url).href;
function child(path,save=false){
  // Separate native process, same generated credential. Never use real keys in
  // command-line args or environment variables. This fixture is generated.
  return spawn(process.execPath,["--input-type=module","-e",
    `import * as work from ${JSON.stringify(moduleUrl)};
    try {const session=await work.openWorkingCopy(process.env.TEST_PATH,{password:process.env.TEST_PASSWORD});
      if(process.env.TEST_SAVE==="1"){await work.saveWorkingValidation(session,false);console.log("COMMITTED");setInterval(()=>{},1000);}
      else{work.closeWorkingCopy(session);console.log("OPENED");}
    }catch(error){console.log(error.code||"FAILED");}`],{env:{...process.env,TEST_PATH:path,TEST_PASSWORD:password,TEST_SAVE:save?"1":"0"},stdio:["ignore","pipe","pipe"]});
}
async function resultOf(process){
  let out="";process.stdout.on("data",chunk=>out+=chunk);
  const [code]=await once(process,"exit");
  assert.equal(code,0);return out.trim();
}
async function committed(process){
  let out="";
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("Child commit timed out")),15000);
    process.stdout.on("data",chunk=>{out+=chunk;if(out.includes("COMMITTED")){clearTimeout(timer);resolve();}});
    process.once("exit",()=>{clearTimeout(timer);reject(new Error("Child stopped before commit: "+out));});
  });
}
test("real writable copy, exclusive writer, atomic validation save/edit and independent post-edit backup recovery",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-real-working-generated-"));
  let ctl,remove,second;
  try{
    const f=await setup(root),source=f.created.backupPath,original=f.created.workspacePath;
    const sourceBefore=fingerprint(source),originalBefore=fingerprint(original);
    let pickedWorking,pickedBackup,copied;
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>source,chooseWorking:async()=>pickedWorking,chooseWorkingBackup:async()=>pickedBackup,
      chooseDestination:async purpose=>purpose==="working-workspace"?f.working:purpose==="working-backup"?f.workingBackup:f.recovery,
      copyToClipboard:value=>{copied=value;}});
    const handlers=new Map(),frame={url:security.PILOT_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
    const event={sender:contents,senderFrame:frame};
    remove=security.installSecureHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,ctl);
    const invoke=(action,...args)=>handlers.get(security.CHANNEL_PREFIX+action)(event,...args);
    assert.equal((await invoke("createWorkingPassword","wrong-generated-passphrase")).code,"WORKING_CREDENTIAL");
    assert.deepEqual(readdirSync(f.working),[]);
    const locked=await invoke("createWorkingPassword",password);
    assert.equal(locked.error,undefined);
    assert.equal(locked.working.state,"locked");assert.equal(locked.working.summary,undefined);
    pickedWorking=locked.working.workspacePath;
    assert.equal((await invoke("chooseCandidate")).code,"WORKING_CLOSE_FIRST");
    assert.equal((await invoke("saveWorkingValidation")).code,"WORKING_LOCKED");
    let opened=await invoke("unlockWorkingRecovery",f.identity);
    assert.equal(opened.error,undefined);
    let summary=opened.working.summary;
    assert.equal(summary.caseCount,2);assert.equal(summary.originalCount,2);assert.equal(summary.missingReferences,1);
    assert.equal(summary.logicalSha256,f.created.result.logicalSha256);assert.equal(summary.writerLocked,true);
    assert.equal(summary.initialCopyMatch,true);
    const baseline=await ctl.workingView("snapshot");
    assert.equal(baseline.readOnly,true);assert.equal(baseline.syntheticOnly,false);
    await assert.rejects(ctl.workingView("record",{}),/INVALID_REQUEST/);
    assert.equal(await resultOf(child(pickedWorking)),"WORKING_BUSY");
    await rejectCode(work.openWorkingCopy(pickedWorking,{password}),"WORKING_BUSY");
    assert.equal(await resultOf(child(pickedWorking)),"WORKING_BUSY");
    // Disallow any backup or writes on the original migration candidate.
    await rejectCode(work.openWorkingCopy(original,{password}),"WORKING_FOLDER");
    const saved=await invoke("saveWorkingValidation");
    assert.equal(saved.error,undefined);summary=saved.working.summary;
    assert.equal(summary.caseCount,3);assert.equal(summary.originalCount,3);
    assert.equal(summary.missingReferences,1);assert.equal(summary.workspaceRevision,2);
    assert.equal(summary.validation.revision,1);assert.equal(summary.initialCopyMatch,false);
    const savedAgain=await invoke("saveWorkingValidation");
    assert.equal(savedAgain.working.summary.logicalSha256,summary.logicalSha256);
    const edited=await invoke("editWorkingValidation");
    assert.equal(edited.error,undefined);summary=edited.working.summary;
    assert.equal(summary.validation.revision,2);assert.equal(summary.validation.reviewed,true);assert.equal(summary.workspaceRevision,3);
    const editedAgain=await invoke("editWorkingValidation");
    assert.equal(editedAgain.working.summary.logicalSha256,summary.logicalSha256);
    const after=await ctl.workingView("snapshot");
    assert.deepEqual(after.cases.filter(x=>x.id.startsWith("private-")),baseline.cases);
    assert.deepEqual(after.images.filter(x=>x.id.startsWith("image-")),baseline.images);
    assert.equal((await invoke("checkpointWorkingPassword","wrong-generated-passphrase")).code,"WORKING_CREDENTIAL");
    assert.deepEqual(readdirSync(f.workingBackup),[]);
    const backed=await invoke("checkpointWorkingPassword",password);
    assert.equal(backed.error,undefined);
    assert.equal(backed.working.summary.backup.current,true);assert.equal(backed.working.summary.backup.independentUnlock,true);
    pickedBackup=backed.working.backupPath;
    assert.equal((await work.verifyWorkingBackup(pickedBackup)).manifest.logicalSha256,summary.logicalSha256);
    const backupBefore=fingerprint(pickedBackup);
    await invoke("copyWorkingResult");
    assert.equal(JSON.parse(copied).workspaceRevision,3);
    for(const secret of [password,f.identity,root,"PRIVATE GENERATED CASE A","private-case-a"])assert.ok(!copied.includes(secret));
    assert.deepEqual(fingerprint(source),sourceBefore);assert.deepEqual(fingerprint(original),originalBefore);
    await invoke("lockWorking");
    assert.equal((await invoke("status")).working.summary,undefined);
    assert.equal(await resultOf(child(pickedWorking)),"OPENED");
    remove();remove=undefined;await ctl.close();ctl=undefined;
    second=await work.openWorkingCopy(pickedWorking,{password});
    assert.equal(work.workingSummary(second).logicalSha256,summary.logicalSha256);
    work.closeWorkingCopy(second);second=undefined;
    renameSync(pickedWorking,pickedWorking+"-offline");renameSync(original,original+"-offline");
    ctl=controllerModule.createSecureDesktopController({chooseWorkingBackup:async()=>pickedBackup,chooseDestination:async()=>f.recovery});
    assert.equal((await ctl.execute("recoverWorkingRecovery",f.identity)).working.state,"locked");
    opened=await ctl.execute("unlockWorkingRecovery",f.identity);
    assert.equal(opened.working.summary.placement.kind,"independent-working-recovery");
    assert.equal(opened.working.summary.logicalSha256,summary.logicalSha256);assert.equal(opened.working.summary.validation.reviewed,true);
    assert.deepEqual(fingerprint(pickedBackup),backupBefore);assert.deepEqual(fingerprint(source),sourceBefore);
    assert.deepEqual(fingerprint(original+"-offline"),originalBefore);
  }finally{remove?.();await ctl?.close();work.closeWorkingCopy(second);rmSync(root,{recursive:true,force:true});}
});

test("abrupt separate-process exit releases OS writer guard and preserves committed WAL data",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-real-working-crash-generated-"));
  let subprocess,session;
  try{
    const f=await setup(root);
    const created=await work.createWorkingCopy({selected:f.created.backupPath,destination:f.working,credentials:{password}});
    const path=created.paths.root;
    subprocess=child(path,true);
    await committed(subprocess);
    await rejectCode(work.openWorkingCopy(path,{password}),"WORKING_BUSY");
    const exited=once(subprocess,"exit");subprocess.kill("SIGKILL");await exited;subprocess=undefined;
    session=await work.openWorkingCopy(path,{recoveryIdentity:f.identity});
    const summary=work.workingSummary(session);
    assert.equal(summary.validation.revision,1);assert.equal(summary.originalCount,3);assert.equal(summary.caseCount,3);
    assert.equal(summary.workspaceRevision,2);
    await work.saveWorkingValidation(session,true);
    assert.equal(work.workingSummary(session).validation.revision,2);
  }finally{
    if(subprocess&&subprocess.exitCode===null&&subprocess.signalCode===null){const exited=once(subprocess,"exit");subprocess.kill("SIGKILL");await exited;}
    work.closeWorkingCopy(session);rmSync(root,{recursive:true,force:true});
  }
});

test("tampered working backup is rejected before new copy allocation and stale revision does not overwrite",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-real-working-fault-generated-"));
  let session;
  try{
    const f=await setup(root),created=await work.createWorkingCopy({selected:f.created.backupPath,destination:f.working,credentials:{password}});
    session=await work.openWorkingCopy(created.paths.root,{password});
    await work.saveWorkingValidation(session,false);
    const oldSnapshot=session.snapshot;
    await work.saveWorkingValidation(session,true);
    session.snapshot=oldSnapshot;
    await assert.rejects(work.saveWorkingValidation(session,true),error=>error.code==="CASE_REVISION_CONFLICT"||/revision conflict/i.test(error.message));
    session.snapshot=await migration.describe(session.vault);
    const backup=await work.checkpointWorkingCopy(session,f.workingBackup,{password});
    const manifest=join(backup.path,work.WORKING_BACKUP_READY),saved=readFileSync(manifest);
    const bad=JSON.parse(saved);bad.files["workspace.sqlite"].sha256="0".repeat(64);writeFileSync(manifest,JSON.stringify(bad));
    await rejectCode(work.createWorkingCopy({selected:backup.path,destination:f.recovery,credentials:{recoveryIdentity:f.identity},kind:"working"}),"WORKING_SOURCE");
    assert.deepEqual(readdirSync(f.recovery),[]);
    writeFileSync(manifest,saved);
    for(const [code,message] of Object.entries(work.workingErrors)){
      const error=new controllerModule.PilotError(code);error.message="PRIVATE GENERATED MESSAGE";
      assert.deepEqual(security.safeError(error),{code,error:message});
    }
  }finally{work.closeWorkingCopy(session);rmSync(root,{recursive:true,force:true});}
});

test("actual-scale generated working copy: 10 cases, 81 originals, 157 available references, edits and recovery",{skip:!work||process.env.PROVEIT_WORKING_SCALE!=="1"},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-working-scale-"));
  let session;
  try{
    const f=await setup(root,true);
    const originalBefore=fingerprint(f.created.workspacePath),sourceBefore=fingerprint(f.created.backupPath);
    const copy=await work.createWorkingCopy({selected:f.created.backupPath,destination:f.working,credentials:{password}});
    session=await work.openWorkingCopy(copy.paths.root,{password});
    const initial=work.workingSummary(session);
    assert.equal(initial.caseCount,10);assert.equal(initial.originalCount,81);assert.equal(initial.missingReferences,1);assert.equal(initial.logicalSha256,f.created.result.logicalSha256);
    await work.saveWorkingValidation(session,false);await work.saveWorkingValidation(session,true);
    const edited=work.workingSummary(session);
    assert.equal(edited.caseCount,11);assert.equal(edited.originalCount,82);assert.equal(edited.workspaceRevision,3);assert.equal(edited.missingReferences,1);
    const backup=await work.checkpointWorkingCopy(session,f.workingBackup,{password});
    work.closeWorkingCopy(session);session=undefined;
    assert.deepEqual(fingerprint(f.created.workspacePath),originalBefore);assert.deepEqual(fingerprint(f.created.backupPath),sourceBefore);
    renameSync(copy.paths.root,copy.paths.root+"-offline");renameSync(f.created.workspacePath,f.created.workspacePath+"-offline");
    const recovered=await work.createWorkingCopy({selected:backup.path,destination:f.recovery,credentials:{recoveryIdentity:f.identity},kind:"working"});
    session=await work.openWorkingCopy(recovered.paths.root,{recoveryIdentity:f.identity});
    assert.equal(work.workingSummary(session).logicalSha256,edited.logicalSha256);
    assert.deepEqual(work.workingSummary(session).validation,edited.validation);
  }finally{work.closeWorkingCopy(session);rmSync(root,{recursive:true,force:true});}
});

test("live workspace: actual record form intents, byte-exact originals, reciprocal links, isolated legacy fields and backup recovery",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-live-generated-"));
  let ctl,session,remove;
  try{
    const f=await setup(root),source=f.created.backupPath,original=f.created.workspacePath;
    const sourceBefore=fingerprint(source),originalBefore=fingerprint(original);
    const {liveRecordInput}=await import("../../../src/platform/liveRecordFields.js");
    const {installLiveHandlers,LIVE_PREFIX}=await import("./fullAppSecurity.mjs");
    const {CASE_URL}=await import("./caseViewSecurity.mjs");
    const file=join(root,"selected-original.txt"),bytes=Buffer.from("A locally selected generated original\r\n\x00\x01");writeFileSync(file,bytes);
    let selected=[file],workingPath,backupPath,clipboardWrites=[],returnRequests=0;
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>source,chooseWorking:async()=>workingPath,chooseWorkingBackup:async()=>backupPath,
      chooseLiveFiles:async()=>selected,copyToClipboard:text=>clipboardWrites.push(text),chooseDestination:async purpose=>purpose==="working-workspace"?f.working:purpose==="working-backup"?f.workingBackup:f.recovery});
    const made=await ctl.execute("createLiveWorkingPassword",password);
    workingPath=made.working.workspacePath;assert.equal(made.working.liveWorkspace,true);
    const opened=await ctl.execute("unlockWorkingPassword",password);
    assert.equal(opened.working.summary.caseCount,2);assert.equal(opened.working.summary.initialCopyMatch,true);
    await assert.rejects(ctl.execute("saveWorkingValidation"),/WORKING_LIVE_ONLY/);
    const handlers=new Map(),frame={url:CASE_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
    const event={sender:contents,senderFrame:frame};
    remove=installLiveHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,ctl,async()=>{returnRequests++;return {cancelled:true};});
    const invoke=(action,...args)=>handlers.get(LIVE_PREFIX+action)(event,...args);
    assert.deepEqual([...handlers.keys()].sort(),["snapshot","original","stage","record","discard","copyContext","previewDelta","applyDelta","discardDelta","organize","returnToDashboard"].map(action=>LIVE_PREFIX+action).sort());
    assert.equal((await handlers.get(LIVE_PREFIX+"snapshot")({sender:{},senderFrame:frame})).code,"REJECTED_SENDER");
    let snapshot=await invoke("snapshot");assert.equal(snapshot.liveWorkspace,true);assert.equal(snapshot.readOnly,false);
    const initial=snapshot.cases.find(x=>x.id==="private-case-a"),other=snapshot.cases.find(x=>x.id==="private-case-b");
    const copyRequest={caseId:initial.id,baseRevision:initial.revision};
    const baseline= (await ctl.execute("status")).working.summary.logicalSha256;
    assert.equal((await invoke("copyContext",{...copyRequest,baseRevision:1})).code,"LIVE_STALE");
    assert.equal((await invoke("copyContext",{...copyRequest,text:"untrusted"})).code,"LIVE_REQUEST");
    assert.equal((await invoke("copyContext",{caseId:other.id,baseRevision:other.revision})).code,"LIVE_PIN");
    assert.equal((await handlers.get(LIVE_PREFIX+"copyContext")({sender:{},senderFrame:frame},copyRequest)).code,"REJECTED_SENDER");
    assert.equal(clipboardWrites.length,0);
    assert.deepEqual(await invoke("copyContext",copyRequest),{baseRevision:8});
    const context=JSON.parse(clipboardWrites[0]);
    assert.equal(context.caseId,initial.id);assert.equal(context.baseRevision,8);
    assert.equal(context.importable,false);assert.equal(context.records.incidents[0].id,"inc");
    assert.match(context.usage,/Desktop supports gpt-delta-2.0 incident/);
    assert.doesNotMatch(clipboardWrites[0],/PRIVATE GENERATED CASE B|privacyLock|legacyCustomField|dataUrl|attachments|Retain exactly/);
    assert.equal((await ctl.execute("status")).working.summary.logicalSha256,baseline);
    assert.equal((await invoke("returnToDashboard","unexpected")).code,"LIVE_REQUEST");
    assert.equal((await handlers.get(LIVE_PREFIX+"returnToDashboard")({sender:{},senderFrame:frame})).code,"REJECTED_SENDER");
    assert.equal(returnRequests,0);
    assert.deepEqual(await invoke("returnToDashboard"),{cancelled:true});assert.equal(returnRequests,1);
    const incidentContext={caseId:initial.id,baseRevision:initial.revision,recordType:"incidents",recordId:"inc"};
    assert.equal((await invoke("stage",{caseId:other.id,baseRevision:other.revision,recordType:"incidents",recordId:null})).code,"LIVE_PIN");
    const row=initial.incidents[0];
    const request={...incidentContext,input:liveRecordInput("incidents",{...row,title:"Updated incident title"})};
    assert.equal((await invoke("record",{...request,baseRevision:1})).code,"LIVE_STALE");
    assert.equal((await invoke("record",{...request,input:{...request.input,caseData:{}}})).code,"LIVE_REQUEST");
    assert.equal((await invoke("record",{...request,input:{...request.input,linkedEvidenceIds:["not-a-record"]}})).code,"LIVE_LINK");
    const edited=await invoke("record",request);assert.equal(edited.error,undefined,JSON.stringify(edited));assert.equal(edited.case.revision,9);
    assert.equal(edited.case.incidents[0].title,"Updated incident title");
    const evContext={caseId:initial.id,baseRevision:9,recordType:"evidence",recordId:null};
    const staged=await invoke("stage",evContext);assert.equal(staged.error,undefined,JSON.stringify(staged));assert.equal(staged.attachments.length,1);
    const attachment=staged.attachments[0];
    const evidenceRequest={...evContext,input:liveRecordInput("evidence",{title:"Original received by email",date:"2026-12-10",description:"Generated fixture",notes:"",attachments:[attachment],linkedIncidentIds:["inc"],availability:{physical:{hasOriginal:false,location:"",notes:""}}})};
    assert.equal((await invoke("record",{...evidenceRequest,input:{...evidenceRequest.input,attachments:[{...attachment,name:"forged"}]}})).code,"LIVE_ATTACHMENTS");
    const saved=await invoke("record",evidenceRequest);assert.equal(saved.error,undefined,JSON.stringify(saved));
    assert.equal(saved.case.revision,10);const evidence=saved.case.evidence.find(x=>x.id===saved.recordId);
    assert.equal((await invoke("copyContext",copyRequest)).code,"LIVE_STALE");
    assert.deepEqual(await invoke("copyContext",{...copyRequest,baseRevision:10}),{baseRevision:10});
    const savedContext=JSON.parse(clipboardWrites.at(-1));assert.equal(savedContext.baseRevision,10);
    assert.deepEqual(savedContext.records.incidents[0].linkedEvidenceIds,[evidence.id]);
    assert.deepEqual(savedContext.records.evidence.find(x=>x.id===evidence.id).linkedIncidentIds,["inc"]);
    assert.deepEqual(evidence.linkedIncidentIds,["inc"]);assert.deepEqual(saved.case.incidents[0].linkedEvidenceIds,[evidence.id]);
    assert.deepEqual(evidence.attachments,[attachment]);
    const preview=await invoke("original",attachment.storage.imageId);
    assert.equal(preview.image.sha256,createHash("sha256").update(bytes).digest("hex"));
    assert.deepEqual(Buffer.from(preview.image.dataUrl.split(",")[1],"base64"),bytes);
    // Staged file discarded, and original removal forbidden.
    const editContext={...evContext,recordId:saved.recordId,baseRevision:10};
    await invoke("stage",editContext);await invoke("discard");
    assert.equal((await invoke("record",{...editContext,input:liveRecordInput("evidence",{...evidence,attachments:[]})})).code,"LIVE_ATTACHMENTS");
    const note=await invoke("record",{...editContext,input:liveRecordInput("evidence",{...evidence,notes:"Reviewed evidence",locations:[{type:"physical",label:"Original",reference:"Box A",coverage:"",notes:"",physicalState:"original"}],attachments:evidence.attachments})});
    assert.equal(note.error,undefined,JSON.stringify(note));assert.equal(note.case.revision,11);
    snapshot=await invoke("snapshot");assert.deepEqual(snapshot.cases.find(x=>x.id===other.id),other);
    const backed=await ctl.execute("checkpointWorkingPassword",password);
    backupPath=backed.working.backupPath;const summary=backed.working.summary;
    assert.equal(summary.caseCount,2);assert.equal(summary.originalCount,3);assert.equal(summary.missingReferences,1);assert.equal(summary.liveWorkspace,true);assert.equal(summary.validation,null);
    assert.equal(summary.backup.current,true);assert.equal(summary.workspaceRevision,4);
    await ctl.close();ctl=undefined;remove();remove=undefined;
    session=await work.openWorkingCopy(workingPath,{password});
    const raw=session.snapshot.cases.find(x=>x.id===initial.id);
    assert.deepEqual(raw.legacyCustomField,{notes:"Retain exactly"});assert.deepEqual(raw.incidents[0].legacyRecordExtension,{retain:"original"});assert.equal(raw.documents[0].title,"PRIVATE DOCUMENT");assert.equal(raw.tasks[0].title,"Generated missing");
    assert.equal(raw.evidence[0].notes,"Reviewed evidence");assert.equal(raw.evidence[0].locations[0].reference,"Box A");assert.equal(work.workingSummary(session).logicalSha256,summary.logicalSha256);
    work.closeWorkingCopy(session);session=undefined;
    assert.deepEqual(fingerprint(source),sourceBefore);assert.deepEqual(fingerprint(original),originalBefore);
    renameSync(workingPath,workingPath+"-offline");renameSync(original,original+"-offline");
    const recovered=await work.createWorkingCopy({selected:backupPath,destination:f.recovery,credentials:{recoveryIdentity:f.identity},kind:"working"});
    session=await work.openWorkingCopy(recovered.paths.root,{recoveryIdentity:f.identity});
    assert.equal(work.workingSummary(session).liveWorkspace,true);assert.equal(work.workingSummary(session).logicalSha256,summary.logicalSha256);
  }finally{remove?.();await ctl?.close();work.closeWorkingCopy(session);rmSync(root,{recursive:true,force:true});}
});

test("actual-scale live editing and independent recovery on 10 cases and 81 originals",{skip:!work||process.env.PROVEIT_LIVE_SCALE!=="1"},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-live-scale-"));
  let ctl;
  try{
    const f=await setup(root,true);
    const from=f.created.backupPath,sourceBefore=fingerprint(from);
    const file=join(root,"generated-original.pdf"),content=Buffer.from("%PDF-1.4\nGenerated fixture bytes, not a document to execute.\n");writeFileSync(file,content);
    let backupPath,path;
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>from,chooseWorkingBackup:async()=>backupPath,chooseLiveFiles:async()=>[file],chooseDestination:async purpose=>purpose==="working-workspace"?f.working:purpose==="working-backup"?f.workingBackup:f.recovery});
    path=(await ctl.execute("createLiveWorkingPassword",password)).working.workspacePath;
    let summary=(await ctl.execute("unlockWorkingPassword",password)).working.summary;
    assert.equal(summary.caseCount,10);assert.equal(summary.originalCount,81);assert.equal(summary.missingReferences,1);assert.equal(summary.initialCopyMatch,true);
    const snapshot=await ctl.workingView("snapshot"),item=snapshot.cases[0];
    const context={caseId:item.id,baseRevision:item.revision,recordType:"incidents",recordId:null};
    const created=await ctl.workingView("record",{...context,input:{title:"Generated actual-scale incident",date:"2026-12-10",attachments:[],description:"Validation only"}});
    const ev={...context,baseRevision:created.case.revision,recordType:"evidence"};
    const {attachments}=await ctl.workingView("stage",ev);
    const saved=await ctl.workingView("record",{...ev,input:{title:"Generated actual-scale PDF evidence",date:"2026-12-10",attachments,linkedIncidentIds:[created.recordId]}});
    assert.equal(saved.case.revision,item.revision+2);
    const read=await ctl.workingView("original",attachments[0].storage.imageId);
    assert.equal(read.image.sha256,createHash("sha256").update(content).digest("hex"));assert.equal(read.image.previewAvailable,false);
    const result=await ctl.execute("checkpointWorkingPassword",password);summary=result.working.summary;backupPath=result.working.backupPath;
    assert.equal(summary.caseCount,10);assert.equal(summary.originalCount,82);assert.equal(summary.missingReferences,1);assert.equal(summary.workspaceRevision,3);
    const digest=summary.logicalSha256;await ctl.close();ctl=undefined;
    assert.deepEqual(fingerprint(from),sourceBefore);
    renameSync(path,path+"-offline");renameSync(f.created.workspacePath,f.created.workspacePath+"-offline");
    ctl=controllerModule.createSecureDesktopController({chooseWorkingBackup:async()=>backupPath,chooseDestination:async()=>f.recovery});
    await ctl.execute("recoverWorkingRecovery",f.identity);
    const recovered=(await ctl.execute("unlockWorkingRecovery",f.identity)).working.summary;
    assert.equal(recovered.liveWorkspace,true);assert.equal(recovered.logicalSha256,digest);assert.equal(recovered.originalCount,82);
  }finally{await ctl?.close();rmSync(root,{recursive:true,force:true});}
});

test("live GPT delta: reviewed native batch, backup gate, one-time approval, lossless commit and independent recovery",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-live-delta-generated-"));
  let ctl,session,remove;
  try{
    const f=await setup(root),source=f.created.backupPath;
    const sourceBefore=fingerprint(source);
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>source,
      chooseDestination:async purpose=>purpose==="working-workspace"?f.working:purpose==="working-backup"?f.workingBackup:f.recovery});
    const made=await ctl.execute("createLiveWorkingPassword",password),workingPath=made.working.workspacePath;
    await ctl.execute("unlockWorkingPassword",password);
    const {installLiveHandlers,LIVE_PREFIX}=await import("./fullAppSecurity.mjs"),{CASE_URL}=await import("./caseViewSecurity.mjs");
    const handlers=new Map(),frame={url:CASE_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
    const event={sender:contents,senderFrame:frame};
    remove=installLiveHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,ctl);
    const invoke=(action,...args)=>handlers.get(LIVE_PREFIX+action)(event,...args);
    const original=await invoke("snapshot"),first=original.cases[0],other=original.cases[1];
    const initial=(await ctl.execute("status")).working.summary;
    const target={caseId:first.id,baseRevision:first.revision};
    const pkg={app:"proveit",contractVersion:"gpt-delta-2.0",target,operations:{
      create:{incidents:[{tempId:"new-inc",title:"Generated new incident",date:"2026-12-10"}],
        evidence:[{tempId:"new-ev",title:"Generated email",date:"2026-12-11",sourceType:"email",description:"Generated description",linkedIncidentIds:["inc","new-inc"]}]},
      patch:{incidents:[{id:"inc",patch:{notes:"Generated reviewed notes",linkedEvidenceIds:["new-ev"]}}]}
    }};
    const request=(payload=pkg,context=target)=>({...context,text:JSON.stringify(payload)});
    const preview=()=>invoke("previewDelta",request());
    assert.equal((await handlers.get(LIVE_PREFIX+"previewDelta")({sender:{},senderFrame:frame},request())).code,"REJECTED_SENDER");
    assert.equal((await invoke("previewDelta",{...request(),candidate:{}})).code,"LIVE_REQUEST");
    assert.equal((await invoke("previewDelta",request({...pkg,target:{...target,baseRevision:1}}))).code,"LIVE_STALE");
    assert.equal((await invoke("previewDelta",request(pkg,{caseId:other.id,baseRevision:other.revision}))).code,"LIVE_PIN");
    assert.equal((await invoke("previewDelta",request({...pkg,operations:{delete:{incidents:["inc"]}}}))).code,"LIVE_DELTA_INVALID");
    assert.equal((await invoke("previewDelta",request({...pkg,operations:{create:{evidence:[{title:"Undated evidence"}]}}}))).code,"LIVE_DELTA_INVALID");
    assert.equal((await invoke("previewDelta",request({...pkg,operations:{patch:{incidents:[{id:"inc",patch:{attachments:[]}}]}}}))).code,"LIVE_DELTA_INVALID");
    assert.equal((await invoke("previewDelta",request({...pkg,operations:{patch:{incidents:[{id:"inc",patch:{linkedRecordIds:["inc"]}}]}}}))).code,"LIVE_DELTA_INVALID");
    const conflict=structuredClone(pkg);conflict.operations.patch.incidents[0].patch.linkedEvidenceIds=[];
    assert.equal((await invoke("previewDelta",request(conflict))).code,"LIVE_DELTA_INVALID");
    let reviewed=await preview();assert.equal(reviewed.error,undefined,JSON.stringify(reviewed));assert.equal(reviewed.backupCurrent,false);
    assert.equal(reviewed.preview.changes.length,3);assert.equal((await invoke("applyDelta",reviewed.token)).code,"LIVE_DELTA_BACKUP");
    assert.equal((await ctl.execute("status")).working.summary.logicalSha256,initial.logicalSha256);
    const beforeBackup=await ctl.execute("checkpointWorkingPassword",password);
    assert.equal(beforeBackup.working.summary.backup.current,true);
    reviewed=await preview();assert.equal(reviewed.backupCurrent,true);
    // Loss of the verified backup after preview must block the write.
    const backupPath=beforeBackup.working.backupPath;
    renameSync(backupPath,backupPath+"-offline");
    try{assert.equal((await invoke("applyDelta",reviewed.token)).code,"LIVE_DELTA_BACKUP");}
    finally{renameSync(backupPath+"-offline",backupPath);}
    reviewed=await preview();
    assert.equal((await invoke("previewDelta",{...request(),unexpected:true})).code,"LIVE_REQUEST");
    assert.equal((await invoke("applyDelta",reviewed.token)).code,"LIVE_DELTA_APPROVAL");
    reviewed=await preview();
    assert.equal((await invoke("applyDelta","00000000-0000-0000-0000-000000000000")).code,"LIVE_DELTA_APPROVAL");
    assert.equal((await invoke("applyDelta",reviewed.token)).code,"LIVE_DELTA_APPROVAL");
    reviewed=await preview();await invoke("discardDelta");assert.equal((await invoke("applyDelta",reviewed.token)).code,"LIVE_DELTA_APPROVAL");
    reviewed=await preview();await ctl.execute("lockWorking");await ctl.execute("unlockWorkingPassword",password);
    assert.equal((await invoke("applyDelta",reviewed.token)).code,"LIVE_DELTA_APPROVAL");
    reviewed=await preview();
    assert.equal((await ctl.execute("status")).working.summary.logicalSha256,initial.logicalSha256);
    const applied=await invoke("applyDelta",reviewed.token);assert.equal(applied.error,undefined,JSON.stringify(applied));
    assert.equal(applied.changeCount,3);assert.equal(applied.case.revision,first.revision+1);
    assert.equal((await invoke("applyDelta",reviewed.token)).code,"LIVE_DELTA_APPROVAL");
    assert.equal((await preview()).code,"LIVE_STALE");
    const after=await invoke("snapshot"),updated=after.cases.find(x=>x.id===first.id);
    assert.deepEqual(after.cases.find(x=>x.id===other.id),other);
    const newEvidence=updated.evidence.find(x=>x.title==="Generated email"),newIncident=updated.incidents.find(x=>x.title==="Generated new incident");
    assert.deepEqual(newEvidence.linkedIncidentIds,["inc",newIncident.id]);
    assert.deepEqual(updated.incidents.find(x=>x.id==="inc").linkedEvidenceIds,[newEvidence.id]);
    assert.deepEqual(newIncident.linkedEvidenceIds,[newEvidence.id]);
    assert.deepEqual(newEvidence.attachments,[]);
    const current=(await ctl.execute("status")).working.summary;
    assert.equal(current.originalCount,initial.originalCount);assert.equal(current.missingReferences,initial.missingReferences);
    assert.equal(current.workspaceRevision,initial.workspaceRevision+1);assert.equal(current.backup.current,false);
    const backed=await ctl.execute("checkpointWorkingPassword",password);
    await ctl.close();ctl=undefined;remove();remove=undefined;
    session=await work.openWorkingCopy(workingPath,{password});
    const raw=session.snapshot.cases.find(x=>x.id===first.id);
    assert.deepEqual(raw.legacyCustomField,{notes:"Retain exactly"});
    assert.deepEqual(raw.incidents.find(x=>x.id==="inc").legacyRecordExtension,{retain:"original"});
    assert.equal(raw.auditLog.filter(x=>x.type==="gpt_delta_applied").length,1);
    assert.equal(raw.documents[0].title,"PRIVATE DOCUMENT");assert.equal(raw.tasks[0].title,"Generated missing");
    assert.equal(work.workingSummary(session).logicalSha256,current.logicalSha256);
    work.closeWorkingCopy(session);session=undefined;
    assert.deepEqual(fingerprint(source),sourceBefore);
    const recovered=await work.createWorkingCopy({selected:backed.working.backupPath,destination:f.recovery,credentials:{recoveryIdentity:f.identity},kind:"working"});
    session=await work.openWorkingCopy(recovered.paths.root,{recoveryIdentity:f.identity});
    assert.equal(work.workingSummary(session).logicalSha256,current.logicalSha256);
  }finally{remove?.();await ctl?.close();work.closeWorkingCopy(session);rmSync(root,{recursive:true,force:true});}
});

test("live document and party edits retain originals, legacy metadata, hidden contact fields, and recover independently",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-live-document-party-"));
  let ctl,session,remove;
  try{
    const f=await setup(root,false,true),source=f.created.backupPath,sourceBefore=fingerprint(source);
    const file=join(root,"generated-register.txt"),bytes=Buffer.from("Generated source original\r\n\x00exact bytes");writeFileSync(file,bytes);
    const {liveRecordInput}=await import("../../../src/platform/liveRecordFields.js");
    const {formToPartyInput,partyToForm}=await import("../../../src/components/caseDetail/partiesViewHelpers.js");
    const {installLiveHandlers,LIVE_PREFIX}=await import("./fullAppSecurity.mjs"),{CASE_URL}=await import("./caseViewSecurity.mjs");
    let chosen=[file],pickerCount=0;
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>source,chooseLiveFiles:async()=>{pickerCount++;return chosen;},
      chooseDestination:async purpose=>purpose==="working-workspace"?f.working:purpose==="working-backup"?f.workingBackup:f.recovery});
    const made=await ctl.execute("createLiveWorkingPassword",password),workingPath=made.working.workspacePath;
    await ctl.execute("unlockWorkingPassword",password);
    const handlers=new Map(),frame={url:CASE_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
    const event={sender:contents,senderFrame:frame};
    remove=installLiveHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,ctl);
    const invoke=(action,...args)=>handlers.get(LIVE_PREFIX+action)(event,...args);
    const baseline=(await ctl.execute("status")).working.summary,firstSnapshot=await invoke("snapshot");
    let current=firstSnapshot.cases.find(x=>x.id==="private-case-a");
    const other=firstSnapshot.cases.find(x=>x.id==="private-case-b");
    const context=(type,recordId)=>({caseId:current.id,baseRevision:current.revision,recordType:type,recordId});
    const send=(type,recordId,input)=>invoke("record",{...context(type,recordId),input:liveRecordInput(type,input)});
    const save=async(type,recordId,input)=>{const saved=await send(type,recordId,input);assert.equal(saved.error,undefined,JSON.stringify(saved));current=saved.case;return saved;};
    const party=current.parties[0],unchanged=formToPartyInput(partyToForm(party));
    const native=liveRecordInput("parties",unchanged);
    assert.deepEqual(Object.keys(native.contact).sort(),["email","phone","website"]);
    assert.equal((await invoke("stage",context("parties",party.id))).code,"LIVE_REQUEST");assert.equal(pickerCount,0);
    assert.equal((await invoke("record",{...context("parties",party.id),input:{...native,contact:{...native.contact,preferredMethod:"evil"}}})).code,"LIVE_REQUEST");
    assert.equal((await invoke("record",{...context("parties",party.id),input:{...native,entityType:"bogus"}})).code,"LIVE_REQUEST");
    assert.equal((await invoke("record",{...context("parties",null),caseId:other.id,baseRevision:other.revision,input:native})).code,"LIVE_PIN");
    assert.equal((await invoke("record",{...context("parties",party.id),baseRevision:1,input:native})).code,"LIVE_STALE");
    const noChange=await save("parties",party.id,unchanged);assert.equal(noChange.case.revision,8);
    await save("parties",party.id,{...unchanged,jobTitle:"Generated revised role",contact:{...unchanged.contact,phone:"456"}});
    assert.equal(current.revision,9);
    const addedParty=await save("parties",null,{displayName:"Generated new party",entityType:"organisation",roles:["representative"]});
    assert.equal(current.revision,10);assert.ok(addedParty.recordId);
    const doc=current.documents.find(x=>x.id==="doc"),track=current.documents.find(x=>x.id==="tracking");
    await save("documents",doc.id,doc);assert.equal(current.revision,10);
    assert.equal((await invoke("stage",context("documents",track.id))).code,"LIVE_TRACKING");
    assert.equal((await send("documents",track.id,{...track,title:"Generated changed tracking"})).code,"LIVE_TRACKING");
    assert.equal((await send("documents",doc.id,{...doc,textContent:"[TRACK RECORD]"})).code,"LIVE_TRACKING");
    assert.equal((await send("documents",doc.id,{...doc,sequenceGroup:"Unapproved group"})).code,"LIVE_GROUP");
    assert.equal((await send("documents",doc.id,{...doc,documentDate:"2026-02-30"})).code,"LIVE_REQUEST");
    assert.equal((await send("documents",doc.id,{...doc,linkedRecordIds:["nonexistent"]})).code,"LIVE_LINK");
    assert.equal((await send("documents",doc.id,{...doc,attachments:[]})).code,"LIVE_ATTACHMENTS");
    const staged=await invoke("stage",context("documents",doc.id));assert.equal(staged.error,undefined,JSON.stringify(staged));assert.equal(staged.attachments.length,1);
    const attachment=staged.attachments[0];
    assert.equal((await send("documents",doc.id,{...doc,attachments:[...doc.attachments,{...attachment,name:"forged"}]})).code,"LIVE_ATTACHMENTS");
    await save("documents",doc.id,{...doc,summary:"Generated updated summary",linkedPartyIds:[party.id,addedParty.recordId],attachments:[...doc.attachments,attachment]});
    assert.equal(current.revision,11);
    const savedDoc=current.documents.find(x=>x.id===doc.id);assert.deepEqual(savedDoc.attachments,[...doc.attachments,attachment]);
    const preview=await invoke("original",attachment.storage.imageId);assert.equal(preview.image.sha256,createHash("sha256").update(bytes).digest("hex"));
    const newContext=context("documents",null);
    const draft=await invoke("stage",newContext);assert.equal(draft.attachments.length,1);
    await invoke("discard");assert.equal((await send("documents",null,{title:"Generated canceled document",attachments:draft.attachments})).code,"LIVE_ATTACHMENTS");
    const newDraft=await invoke("stage",newContext);
    const savedNew=await save("documents",null,{title:"Generated attendance source",category:"other",documentDate:"2026-12-10",source:"Generated register",attachments:newDraft.attachments,linkedRecordIds:["inc"],linkedPartyIds:[addedParty.recordId]});
    assert.equal(current.revision,12);
    assert.equal(savedNew.case.documents.find(x=>x.id===savedNew.recordId).documentDate,"2026-12-10");
    const after=await invoke("snapshot");assert.deepEqual(after.cases.find(x=>x.id===other.id),other);
    assert.deepEqual(current.incidents,firstSnapshot.cases.find(x=>x.id===current.id).incidents);
    const summary=(await ctl.execute("status")).working.summary;
    assert.equal(summary.recordCounts.documents,baseline.recordCounts.documents+1);
    assert.equal(summary.recordCounts.parties,baseline.recordCounts.parties+1);
    assert.equal(summary.originalCount,baseline.originalCount+2);assert.equal(summary.missingReferences,baseline.missingReferences);
    assert.equal(summary.workspaceRevision,baseline.workspaceRevision+4);
    const backed=await ctl.execute("checkpointWorkingPassword",password);
    await ctl.close();ctl=undefined;remove();remove=undefined;
    session=await work.openWorkingCopy(workingPath,{password});
    const raw=session.snapshot.cases.find(x=>x.id===current.id),rawParty=raw.parties.find(x=>x.id===party.id),rawDoc=raw.documents.find(x=>x.id===doc.id);
    assert.deepEqual(rawParty.legacyPartyExtension,{retain:true});
    assert.equal(rawParty.contact.preferredMethod,"post");assert.equal(rawParty.contact.notes,"Hidden contact notes");assert.equal(rawParty.contact.legacyContact,"keep");assert.equal(rawParty.contact.phone,"456");
    assert.equal(rawParty.address.legacyAddress,"keep");assert.deepEqual(rawParty.aliases,["One, Two","Other"]);assert.deepEqual(rawParty.tags,["Existing, tag"]);
    assert.deepEqual(rawDoc.legacyDocumentExtension,{preserve:"exactly"});assert.equal(rawDoc.sequenceGroup,"Legacy file group");
    assert.equal(rawDoc.summary,"Generated updated summary");assert.equal(rawDoc.title," PRIVATE DOCUMENT ");
    assert.equal(raw.documents.find(x=>x.id==="tracking").textContent,"[TRACK RECORD]\nlegacy custom metadata");
    assert.equal(work.workingSummary(session).logicalSha256,summary.logicalSha256);
    work.closeWorkingCopy(session);session=undefined;assert.deepEqual(fingerprint(source),sourceBefore);
    const recovered=await work.createWorkingCopy({selected:backed.working.backupPath,destination:f.recovery,credentials:{recoveryIdentity:f.identity},kind:"working"});
    session=await work.openWorkingCopy(recovered.paths.root,{recoveryIdentity:f.identity});
    assert.equal(work.workingSummary(session).logicalSha256,summary.logicalSha256);
  }finally{remove?.();await ctl?.close();work.closeWorkingCopy(session);rmSync(root,{recursive:true,force:true});}
});

test("live Strategy edits preserve owners, legacy data and originals and reopen independently",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-live-strategy-"));
  let ctl,reopened;
  try{
    const f=await setup(root,false,true,true);
    const {liveRecordInput}=await import("../../../src/platform/liveRecordFields.js");
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>f.created.backupPath,
      chooseDestination:async purpose=>purpose==="working-workspace"?f.working:f.workingBackup});
    const made=await ctl.execute("createLiveWorkingPassword",password),workingPath=made.working.workspacePath;
    await ctl.execute("unlockWorkingPassword",password);
    const initial=await ctl.workingView("snapshot");
    let current=initial.cases.find(x=>x.id==="private-case-a");
    const existing=current.strategy[0];
    const request=(recordId,input)=>({caseId:current.id,baseRevision:current.revision,recordType:"strategy",recordId,input:liveRecordInput("strategy",input)});
    const save=async(recordId,input)=>{const saved=await ctl.workingView("record",request(recordId,input));current=saved.case;return saved;};
    await save(existing.id,existing);assert.equal(current.revision,8);
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,ownerPartyId:"foreign-owner"})),"LIVE_LINK");
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,goalIds:["foreign-goal"]})),"LIVE_LINK");
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,reviewDate:"2026-02-31"})),"LIVE_REQUEST");
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,sequenceGroup:"Changed issue"})),"LIVE_GROUP");
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,attachments:[]})),"LIVE_ATTACHMENTS");
    const stale=request(existing.id,existing);
    await save(existing.id,{...existing,objective:"Generated updated objective",nextSteps:["Generated next step"],priority:"high"});
    await rejectCode(ctl.workingView("record",stale),"LIVE_STALE");
    const added=await save(null,{title:"Generated new Strategy",date:"2026-01-16",status:"open",strategyType:"action",
      decisionStatus:"approved",ownerPartyId:"party",goalIds:["goal"],linkedRecordIds:["doc"],attachments:[]});
    assert.equal(current.revision,10);
    assert.deepEqual(current.incidents,initial.cases.find(x=>x.id===current.id).incidents);
    await ctl.close();ctl=undefined;
    reopened=await work.openWorkingCopy(workingPath,{password});
    const raw=reopened.snapshot.cases.find(x=>x.id===current.id),old=raw.strategy.find(x=>x.id===existing.id);
    assert.equal(old.ownerPartyId,"old-owner");assert.equal(old.title," Generated existing Strategy ");
    assert.equal(old.description,"Legacy description");assert.deepEqual(old.assumptions,[" Retain spacing "]);
    assert.deepEqual(old.legacyStrategyExtension,{retain:true});
    assert.equal(old.objective,"Generated updated objective");assert.deepEqual(old.nextSteps,["Generated next step"]);
    assert.deepEqual(old.attachments,existing.attachments);
    assert.deepEqual(raw.strategy.find(x=>x.id===added.recordId).goalIds,["goal"]);
  }finally{await ctl?.close();work.closeWorkingCopy(reopened);rmSync(root,{recursive:true,force:true});}
});

test("live manual Ledger editing recomputes amounts, preserves hidden values, and rejects tracking-derived writes",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-live-ledger-"));
  let ctl,reopened;
  try{
    const f=await setup(root,false,true,false,true);
    const {liveRecordInput}=await import("../../../src/platform/liveRecordFields.js");
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>f.created.backupPath,
      chooseDestination:async purpose=>purpose==="working-workspace"?f.working:f.workingBackup});
    const made=await ctl.execute("createLiveWorkingPassword",password),workingPath=made.working.workspacePath;
    await ctl.execute("unlockWorkingPassword",password);
    const initial=await ctl.workingView("snapshot");
    let current=initial.cases.find(x=>x.id==="private-case-a");
    const existing=current.ledger.find(x=>x.id==="l1"),tracked=current.ledger.find(x=>x.id==="tracking__derived__0");
    const request=(recordId,input)=>({caseId:current.id,baseRevision:current.revision,recordType:"ledger",recordId,input:liveRecordInput("ledger",input)});
    const save=async(recordId,input)=>{const saved=await ctl.workingView("record",request(recordId,input));current=saved.case;return saved;};
    await save(existing.id,existing);assert.equal(current.revision,8);
    await rejectCode(ctl.workingView("record",request(tracked.id,{...tracked,paidAmount:"0"})),"LIVE_TRACKING");
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,paidAmount:"1e100"})),"LIVE_REQUEST");
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,paymentDate:"2026-02-31"})),"LIVE_REQUEST");
    await rejectCode(ctl.workingView("record",request(existing.id,{...existing,linkedPartyIds:["not-in-case"]})),"LIVE_LINK");
    await save(existing.id,{...existing,paidAmount:"425.25",proofStatus:"confirmed",currency:"EUR"});
    const created=await save(null,{label:"Generated manual payment",expectedAmount:"100.25",paidAmount:"80.00",
      status:"part-paid",linkedRecordIds:["tracking"],linkedPartyIds:["party"]});
    assert.equal(current.revision,10);
    assert.deepEqual(current.documents,initial.cases.find(x=>x.id===current.id).documents);
    await ctl.close();ctl=undefined;
    reopened=await work.openWorkingCopy(workingPath,{password});
    const raw=reopened.snapshot.cases.find(x=>x.id===current.id),old=raw.ledger.find(x=>x.id==="l1"),added=raw.ledger.find(x=>x.id===created.recordId);
    assert.equal(old.label," Generated rent ");assert.equal(old.currency,"CHF");assert.equal(old.dueDate,"2026-02-05");
    assert.equal(old.reference,"retained");assert.deepEqual(old.legacyLedgerExtension,{retain:true});
    assert.deepEqual([old.expectedAmount,old.paidAmount,old.differenceAmount],[850,425.25,424.75]);
    assert.deepEqual([added.expectedAmount,added.paidAmount,added.differenceAmount],[100.25,80,20.25]);
    assert.deepEqual(added.linkedRecordIds,["tracking"]);
    assert.equal(raw.ledger.find(x=>x.id===tracked.id).paidAmount,15);
  }finally{await ctl?.close();work.closeWorkingCopy(reopened);rmSync(root,{recursive:true,force:true});}
});

test("live case and folder organization creates and moves without changing existing contents or originals",{skip:!work},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-live-organize-"));
  let ctl,reopened,remove;
  try{
    const f=await setup(root,false,true);
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>f.created.backupPath,
      chooseDestination:async()=>f.working});
    const made=await ctl.execute("createLiveWorkingPassword",password),workingPath=made.working.workspacePath;
    await ctl.execute("unlockWorkingPassword",password);
    const {installLiveHandlers,LIVE_PREFIX}=await import("./fullAppSecurity.mjs"),{CASE_URL}=await import("./caseViewSecurity.mjs");
    const handlers=new Map(),frame={url:CASE_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
    const event={sender:contents,senderFrame:frame};
    remove=installLiveHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,ctl);
    const invoke=(action,...args)=>handlers.get(LIVE_PREFIX+action)(event,...args);
    const organize=(...args)=>invoke("organize",...args);
    const initial=await invoke("snapshot"),a=initial.cases.find(x=>x.id==="private-case-a"),b=initial.cases.find(x=>x.id==="private-case-b");
    assert.equal((await organize("deleteCase",{caseId:a.id})).code,"LIVE_REQUEST");
    assert.equal((await handlers.get(LIVE_PREFIX+"organize")({sender:{},senderFrame:frame},"case",{})).code,"REJECTED_SENDER");
    assert.equal((await organize("case",{caseId:a.id,baseRevision:a.revision,input:{name:"A",incidents:[]}})).code,"LIVE_REQUEST");
    assert.equal((await organize("case",{caseId:b.id,baseRevision:b.revision,input:{name:"A"}})).code,"LIVE_PIN");
    assert.equal((await organize("assignFolder",{caseId:a.id,baseRevision:a.revision,folderId:"absent"})).code,"LIVE_FOLDER");
    const createdFolder=await organize("folder",{folderId:null,expectedName:null,input:{name:" Test Folder "}});
    assert.equal(createdFolder.error,undefined,JSON.stringify(createdFolder));const folder=createdFolder.workspace.folders.find(f=>f.name==="Test Folder");
    assert.equal((await organize("folder",{folderId:null,expectedName:null,input:{name:"test folder"}})).code,"LIVE_FOLDER_NAME");
    assert.equal((await organize("folder",{folderId:folder.id,expectedName:"wrong",input:{name:"Renamed"}})).code,"LIVE_STALE");
    const renamedFolder=await organize("folder",{folderId:folder.id,expectedName:folder.name,input:{name:"Renamed Folder"}});
    assert.equal(renamedFolder.workspace.folders.find(f=>f.id===folder.id).name,"Renamed Folder");
    const created=await organize("case",{caseId:null,baseRevision:null,input:{name:"Generated new case",category:"work",notes:"Notes",description:"Description"}});
    assert.equal(created.error,undefined,JSON.stringify(created));assert.equal(created.case.revision,1);assert.equal(created.case.folderId,null);
    const renamed=await organize("case",{caseId:a.id,baseRevision:a.revision,input:{name:"Renamed existing case"}});
    assert.equal(renamed.error,undefined,JSON.stringify(renamed));assert.equal(renamed.case.name,"Renamed existing case");
    assert.equal((await organize("assignFolder",{caseId:a.id,baseRevision:a.revision,folderId:folder.id})).code,"LIVE_STALE");
    const moved=await organize("assignFolder",{caseId:a.id,baseRevision:renamed.case.revision,folderId:folder.id});
    assert.equal(moved.case.folderId,folder.id);
    const back=await organize("assignFolder",{caseId:a.id,baseRevision:moved.case.revision,folderId:null});
    assert.equal(back.case.folderId,null);
    const newMoved=await organize("assignFolder",{caseId:created.case.id,baseRevision:created.case.revision,folderId:folder.id});
    assert.equal(newMoved.case.folderId,folder.id);
    const final=await invoke("snapshot");assert.deepEqual(final.images,initial.images);assert.deepEqual(final.cases.find(x=>x.id===b.id),b);
    assert.deepEqual(back.case.incidents,a.incidents);assert.deepEqual(back.case.documents,a.documents);
    remove();remove=undefined;await ctl.close();ctl=undefined;
    reopened=await work.openWorkingCopy(workingPath,{password});
    const raw=reopened.snapshot.cases.find(c=>c.id===a.id);
    assert.deepEqual(raw.legacyCustomField,{notes:"Retain exactly"});assert.equal(raw.name,"Renamed existing case");
    assert.equal(raw.folderId,null);
    assert.equal(reopened.snapshot.cases.find(c=>c.id===created.case.id).folderId,folder.id);
    assert.equal(reopened.snapshot.workspace.folders.find(f=>f.id===folder.id).name,"Renamed Folder");
  }finally{remove?.();await ctl?.close();work.closeWorkingCopy(reopened);rmSync(root,{recursive:true,force:true});}
});
