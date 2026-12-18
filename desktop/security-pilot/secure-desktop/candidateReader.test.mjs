import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync,mkdtempSync,writeFileSync,readFileSync,readdirSync,renameSync,rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildFullBackupAllPayload } from "../../../src/backup/fullBackup.js";
import { inspectMigrationFile } from "./migrationCheck.mjs";
import { CASE_URL,configureCaseSession } from "./caseViewSecurity.mjs";
import { CANDIDATE_VIEW_PREFIX,installCandidateHandlers } from "./fullAppSecurity.mjs";
import { prepareCandidateView } from "./full-app/candidateViewData.js";
let api,migration,provider,primitives,controllerModule;
try{api=await import("./candidateReader.mjs");migration=await import("./migrationCandidate.mjs");provider=await import("./migrationVaultProvider.mjs");primitives=await import("../securityPrimitives.mjs");controllerModule=await import("./controller.mjs");}
catch(error){if(error.code!=="ERR_MODULE_NOT_FOUND"||!/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message))throw error;}
const password="generated-candidate-reader-passphrase";
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==";
const pdf="data:application/pdf;base64,JVBERi0xLjQKJSVFT0Y=";
async function setup(root){
  const w=join(root,"workspace"),b=join(root,"backup"),r=join(root,"recovery");
  for(const path of [w,b,r])mkdirSync(path);
  const a=(id,imageId)=>({id,name:"Generated original",storage:{type:"indexeddb",imageId}});
  const cases=[{id:"generated-reader-case",name:"Generated private reader case",revision:8,incidents:[{id:"incident",title:"Generated private incident"}],
    documents:[{id:"doc",title:"Generated document",attachments:[a("a","png"),a("b","pdf")]}],tasks:[{id:"task",title:"Generated missing",attachments:[a("c","absent")]}]}];
  const source=await buildFullBackupAllPayload({cases,folders:[{id:"folder",name:"Generated folder"}]},{getImageById:async id=>({png:{dataUrl:png},pdf:{dataUrl:pdf}}[id])});
  const sourcePath=join(root,"source.json");writeFileSync(sourcePath,JSON.stringify(source));
  const checked=await inspectMigrationFile(sourcePath);
  const plan=await migration.prepareCandidateMigration({sourcePath,sourceSha256:checked.fileSha256,password,confirm:async()=>true,chooseDestination:async purpose=>purpose==="migration-workspace"?w:b});
  return {created:await migration.migrateCandidate(plan),r,identity:plan.recoveryIdentity};
}
test("candidate closes and reopens read-only; separate generation recovers after source renamed; exact logical data and originals preserved",{skip:!api},async()=>{
  const root=mkdtempSync(join(homedir(),"proveit-reader-generated-"));
  let reader,readOnly,controller;
  try{
    const {created,r,identity}=await setup(root),original=created.workspacePath,backup=created.backupPath;
    const db=join(original,"workspace.sqlite"),before=hash(db),backupBefore=hash(join(backup,"workspace.sqlite"));
    reader=api.createCandidateReader({chooseCandidate:async()=>original});
    assert.equal((await reader.choose()).state,"locked");
    assert.equal(reader.status().summary,undefined);
    await assert.rejects(reader.unlock({password:"wrong-generated-passphrase"}),/CANDIDATE_UNLOCK_FAILED/);
    const opened=await reader.unlock({password});
    assert.equal(opened.summary.logicalSha256,created.result.logicalSha256);
    assert.equal(opened.summary.caseCount,1);assert.equal(opened.summary.missingReferences,1);
    const snap=await reader.view("snapshot");
    assert.equal(snap.syntheticOnly,false);assert.equal(snap.readOnly,true);assert.equal(snap.cases[0].revision,8);
    assert.deepEqual(prepareCandidateView(snap).cases,snap.cases);
    assert.deepEqual(snap.images.map(x=>x.id).sort(),["pdf","png"]);
    assert.equal((await reader.view("original","png")).image.dataUrl,png);
    const unsupported=(await reader.view("original","pdf")).image;
    assert.equal(unsupported.verified,true);assert.equal(unsupported.previewAvailable,false);assert.equal(unsupported.dataUrl,undefined);
    await assert.rejects(reader.view("original","absent"),/INVALID_REQUEST/);
    await assert.rejects(reader.view("record",{}),/INVALID_REQUEST/);
    reader.lock();assert.equal(reader.status().summary,undefined);
    await assert.rejects(reader.view("snapshot"),/CANDIDATE_LOCKED/);reader.close();reader=undefined;
    assert.equal(hash(db),before);
    let copied;
    controller=controllerModule.createSecureDesktopController({chooseCandidate:async()=>original,copyToClipboard:text=>{copied=text;}});
    assert.equal((await controller.execute("chooseCandidate")).candidate.state,"locked");
    await assert.rejects(controller.candidateView("snapshot"),/CANDIDATE_LOCKED/);
    await controller.execute("unlockCandidatePassword",password);
    await controller.execute("copyCandidateResult");
    assert.equal(JSON.parse(copied).logicalSha256,created.result.logicalSha256);
    for(const secret of [original,password,identity,"Generated private reader case","generated-reader-case"])assert.ok(!copied.includes(secret));
    await assert.rejects(controller.execute("saveSample"),/CANDIDATE_LOCK_FIRST/);
    await assert.rejects(controller.fullView("record",{}),/LOCKED/);
    await assert.rejects(controller.candidateView("record",{}),/INVALID_REQUEST/);
    await controller.execute("lockCandidate");
    assert.equal((await controller.execute("status")).candidate.summary,undefined);
    await controller.close();controller=undefined;
    assert.equal(hash(db),before);
    const key=await primitives.unlockEnvelope(join(original,"password-key.age"),{password},provider.CANDIDATE_KEY_FORMAT);
    readOnly=provider.createCandidateAdapter(key,original).openReadOnly(db);
    assert.equal(readOnly.commitWorkspace,undefined);assert.equal(readOnly.repository.saveCase,undefined);readOnly.close();readOnly=undefined;
    renameSync(original,original+"-temporarily-unavailable"); // no active source
    reader=api.createCandidateReader({chooseCandidateBackup:async()=>backup,chooseDestination:async()=>r});
    await assert.rejects(reader.recover({password:"wrong-generated-passphrase"}),error=>error.code==="CANDIDATE_RECOVERY_FAILED_CREDENTIAL");
    await assert.rejects(api.recoverCandidateBackup({selected:backup,destination:backup,credentials:{password}}),error=>error.code==="CANDIDATE_RECOVERY_FAILED_DESTINATION");
    assert.deepEqual(readdirSync(r),[]);
    const locked=await reader.recover({recoveryIdentity:identity});assert.equal(locked.state,"locked");assert.equal(locked.summary,undefined);
    const recovered=await reader.unlock({password});
    assert.equal(recovered.summary.recovered.verified,true);assert.equal(recovered.summary.recovered.logicalMatch,true);
    assert.equal(recovered.summary.recovered.method,"recovery");assert.equal(recovered.summary.logicalSha256,created.result.logicalSha256);
    assert.equal((await reader.view("snapshot")).cases[0].name,"Generated private reader case");
    assert.equal(hash(join(backup,"workspace.sqlite")),backupBefore);
    reader.close();reader=undefined;
    const completed=readdirSync(r);
    const manifest=join(backup,migration.BACKUP_READY),originalManifest=readFileSync(manifest);
    const tampered=JSON.parse(originalManifest);tampered.files["workspace.sqlite"].sha256="0".repeat(64);writeFileSync(manifest,JSON.stringify(tampered));
    reader=api.createCandidateReader({chooseCandidateBackup:async()=>backup,chooseDestination:async()=>r});
    await assert.rejects(reader.recover({password}),error=>error.code==="CANDIDATE_RECOVERY_FAILED_SOURCE");
    assert.deepEqual(readdirSync(r),completed);
    writeFileSync(manifest,originalManifest);
  }finally{await controller?.close();readOnly?.close();reader?.close();rmSync(root,{recursive:true,force:true});}
});
test("real reader IPC exposes only snapshot and original with exact owner/main frame, no write method",async()=>{
  const handlers=new Map(),frame={url:CASE_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
  const calls=[];
  const remove=installCandidateHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,{candidateView:async(...args)=>{calls.push(args);return {ok:true};}});
  assert.deepEqual([...handlers.keys()].sort(),[CANDIDATE_VIEW_PREFIX+"original",CANDIDATE_VIEW_PREFIX+"snapshot"]);
  const event={sender:contents,senderFrame:frame},snap=handlers.get(CANDIDATE_VIEW_PREFIX+"snapshot");
  assert.equal((await snap(event,"arbitrary")).code,"INVALID_REQUEST");
  assert.equal((await snap({sender:{},senderFrame:frame})).code,"REJECTED_SENDER");
  assert.equal((await snap(event)).ok,true);
  assert.deepEqual(calls,[["snapshot"]]);remove();assert.equal(handlers.size,0);
});
test("candidate asset gate only allows exact local assets and bounded raster data, denies SVG and remote URLs",()=>{
  let filter;
  const assets=new Map([[CASE_URL,{bytes:Buffer.from("x"),type:"text/html"}]]);
  configureCaseSession({setPermissionCheckHandler(){},setPermissionRequestHandler(){},setDevicePermissionHandler(){},webRequest:{onBeforeRequest(fn){filter=fn;}},on(){},protocol:{handle(){}}},assets,{candidateImages:true});
  const cancel=(url,resourceType="image")=>{let result;filter({url,resourceType},v=>{result=v.cancel;});return result;};
  assert.equal(cancel(png),false);assert.equal(cancel("data:image/jpeg;base64,/9j/"),false);
  assert.equal(cancel("data:image/svg+xml;base64,YQ=="),true);
  assert.equal(cancel(pdf),true);assert.equal(cancel("https://example.test/x.jpg"),true);
  assert.equal(cancel(png,"script"),true);
});


test("recovery stages surface safe fixed diagnostics and cannot leak native errors",{skip:!api},async()=>{
  const {safeError}=await import("./security.mjs");
  const {PilotError}=controllerModule;
  for(const [code,message] of Object.entries(api.recoveryFailureMessages)){
    const error=new PilotError(code);
    error.message="GENERATED PRIVATE PATH OR KEY";
    const result=safeError(error);
    assert.equal(result.code,code);
    assert.equal(result.error,message+" Existing workspace and backup were not replaced.");
    assert.doesNotMatch(JSON.stringify(result),/GENERATED PRIVATE/);
  }
});

test("desktop IPC recovery-key unlock after restart distinguishes checksum, unrelated identity and integrity failures", {skip:!api}, async()=>{
  const {generateIdentity,identityToRecipient}=await import("age-encryption");
  const {installSecureHandlers,CHANNEL_PREFIX,PILOT_URL}=await import("./security.mjs");
  const root=mkdtempSync(join(homedir(),"proveit-reader-key-generated-"));
  let controller,remove;
  try {
    const {created,r,identity}=await setup(root);
    let selected=created.workspacePath;
    const backup=created.backupPath;
    const files=["workspace.sqlite","password-key.age","recovery-key.age",migration.BACKUP_READY];
    const fingerprint=dir=>Object.fromEntries(files.filter(name=>readdirSync(dir).includes(name)).map(name=>[name,hash(join(dir,name))]));
    const originalBefore=fingerprint(selected),backupBefore=fingerprint(backup);
    // Exercise the same named IPC channels selected by the real dashboard
    // form, with owner-frame and credential validation enabled.
    const handlers=new Map(),frame={url:PILOT_URL,parent:null},contents={mainFrame:frame,isDestroyed:()=>false};
    const event={sender:contents,senderFrame:frame};
    let copied;
    async function restart(){
      remove?.();await controller?.close();
      controller=controllerModule.createSecureDesktopController({chooseCandidate:async()=>selected,chooseCandidateBackup:async()=>backup,chooseDestination:async()=>r,copyToClipboard:text=>{copied=text;}});
      remove=installSecureHandlers({handle:(key,handler)=>handlers.set(key,handler),removeHandler:key=>handlers.delete(key)},contents,controller);
    }
    const invoke=(action,...args)=>handlers.get(CHANNEL_PREFIX+action)(event,...args);
    const getCode=async(action,credential,expected)=>{
      const result=await invoke(action,credential);
      assert.equal(result.code,expected);
      assert.match(result.error,/^U0[1-5] · /);
      assert.equal((await invoke("status")).candidate.state,"locked");
      assert.equal((await invoke("status")).candidate.summary,undefined);
      for(const secret of [identity,password,selected,backup])assert.ok(!JSON.stringify(result).includes(secret));
    };
    await restart();
    assert.equal((await invoke("chooseCandidate")).candidate.state,"locked");
    const brokenChecksum=identity.slice(0,-1)+(identity.endsWith("Q")?"P":"Q");
    await getCode("unlockCandidateRecovery",brokenChecksum,"CANDIDATE_UNLOCK_FAILED_KEY_FORMAT");
    const other=await generateIdentity();
    await getCode("unlockCandidateRecovery",other,"CANDIDATE_UNLOCK_FAILED_ENVELOPE");
    // The correct key succeeds after two failed attempts, including the same
    // controller validation and native database read-only verification.
    const original=await invoke("unlockCandidateRecovery",identity);
    assert.equal(original.candidate.summary.logicalSha256,created.result.logicalSha256);
    assert.equal(original.candidate.summary.originalCount,2);
    assert.equal(original.candidate.summary.missingReferences,1);
    await invoke("copyCandidateResult");
    assert.equal(JSON.parse(copied).verified,true);
    for(const secret of [identity,password,selected,backup])assert.ok(!copied.includes(secret));
    assert.deepEqual(fingerprint(selected),originalBefore);
    await restart();
    await invoke("chooseCandidate");
    const byPassword=await invoke("unlockCandidatePassword",password);
    assert.equal(byPassword.candidate.summary.logicalSha256,original.candidate.summary.logicalSha256);
    await restart();

    // Independent recovery can use the saved key end-to-end, not the password
    // or an active workspace session; the restored copy also uses that key.
    renameSync(selected,selected+"-offline");
    const recovered=await invoke("recoverCandidateRecovery",identity);
    assert.equal(recovered.candidate.state,"locked");
    selected=recovered.candidate.workspacePath;
    const unlocked=await invoke("unlockCandidateRecovery",identity);
    assert.equal(unlocked.candidate.summary.recovered.method,"recovery");
    assert.equal(unlocked.candidate.summary.logicalSha256,created.result.logicalSha256);
    await restart();
    await invoke("chooseCandidate");
    const reopened=await invoke("unlockCandidateRecovery",identity);
    assert.equal(reopened.candidate.summary.logicalSha256,created.result.logicalSha256);
    assert.deepEqual(fingerprint(backup),backupBefore);
    await restart();

    // Inject faults only into the generated recovered test copy. A matching
    // credential and successfully decrypted envelope must not bypass DB checks.
    const envelope=join(selected,"recovery-key.age"),savedEnvelope=readFileSync(envelope);
    const key=await primitives.unlockEnvelope(join(selected,"password-key.age"),{password},provider.CANDIDATE_KEY_FORMAT);
    const wrongKey={...key,databaseKey:key.databaseKey.replace(/^./,key.databaseKey[0]==="0"?"1":"0")};
    const wrongEnvelopes=await primitives.createKeyEnvelopes(wrongKey,password,await identityToRecipient(identity),provider.CANDIDATE_KEY_FORMAT);
    writeFileSync(envelope,wrongEnvelopes.recovery);
    await invoke("chooseCandidate");
    await getCode("unlockCandidateRecovery",identity,"CANDIDATE_UNLOCK_FAILED_OPEN");
    writeFileSync(envelope,savedEnvelope);
    const marker=join(selected,migration.CANDIDATE_READY),savedMarker=readFileSync(marker);
    const wrongMarker=JSON.parse(savedMarker);
    wrongMarker.logicalSha256="0".repeat(64);
    writeFileSync(marker,JSON.stringify(wrongMarker));
    await getCode("unlockCandidateRecovery",identity,"CANDIDATE_UNLOCK_FAILED_VERIFY");
    writeFileSync(marker,savedMarker);
    // Existing rate limit remains in place for staged unlock failures.
    await getCode("unlockCandidateRecovery",other,"CANDIDATE_UNLOCK_FAILED_ENVELOPE");
    assert.equal((await invoke("unlockCandidateRecovery",identity)).code,"TRY_LATER");
    await restart();
    await invoke("chooseCandidate");
    assert.equal((await invoke("unlockCandidateRecovery",identity)).candidate.summary.verified,true);
    assert.deepEqual(fingerprint(backup),backupBefore);
    assert.deepEqual(fingerprint(created.workspacePath+"-offline"),originalBefore);
  }finally{remove?.();await controller?.close();rmSync(root,{recursive:true,force:true});}
});

test("candidate unlock diagnostics only expose fixed safe codes", {skip:!api},async()=>{
  const {safeError}=await import("./security.mjs");
  for(const [code,message] of Object.entries(api.unlockFailureMessages)){
    const error=new controllerModule.PilotError(code);
    error.message="PRIVATE EXCEPTION OR CREDENTIAL";
    assert.deepEqual(safeError(error),{code,error:message+" No case data was changed."});
  }
});
