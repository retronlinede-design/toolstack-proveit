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
