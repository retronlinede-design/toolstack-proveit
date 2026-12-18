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
async function setup(root,scale=false){
  const paths=Object.fromEntries(["original","migrationBackup","working","workingBackup","recovery"].map(name=>[name,join(root,name)]));
  for(const path of Object.values(paths))mkdirSync(path);
  const a=(id,imageId)=>({id,name:"Generated original",storage:{type:"indexeddb",imageId}});
  const cases=[
    {id:"private-case-a",name:"PRIVATE GENERATED CASE A",revision:8,incidents:[{id:"inc",title:"PRIVATE INCIDENT"}],documents:[{id:"doc",title:"PRIVATE DOCUMENT",attachments:[a("a","image-a")]}],tasks:[{id:"task",title:"Generated missing",attachments:[a("b","absent")]}],legacyCustomField:{notes:"Retain exactly"}},
    {id:"private-case-b",name:"PRIVATE GENERATED CASE B",revision:3,evidence:[{id:"evidence",title:"PRIVATE EVIDENCE",attachments:[a("c","image-b")]}]},
  ];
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
