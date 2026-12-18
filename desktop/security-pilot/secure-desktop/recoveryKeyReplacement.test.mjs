import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync,mkdtempSync,writeFileSync,readFileSync,readdirSync,renameSync,rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildFullBackupAllPayload } from "../../../src/backup/fullBackup.js";
import { inspectMigrationFile } from "./migrationCheck.mjs";
let replacement,migration,controllerModule,provider,primitives,security;
try{
  replacement=await import("./recoveryKeyReplacement.mjs");migration=await import("./migrationCandidate.mjs");
  controllerModule=await import("./controller.mjs");provider=await import("./migrationVaultProvider.mjs");
  primitives=await import("../securityPrimitives.mjs");security=await import("./security.mjs");
}catch(error){if(error.code!=="ERR_MODULE_NOT_FOUND"||!/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message))throw error;}
const password="generated-recovery-replacement-passphrase";
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const fingerprint=dir=>Object.fromEntries(readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()).map(x=>[x.name,hash(join(dir,x.name))]));
const rejectCode=(promise,code)=>assert.rejects(promise,error=>error.code===code);
async function setup(root,scale=false){
  const paths=Object.fromEntries(["original","backup","newWorkspace","newBackup","restore"].map(name=>[name,join(root,name)]));
  for(const path of Object.values(paths))mkdirSync(path);
  const a=(id,imageId)=>({id,name:"Generated original",storage:{type:"indexeddb",imageId}});
  const cases=[
    {id:"private-generated-case-a",name:"PRIVATE GENERATED CASE A",revision:8,incidents:[{id:"inc",title:"PRIVATE INCIDENT"}],documents:[{id:"doc",title:"PRIVATE DOCUMENT",attachments:[a("a","image-a")]}],tasks:[{id:"task",title:"Generated missing",attachments:[a("b","absent")]}]},
    {id:"private-generated-case-b",name:"PRIVATE GENERATED CASE B",revision:3,evidence:[{id:"evidence",title:"PRIVATE EVIDENCE",attachments:[a("c","image-b")]}]},
  ];
  let payload;
  if(scale){
    const generated=Array.from({length:10},(_,i)=>({id:"generated-scale-case-"+i,name:"Generated scale case "+i,revision:i+1,documents:[],tasks:[]}));
    for(let i=0;i<157;i++)generated[i%10].documents.push({id:"doc-"+i,title:"Generated document",attachments:[{id:"ref-"+i,name:"Generated binary",size:1500000,storage:{type:"indexeddb",imageId:"image-"+i%81}}]});
    generated[0].tasks.push({id:"missing-task",title:"Generated missing",attachments:[a("missing","absent")]});
    payload=await buildFullBackupAllPayload({cases:generated,folders:Array.from({length:4},(_,i)=>({id:"folder-"+i,name:"Generated folder "+i}))},
      {getImageById:async id=>id==="absent"?undefined:{dataUrl:"data:application/octet-stream;base64,"+Buffer.alloc(1500000,Number(id.slice(6))+1).toString("base64")}});
  }else{
    payload=await buildFullBackupAllPayload({cases,folders:[{id:"folder",name:"Generated folder"}]},
      {getImageById:async id=>({"image-a":{dataUrl:"data:text/plain;base64,QUxQSEE="},"image-b":{dataUrl:"data:text/plain;base64,QkVUQQ=="}}[id])});
  }
  const sourcePath=join(root,"source.json");writeFileSync(sourcePath,JSON.stringify(payload));payload=null;
  const checked=await inspectMigrationFile(sourcePath);
  const plan=await migration.prepareCandidateMigration({sourcePath,sourceSha256:checked.fileSha256,password,confirm:async()=>true,
    chooseDestination:async purpose=>purpose==="migration-workspace"?paths.original:paths.backup});
  const created=await migration.migrateCandidate(plan);
  return {...paths,created,identity:plan.recoveryIdentity};
}
test("password-authorized recovery-key replacement preserves source, verifies re-entry, independently restores and opens with both new credentials",{skip:!replacement},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-recovery-replacement-generated-"));
  let ctl,remove;
  try{
    const f=await setup(root),source=f.created.backupPath,original=f.created.workspacePath;
    const originalBefore=fingerprint(original),sourceBefore=fingerprint(source);
    // Demonstrate that this process does not depend on original or browser data.
    renameSync(original,original+"-offline");rmSync(join(root,"source.json"));
    let copied,destinationCalls=0,mode="cancel",selectedCalls=0;
    const paths=purpose=>purpose==="replacement-workspace"?f.newWorkspace:purpose==="replacement-backup"?(mode==="cancel"?null:mode==="nested"?f.newWorkspace:f.newBackup):f.restore;
    ctl=controllerModule.createSecureDesktopController({chooseCandidate:async()=>{selectedCalls++;return null;},
      chooseCandidateBackup:async()=>source,chooseDestination:async purpose=>{destinationCalls++;return paths(purpose);},copyToClipboard:text=>{copied=text;}});
    const handlers=new Map(),frame={url:security.PILOT_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
    const event={sender:contents,senderFrame:frame};
    remove=security.installSecureHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,ctl);
    const invoke=(action,...args)=>handlers.get(security.CHANNEL_PREFIX+action)(event,...args);
    assert.equal((await invoke("prepareRecoveryReplacement","wrong-generated-passphrase")).code,"REPLACEMENT_PASSWORD_FAILED");
    assert.equal(destinationCalls,0);
    assert.equal((await invoke("prepareRecoveryReplacement",password)).replacementPrepared,undefined);
    assert.deepEqual(readdirSync(f.newWorkspace),[]);assert.deepEqual(readdirSync(f.newBackup),[]);
    mode="nested";
    assert.equal((await invoke("prepareRecoveryReplacement",password)).code,"REPLACEMENT_DESTINATION_FAILED");
    mode="ok";
    const first=await invoke("prepareRecoveryReplacement",password);
    assert.equal(first.replacementPrepared,true);assert.match(first.replacementRecoveryKey,/^AGE-SECRET-KEY-1/);
    assert.equal((await invoke("status")).replacementRecoveryKey,undefined);
    assert.equal((await invoke("create",password)).code,"REPLACEMENT_PENDING");
    assert.equal((await invoke("chooseCandidate")).code,"REPLACEMENT_PENDING");
    assert.equal((await invoke("finishRecoveryReplacement",f.identity)).code,"REPLACEMENT_KEY_MISMATCH");
    assert.equal((await invoke("status")).replacementPrepared,true);
    assert.deepEqual(readdirSync(f.newWorkspace),[]);assert.deepEqual(readdirSync(f.newBackup),[]);
    assert.equal((await invoke("cancelRecoveryReplacement")).replacementPrepared,undefined);
    assert.deepEqual(readdirSync(f.newWorkspace),[]);assert.deepEqual(readdirSync(f.newBackup),[]);
    const second=await invoke("prepareRecoveryReplacement",password),newKey=second.replacementRecoveryKey;
    assert.notEqual(newKey,first.replacementRecoveryKey);assert.notEqual(newKey,f.identity);
    assert.equal((await invoke("finishRecoveryReplacement",first.replacementRecoveryKey)).code,"REPLACEMENT_KEY_MISMATCH");
    const result=await invoke("finishRecoveryReplacement",newKey);
    assert.equal(result.error,undefined);
    assert.equal(result.replacementRecoveryKey,undefined);assert.equal(result.replacementPrepared,undefined);
    const {workspacePath,backupPath,result:summary}=result.replacementResult;
    assert.equal(workspacePath,second.replacementTargets.workspacePath);
    assert.equal(backupPath,second.replacementTargets.backupPath);
    assert.equal(workspacePath.slice(-36),backupPath.slice(-36));
    assert.equal(summary.caseCount,2);assert.equal(summary.originalCount,2);assert.equal(summary.missingReferences,1);
    assert.equal(summary.logicalSha256,f.created.result.logicalSha256);
    assert.equal(summary.sourceSha256,f.created.result.sourceSha256);
    assert.equal(summary.databaseKeyRotated,false);assert.equal(summary.passwordVerified,true);assert.equal(summary.recoveryKeyVerified,true);
    assert.equal(summary.backup.passwordAndRecoveryEnvelopesVerified,true);
    assert.equal(hash(join(workspacePath,"workspace.sqlite")),sourceBefore["workspace.sqlite"]);
    assert.equal(hash(join(backupPath,"workspace.sqlite")),sourceBefore["workspace.sqlite"]);
    assert.notEqual(hash(join(backupPath,"recovery-key.age")),sourceBefore["recovery-key.age"]);
    assert.deepEqual(fingerprint(source),sourceBefore);
    assert.deepEqual(fingerprint(original+"-offline"),originalBefore);
    // The old backup retained its original recovery credential; the new key
    // is not a revocation of previous credentials or a database key rotation.
    const originalKey=await primitives.unlockEnvelope(join(source,"recovery-key.age"),{recoveryIdentity:f.identity},provider.CANDIDATE_KEY_FORMAT);
    assert.deepEqual(originalKey,await primitives.unlockEnvelope(join(backupPath,"recovery-key.age"),{recoveryIdentity:newKey},provider.CANDIDATE_KEY_FORMAT));
    await assert.rejects(primitives.unlockEnvelope(join(backupPath,"recovery-key.age"),{recoveryIdentity:f.identity},provider.CANDIDATE_KEY_FORMAT));
    await assert.rejects(primitives.unlockEnvelope(join(source,"recovery-key.age"),{recoveryIdentity:newKey},provider.CANDIDATE_KEY_FORMAT));
    await invoke("copyReplacementResult");
    assert.deepEqual(JSON.parse(copied),summary);
    for(const secret of [newKey,f.identity,password,root,"PRIVATE GENERATED CASE A","private-generated-case-a",originalKey.databaseKey])assert.ok(!copied.includes(secret));
    assert.equal((await invoke("chooseCandidate")).code,"REPLACEMENT_RESULT_PENDING");
    const locked=await invoke("openReplacementCandidate");
    assert.equal(locked.candidate.workspacePath,workspacePath);assert.equal(locked.candidate.state,"locked");assert.equal(locked.replacementResult,undefined);
    assert.equal(selectedCalls,0); // trusted result, no folder guessing or renderer-selected paths
    const unlocked=await invoke("unlockCandidateRecovery",newKey);
    assert.equal(unlocked.candidate.summary.logicalSha256,summary.logicalSha256);
    await invoke("lockCandidate");
    assert.equal((await invoke("unlockCandidatePassword",password)).candidate.summary.logicalSha256,summary.logicalSha256);
    await invoke("lockCandidate");
    assert.equal((await invoke("unlockCandidateRecovery",f.identity)).code,"CANDIDATE_UNLOCK_FAILED_ENVELOPE");
    assert.equal((await invoke("unlockCandidateRecovery",newKey)).candidate.summary.verified,true);
    remove();remove=undefined;await ctl.close();ctl=undefined;
    // New native session; both original and newly created workspace offline.
    const newBefore=fingerprint(backupPath);
    renameSync(workspacePath,workspacePath+"-offline");
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>backupPath,chooseDestination:async()=>f.restore});
    assert.equal((await ctl.execute("recoverCandidateRecovery",newKey)).candidate.state,"locked");
    const fromBackup=await ctl.execute("unlockCandidateRecovery",newKey);
    assert.equal(fromBackup.candidate.summary.recovered.method,"recovery");
    assert.equal(fromBackup.candidate.summary.logicalSha256,summary.logicalSha256);
    await ctl.execute("lockCandidate");
    assert.equal((await ctl.execute("unlockCandidatePassword",password)).candidate.summary.logicalSha256,summary.logicalSha256);
    assert.deepEqual(fingerprint(backupPath),newBefore);
    assert.deepEqual(fingerprint(source),sourceBefore);
  }finally{remove?.();await ctl?.close();rmSync(root,{recursive:true,force:true});}
});

test("source changes, wrong logical digest and damaged new envelope fail closed without modifying old data",{skip:!replacement},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-recovery-replacement-faults-"));
  try{
    const f=await setup(root),source=f.created.backupPath,manifest=join(source,migration.BACKUP_READY),originalManifest=readFileSync(manifest);
    const before=fingerprint(source),originalBefore=fingerprint(f.created.workspacePath);
    const prepare=()=>replacement.prepareRecoveryReplacement({password,chooseBackup:async()=>source,
      chooseDestination:async purpose=>purpose==="replacement-workspace"?f.newWorkspace:f.newBackup});
    const assertEmpty=()=>{assert.deepEqual(readdirSync(f.newWorkspace),[]);assert.deepEqual(readdirSync(f.newBackup),[]);};
    let {plan,recoveryIdentity}=await prepare();
    const wrongManifest=JSON.parse(originalManifest);wrongManifest.logicalSha256="0".repeat(64);
    writeFileSync(manifest,JSON.stringify(wrongManifest));
    await rejectCode(replacement.replaceRecoveryKey(plan,recoveryIdentity),"REPLACEMENT_SOURCE_CHANGED");
    assertEmpty();
    ({plan,recoveryIdentity}=await prepare());
    // File hashes and password match, but the complete source logical digest must match too.
    await rejectCode(replacement.replaceRecoveryKey(plan,recoveryIdentity),"REPLACEMENT_VERIFY_FAILED");
    assertEmpty();
    writeFileSync(manifest,originalManifest);
    ({plan,recoveryIdentity}=await prepare());
    // An existing destination (even at the exact planned UUID) is never
    // overwritten or treated as a folder allocated by this invocation.
    mkdirSync(plan.backupPath);
    writeFileSync(join(plan.backupPath,"existing.txt"),"KEEP EXISTING");
    await rejectCode(replacement.replaceRecoveryKey(plan,recoveryIdentity),"REPLACEMENT_DESTINATION_FAILED");
    assert.deepEqual(readdirSync(f.newWorkspace),[]);
    assert.equal(readFileSync(join(plan.backupPath,"existing.txt"),"utf8"),"KEEP EXISTING");
    rmSync(plan.backupPath,{recursive:true});
    ({plan,recoveryIdentity}=await prepare());
    plan.envelopes.recovery=Buffer.from("generated damaged recovery envelope");
    await rejectCode(replacement.replaceRecoveryKey(plan,recoveryIdentity),"REPLACEMENT_VERIFY_FAILED");
    assertEmpty();
    assert.deepEqual(fingerprint(source),before);
    assert.deepEqual(fingerprint(f.created.workspacePath),originalBefore);
    for(const [code,message] of Object.entries(replacement.replacementFailureMessages)){
      const error=new controllerModule.PilotError(code);error.message="PRIVATE GENERATED KEY AND PATH";
      assert.deepEqual(security.safeError(error),{code,error:message+" Existing workspace and backup were not replaced."});
    }
  }finally{rmSync(root,{recursive:true,force:true});}
});

test("dashboard replacement controls and preload use explicit bounded commands, without copying secrets to summaries",()=>{
  const read=name=>readFileSync(new URL(name,import.meta.url),"utf8");
  const html=read("./index.html"),renderer=read("./renderer.js"),preload=read("./preload.cjs");
  for(const id of ["replacementForm","replacementPassword","replacementKey","replacementKeySaved","replacementConfirmForm","replacementConfirmKey","replacementComplete","replacementWorkspacePath","replacementBackupPath"]){
    assert.ok(html.includes('id="'+id+'"'),id);
    assert.ok(renderer.includes('"'+id+'"'),id);
  }
  assert.match(html,/id="replacementKey" readonly/);
  assert.match(html,/id="replacementConfirmKey" type="password"/);
  assert.match(renderer,/const \{ recoveryKey, migrationRecoveryKey, replacementRecoveryKey, \.\.\.safeModel \} = result;/);
  for(const action of ["prepareRecoveryReplacement","finishRecoveryReplacement","cancelRecoveryReplacement","copyReplacementResult","openReplacementCandidate","dismissReplacementResult"]){
    assert.match(preload,new RegExp(action+':'));
    assert.ok(renderer.includes('"'+action+'"')||html.includes('data-action="'+action+'"'),action);
  }
  assert.doesNotMatch(renderer,/localStorage\.|sessionStorage\./);
});


test("actual-scale generated backup replacement: 10 cases, 81 originals, 157 available references",{skip:!replacement||process.env.PROVEIT_REPLACEMENT_SCALE!=="1"},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-recovery-replacement-scale-"));
  let ctl;
  try{
    const f=await setup(root,true),source=f.created.backupPath;
    const before=fingerprint(source);
    renameSync(f.created.workspacePath,f.created.workspacePath+"-offline");rmSync(join(root,"source.json"));
    const {plan,recoveryIdentity}=await replacement.prepareRecoveryReplacement({password,chooseBackup:async()=>source,
      chooseDestination:async purpose=>purpose==="replacement-workspace"?f.newWorkspace:f.newBackup});
    const result=await replacement.replaceRecoveryKey(plan,recoveryIdentity);
    assert.equal(result.result.caseCount,10);assert.equal(result.result.folderCount,4);
    assert.equal(result.result.originalCount,81);assert.equal(result.result.missingReferences,1);
    assert.equal(result.result.logicalSha256,f.created.result.logicalSha256);
    assert.equal(hash(join(result.workspacePath,"workspace.sqlite")),before["workspace.sqlite"]);
    assert.equal(hash(join(result.backupPath,"workspace.sqlite")),before["workspace.sqlite"]);
    renameSync(result.workspacePath,result.workspacePath+"-offline");
    ctl=controllerModule.createSecureDesktopController({chooseCandidateBackup:async()=>result.backupPath,chooseDestination:async()=>f.restore});
    assert.equal((await ctl.execute("recoverCandidateRecovery",recoveryIdentity)).candidate.state,"locked");
    const opened=await ctl.execute("unlockCandidateRecovery",recoveryIdentity);
    assert.equal(opened.candidate.summary.recovered.verified,true);
    assert.equal(opened.candidate.summary.logicalSha256,f.created.result.logicalSha256);
    assert.deepEqual(fingerprint(source),before);
  }finally{await ctl?.close();rmSync(root,{recursive:true,force:true});}
});

test("dashboard key-save and confirm transitions clear the displayed key, retry and select the new workspace",{skip:!replacement},async()=>{
  const {runInNewContext}=await import("node:vm");
  const html=readFileSync(new URL("./index.html",import.meta.url),"utf8");
  const renderer=readFileSync(new URL("./renderer.js",import.meta.url),"utf8");
  const ids=new Map(),actions=new Map(),elements=[];
  const tagged=(tag,id,action)=>{
    const el={tag,id,dataset:{action},hidden:false,disabled:false,value:"",textContent:"",handlers:new Map(),
      addEventListener(name,fn){this.handlers.set(name,fn);},replaceChildren(){},scrollIntoView(){},focus(){},
      querySelectorAll(){return [this.button??=tagged("button")];},querySelector(){return this.button??=tagged("button");}};
    elements.push(el);if(id)ids.set(id,el);if(action)actions.set(action,el);return el;
  };
  // Minimal DOM harness exercising the actual renderer event handlers; no
  // Electron runtime or filesystem paths are obtained from the renderer.
  for(const [,tag,attrs] of html.matchAll(/<([a-z]+)\b([^>]*)>/g)){
    const id=/\bid="([^"]+)"/.exec(attrs)?.[1],action=/\bdata-action="([^"]+)"/.exec(attrs)?.[1];
    if(id||action)tagged(tag,id,action);
  }
  const messageBox=tagged("section");
  const document={
    getElementById:id=>{assert.ok(ids.has(id),"Missing HTML id "+id);return ids.get(id);},
    querySelector:selector=>selector===".result"?messageBox:actions.get(/data-action="([^"]+)"/.exec(selector)?.[1]),
    querySelectorAll:selector=>selector==="[data-action]"?[...actions.values()]:elements.filter(x=>["button","input","select"].includes(x.tag)),
  };
  const secret="GENERATED-RECOVERY-KEY-NOT-A-REAL-IDENTITY",pass="generated-password";
  const welcome={state:"welcome",candidate:{state:"none"}},pending={...welcome,replacementPrepared:true,replacementTargets:{workspacePath:"generated-workspace-path",backupPath:"generated-backup-path"}};
  const completed={...welcome,replacementResult:{workspacePath:"generated-workspace-path",backupPath:"generated-backup-path",result:{caseCount:2,originalCount:2,missingReferences:1}}};
  let current=welcome,seenPass,seenKey;
  const bridge={
    status:async()=>current,
    prepareRecoveryReplacement:async value=>{seenPass=value;current=pending;return {...pending,replacementRecoveryKey:secret};},
    finishRecoveryReplacement:async value=>{seenKey=value;if(value!==secret)return {error:"Generated wrong re-entry"};current=completed;return current;},
    openReplacementCandidate:async()=>{current={...welcome,candidate:{state:"locked",workspacePath:"generated-workspace-path"}};return current;},
  };
  runInNewContext(renderer,{document,window:{scrollTo(){}},proveitSecurePilot:bridge});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const el=id=>ids.get(id);
  const event=(id,type)=>el(id).handlers.get(type)({preventDefault(){}});
  await tick();
  assert.equal(el("replacementForm").hidden,false);
  el("replacementPassword").value=pass;event("replacementForm","submit");await tick();
  assert.equal(seenPass,pass);assert.equal(el("replacementPassword").value,"");
  assert.equal(el("replacementKey").value,secret);assert.equal(el("replacementConfirmForm").hidden,true);
  assert.equal(el("replacementPlannedWorkspace").textContent,"generated-workspace-path");
  assert.equal(el("candidateChoose").hidden,true);assert.equal(el("otherWorkspaceOptions").hidden,true);
  event("replacementKeySaved","click");
  assert.equal(el("replacementKey").value,"");assert.equal(el("replacementKeyDisplay").hidden,true);
  assert.equal(el("replacementConfirmForm").hidden,false);
  el("replacementConfirmKey").value="wrong";event("replacementConfirmForm","submit");await tick();
  assert.equal(seenKey,"wrong");assert.equal(el("replacementConfirmKey").value,"");
  assert.equal(el("replacementConfirmForm").hidden,false);assert.equal(el("message").textContent,"Generated wrong re-entry");
  el("replacementConfirmKey").value=secret;event("replacementConfirmForm","submit");await tick();
  assert.equal(seenKey,secret);assert.equal(el("replacementConfirmKey").value,"");assert.equal(el("replacementKey").value,"");
  assert.equal(el("replacementComplete").hidden,false);
  assert.equal(el("replacementWorkspacePath").textContent,"generated-workspace-path");
  actions.get("openReplacementCandidate").handlers.get("click")();await tick();
  assert.equal(el("candidateLocked").hidden,false);
  assert.equal(el("readerWorkspacePath").textContent,"generated-workspace-path");
  assert.equal(el("candidateUnlockMethod").value,"recovery");assert.equal(el("candidateUnlockCredential").value,"");
  assert.equal(el("replacementComplete").hidden,true);
});
