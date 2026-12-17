import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, realpathSync, rmSync, existsSync, statSync, openSync, closeSync, readSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
let api, security;
try { api = await import("./controller.mjs"); security = await import("./security.mjs"); }
catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message)) throw error;
}
const TEST_PASSWORD = "throwaway-06a-generated-passphrase";
const rootPath = name => join(realpathSync(tmpdir()), name);
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const expectCode = (promise, code) => assert.rejects(promise, error => error?.code === code);
const assertLocked = status => {
  assert.equal(status.state, "locked");
  for (const key of ["caseCount", "incidentCount", "originalCount", "revision", "backup", "restored", "recoveryKey", "databaseKey", "savedCases"]) assert.equal(Object.hasOwn(status,key),false);
};

test("secure desktop lifecycle: create, recovery acknowledgement, lock, both reopens, checkpoint and independent restores", { skip: !api }, async () => {
  let selected, root, recovery, copied, controller = api.createSecureDesktopController({ chooseDirectory: async () => selected, copyToClipboard: text => { copied = text; } });
  try {
    assert.equal((await controller.execute("status")).state, "welcome");
    await expectCode(controller.execute("saveSample"), "LOCKED");
    await expectCode(controller.execute("create", "short"), "INVALID_CREDENTIAL");
    const created = await controller.execute("create", TEST_PASSWORD);
    root = rootPath(created.workspace); selected = root; recovery = created.recoveryKey;
    assert.equal(created.state,"recovery"); assert.match(recovery,/^AGE-SECRET-KEY-1/);
    assert.equal((await controller.execute("status")).recoveryKey,undefined);
    await expectCode(controller.execute("saveSample"), "LOCKED");
    await expectCode(controller.execute("create", TEST_PASSWORD), "LOCK_FIRST");
    await controller.execute("acknowledge");
    const saved = await controller.execute("saveSample");
    assert.equal(saved.caseCount,1); assert.equal(saved.originalCount,1); assert.equal(saved.revision,1);
    const backup = await controller.execute("checkpoint");
    assert.equal(backup.backup.revision,1); assert.equal(backup.backup.verified,true);
    const newer = await controller.execute("saveSample");
    assert.equal(newer.revision,2);
    const generationName = readdirSync(join(root,"checkpoints")).find(n=>n.startsWith("generation-"));
    const generation = join(root,"checkpoints",generationName);
    const before = hash(join(generation,"workspace.sqlite"));
    for (const name of ["workspace.sqlite", "password-key.age", "recovery-key.age"]) {
      const bytes = readFileSync(join(generation,name));
      for (const secret of [TEST_PASSWORD,recovery,"PROVEIT-06A-GENERATED-ORIGINAL"]) assert.equal(bytes.includes(Buffer.from(secret)),false);
    }
    await expectCode(controller.execute("restorePassword", "wrong-generated-password"), "RESTORE_FAILED");
    for (const [action,value,method] of [["restorePassword", TEST_PASSWORD, "password"], ["restoreRecovery", recovery, "recovery"]]) {
      const restored = await controller.execute(action, value);
      assert.equal(restored.restored.revision,1); assert.equal(restored.restored.method,method);
      assert.equal(restored.revision,2); assert.equal(restored.originalCount,2);
      assert.equal(hash(join(generation,"workspace.sqlite")),before);
    }
    await controller.execute("copySummary");
    assert.equal(JSON.parse(copied).revision,2); assert.equal(copied.includes(TEST_PASSWORD),false); assert.equal(copied.includes(recovery),false); assert.equal(copied.includes(root),false);
    assertLocked(await controller.execute("lock"));
    await expectCode(controller.execute("checkpoint"), "LOCKED");
    await expectCode(controller.execute("unlockPassword","wrong-generated-password"), "UNLOCK_FAILED");
    assertLocked(await controller.execute("status"));
    const opened = await controller.execute("unlockPassword", TEST_PASSWORD);
    assert.equal(opened.revision,2); assert.equal(opened.backup.verified,false);
    await controller.execute("lock");
    assert.equal((await controller.execute("unlockRecovery",recovery)).originalCount,2);
    await controller.close();
    controller = api.createSecureDesktopController({ chooseDirectory: async () => selected });
    assertLocked(await controller.execute("choose"));
    assert.equal((await controller.execute("unlockPassword",TEST_PASSWORD)).revision,2);
    const verified = await controller.execute("verifyBackup");
    assert.equal(verified.backup.verified,true);
    assert.equal((await controller.execute("restoreRecovery",recovery)).restored.revision,1);
    // Corrupt a generated checkpoint (not active); reject and preserve newer work.
    const file = join(generation,"workspace.sqlite"), fd = openSync(file,"r+");
    try {
      const offset = Math.floor(statSync(file).size/2), byte = Buffer.alloc(1);
      readSync(fd,byte,0,1,offset); byte[0] ^= 0x20; writeSync(fd,byte,0,1,offset);
    } finally { closeSync(fd); }
    await assert.rejects(controller.execute("verifyBackup"));
    await expectCode(controller.execute("restoreRecovery",recovery),"RESTORE_FAILED");
    const after = await controller.execute("status");
    assert.equal(after.backup.verified,false); assert.equal(after.revision,2); assert.equal(after.originalCount,2);
    assertLocked(await controller.execute("lock"));
    const db = join(root,"workspace.sqlite"); const moved = db + ".test-missing";
    const { renameSync } = await import("node:fs"); renameSync(db,moved);
    try {
      await expectCode(controller.execute("unlockPassword",TEST_PASSWORD),"UNLOCK_FAILED");
      assert.equal(existsSync(db),false);
    } finally { renameSync(moved,db); }
  } finally { await controller.close(); if (root) rmSync(root,{recursive:true,force:true}); }
});

test("secure desktop rejects arbitrary arguments, non-synthetic paths, overlapping work, and untrusted IPC", { skip: !api }, async () => {
  let finish;
  const controller = api.createSecureDesktopController({ chooseDirectory: () => new Promise(resolve => { finish = resolve; }) });
  try {
    await expectCode(controller.execute("create", { password: TEST_PASSWORD }),"INVALID_CREDENTIAL");
    await expectCode(controller.execute("unlockRecovery", "not-a-key"),"INVALID_CREDENTIAL");
    await expectCode(controller.execute("getAllCases"),"INVALID_REQUEST");
    await expectCode(controller.execute("choose","C:/Users"),"INVALID_REQUEST");
    const choose = controller.execute("choose");
    await Promise.resolve();
    await expectCode(controller.execute("create",TEST_PASSWORD),"BUSY");
    finish(realpathSync(tmpdir()));
    await expectCode(choose,"INVALID_WORKSPACE");
    assert.equal((await controller.execute("status")).state,"welcome");
    const frame = { url: security.PILOT_URL, parent: null };
    const contents = { isDestroyed: () => false, mainFrame: frame };
    const valid = { sender: contents, senderFrame: frame };
    const handlers = new Map();
    const ipc = { handle: (name, fn) => handlers.set(name,fn), removeHandler: name=>handlers.delete(name) };
    const remove = security.installSecureHandlers(ipc,contents,controller);
    assert.equal(handlers.size,Object.keys(api.ACTIONS).length);
    const status = handlers.get(security.CHANNEL_PREFIX+"status");
    assert.equal((await status({sender: {},senderFrame:frame})).code,"REJECTED_SENDER");
    assert.equal((await status({sender: contents,senderFrame:{url:security.PILOT_URL,parent:frame}})).code,"REJECTED_SENDER");
    assert.equal((await status(valid,"arbitrary")).code,"INVALID_REQUEST");
    assert.equal((await status(valid)).state,"welcome");
    assert.equal(security.safeError(new Error("SECRET test SQL C:/Users/example")).error.includes("SECRET"),false);
    remove(); assert.equal(handlers.size,0);
  } finally { await controller.close(); }
});

test("desktop renderer, preload and main use restricted local assets and no browser storage", () => {
  const read = name => readFileSync(new URL(name,import.meta.url),"utf8");
  const main = read("main.mjs"), preload = read("preload.cjs"), renderer = read("renderer.js"), html = read("index.html");
  assert.match(main,/sandbox: true, contextIsolation: true, nodeIntegration: false/);
  assert.match(main,/restrictPilotSession\(pilotSession\)/);
  assert.match(main,/restrictPilotContents\(window.webContents\)/);
  assert.match(main,/render-process-gone/);
  assert.doesNotMatch(preload,/exposeInMainWorld\([^,]+,\s*ipcRenderer/);
  assert.doesNotMatch(renderer,/\.innerHTML\s*=|localStorage|sessionStorage|fetch\(/);
  // No attachment or case import UI; all creation is sandboxed synthetic fixtures.
  assert.doesNotMatch(html,/type="file"|https?:\/\//);
  assert.match(html,/Synthetic test only/);
});

test("durable generated copy, external backup and source-independent recovery preserve cases and originals", {skip:!api}, async()=>{
  const {mkdtempSync,mkdirSync,renameSync}=await import("node:fs");
  const {homedir}=await import("node:os");
  const parent=mkdtempSync(join(realpathSync(homedir()),"proveit-generated-placement-test-"));
  const permanent=join(parent,"workspace-parent"), external=join(parent,"backup-parent"), recoveryParent=join(parent,"recovery-parent");
  for(const p of [permanent,external,recoveryParent])mkdirSync(p);
  let selected, destination, selectedGeneration, source, durable, moved, recovery, copied;
  const makeController=()=>api.createSecureDesktopController({chooseDirectory:async()=>selected,
    chooseDestination:async()=>destination,chooseGeneration:async()=>selectedGeneration,copyToClipboard:text=>{copied=text;}});
  let controller=makeController();
  try {
    const created=await controller.execute("create",TEST_PASSWORD);source=created.workspacePath;recovery=created.recoveryKey;
    await controller.execute("acknowledge");
    await controller.fullView("prepare");
    const second=(await controller.fullView("case",{caseId:null,baseRevision:null,input:{name:"Test permanent second case",category:"work",notes:"Generated",description:"Generated"}})).case;
    const folder=(await controller.fullView("folder",{folderId:null,input:{name:"Test permanent folder",description:"",color:""}})).workspace.folders[0];
    await controller.fullView("assignFolder",{caseId:second.id,baseRevision:second.revision,folderId:folder.id});
    const snapshot=await controller.fullView("snapshot");
    destination=source;await expectCode(controller.execute("makeDurable"),"INVALID_DESTINATION");
    destination=null;assert.equal((await controller.execute("makeDurable")).state,"unlocked");
    destination=permanent;const promoted=await controller.execute("makeDurable");
    assertLocked(promoted);assert.equal(promoted.placement,"durable");durable=promoted.workspacePath;
    assert.equal(existsSync(source),true);assert.notEqual(source,durable);
    let status=await controller.execute("unlockPassword",TEST_PASSWORD);
    assert.equal(status.placementVerification.logicalMatch,true);
    assert.equal(status.caseCount,2);assert.equal(status.originalCount,1);
    const opened=await controller.fullView("snapshot");
    assert.deepEqual(opened.cases,snapshot.cases);assert.deepEqual(opened.workspace,snapshot.workspace);assert.deepEqual(opened.images,snapshot.images);
    // Write to the permanent copy, close the process, then reopen the correct directory.
    await controller.execute("saveSample");
    const saved=await controller.fullView("snapshot");
    await controller.execute("checkpoint");
    await controller.close();controller=makeController();selected=durable;
    assertLocked(await controller.execute("choose"));
    status=await controller.execute("unlockRecovery",recovery);
    assert.equal(status.placement,"durable");assert.equal(status.originalCount,2);
    assert.deepEqual((await controller.fullView("snapshot")).cases,saved.cases);
    destination=durable;await expectCode(controller.execute("externalBackup"),"INVALID_DESTINATION");
    destination=external;status=await controller.execute("externalBackup");
    assert.equal(status.backup.location,"separate-folder");assert.equal(status.backup.verified,true);selectedGeneration=status.backupPath;
    const backupHash=hash(join(selectedGeneration,"workspace.sqlite"));
    await controller.execute("verifyBackup");status=await controller.execute("restorePassword",TEST_PASSWORD);
    assert.equal(status.restored.logicalMatch,true);
    await controller.execute("copySummary");
    assert(!copied.includes(parent));assert(!copied.includes(source));assert(!copied.includes(recovery));assert.equal(JSON.parse(copied).backup.location,"separate-folder");
    // Make active/source vaults unavailable before independent recovery; no session key is retained.
    await controller.close();controller=makeController();
    moved=durable+".test-unavailable";renameSync(durable,moved);
    rmSync(source,{recursive:true,force:true});source=undefined;
    destination=recoveryParent;
    await expectCode(controller.execute("recoverPortablePassword","wrong-generated-password"),"RESTORE_FAILED");
    assert.deepEqual(readdirSync(recoveryParent),[]);
    assertLocked(await controller.execute("recoverPortableRecovery",recovery));
    const recovered=await controller.execute("unlockPassword",TEST_PASSWORD);
    assert.equal(recovered.placementVerification.kind,"independent-backup-recovery");assert.equal(recovered.placementVerification.logicalMatch,true);
    assert.equal(recovered.caseCount,2);assert.equal(recovered.originalCount,2);
    const restored=await controller.fullView("snapshot");
    assert.deepEqual(restored.cases,saved.cases);assert.deepEqual(restored.workspace,saved.workspace);assert.deepEqual(restored.images,saved.images);
    assert.equal(hash(join(selectedGeneration,"workspace.sqlite")),backupHash);
    await controller.close();controller=makeController();
    // Ciphertext damage fails before any additional durable directory is published.
    const file=join(selectedGeneration,"workspace.sqlite"),fd=openSync(file,"r+");
    try{const byte=Buffer.alloc(1);readSync(fd,byte,0,1,100);byte[0]^=0x40;writeSync(fd,byte,0,1,100);}finally{closeSync(fd);}
    const before=readdirSync(recoveryParent);
    await expectCode(controller.execute("recoverPortablePassword",TEST_PASSWORD),"RESTORE_FAILED");
    assert.deepEqual(readdirSync(recoveryParent),before);
  }finally{await controller.close();if(source)rmSync(source,{recursive:true,force:true});rmSync(parent,{recursive:true,force:true});}
});

test("welcome-only native backup check copies sanitized counts; no vault or renderer path accepted", {skip:!api}, async()=>{
  const {mkdtempSync,writeFileSync}=await import("node:fs");
  const {buildFullBackupAllPayload}=await import("../../../src/backup/fullBackup.js");
  const root=mkdtempSync(join(tmpdir(),"generated-check-"));
  const path=join(root,"PRIVATE-TEST-PATH.json");
  const payload=await buildFullBackupAllPayload({cases:[{id:"private-test-case",name:"PRIVATE-TEST-CASE",revision:1}]},{});
  writeFileSync(path,JSON.stringify(payload));
  let chosen=path,copied;
  const controller=api.createSecureDesktopController({chooseBrowserBackup:async()=>chosen,copyToClipboard:text=>{copied=text;}});
  let vaultRoot;
  try{
    await expectCode(controller.execute("inspectBrowserBackup",path),"INVALID_REQUEST");
    await expectCode(controller.execute("copyMigrationCheck"),"NO_MIGRATION_CHECK");
    const result=await controller.execute("inspectBrowserBackup");
    assert.equal(result.state,"welcome");assert.equal(result.migrationCheck.outcome,"checks-passed");
    assert.equal(result.migrationCheck.caseCount,1);
    assert.doesNotMatch(JSON.stringify(result),/PRIVATE-TEST|private-test-case/);
    await controller.execute("copyMigrationCheck");
    assert.deepEqual(JSON.parse(copied),result.migrationCheck);
    assert.equal(readFileSync(path,"utf8"),JSON.stringify(payload));
    assert.deepEqual(readdirSync(root),["PRIVATE-TEST-PATH.json"]);
    chosen=null;
    assert.equal((await controller.execute("inspectBrowserBackup")).migrationCheck,undefined);
    await expectCode(controller.execute("copyMigrationCheck"),"NO_MIGRATION_CHECK");
    chosen=path;await controller.execute("inspectBrowserBackup");
    const created=await controller.execute("create",TEST_PASSWORD);vaultRoot=rootPath(created.workspace);
    assert.equal(created.migrationCheck,undefined);
    await expectCode(controller.execute("inspectBrowserBackup"),"MIGRATION_WELCOME_ONLY");
    await expectCode(controller.execute("copyMigrationCheck"),"NO_MIGRATION_CHECK");
  }finally{await controller.close();if(vaultRoot)rmSync(vaultRoot,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});}
});

test("candidate migration remains separate from synthetic controls and exposes the recovery key only once",{skip:!api},async()=>{
  const {mkdtempSync,mkdirSync,writeFileSync}=await import("node:fs");
  const {homedir}=await import("node:os");
  const {buildFullBackupAllPayload}=await import("../../../src/backup/fullBackup.js");
  const root=mkdtempSync(join(homedir(),"proveit-migration-controller-generated-"));
  const w=join(root,"workspace"),b=join(root,"backup"),source=join(root,"PRIVATE-SOURCE.json");
  mkdirSync(w);mkdirSync(b);
  writeFileSync(source,JSON.stringify(await buildFullBackupAllPayload({cases:[{id:"private-case-id",name:"PRIVATE-CASE-NAME",revision:2}]},{})));
  let approved=false,copied;
  const controller=api.createSecureDesktopController({chooseBrowserBackup:async()=>source,confirmMigration:async()=>approved,
    chooseDestination:async purpose=>purpose==="migration-workspace"?w:b,copyToClipboard:text=>{copied=text;}});
  try {
    await expectCode(controller.execute("prepareMigration",TEST_PASSWORD),"NO_MIGRATION_CHECK");
    await controller.execute("inspectBrowserBackup");
    assert.equal((await controller.execute("prepareMigration",TEST_PASSWORD)).migrationPrepared,undefined);
    assert.deepEqual(readdirSync(w),[]);assert.deepEqual(readdirSync(b),[]);
    approved=true;
    const prepared=await controller.execute("prepareMigration",TEST_PASSWORD);
    assert.equal(prepared.migrationPrepared,true);assert.match(prepared.migrationRecoveryKey,/^AGE-SECRET-KEY-1/);
    const status=await controller.execute("status");
    assert.equal(status.migrationRecoveryKey,undefined);assert.equal(status.migrationPrepared,true);
    await expectCode(controller.execute("create",TEST_PASSWORD),"MIGRATION_PENDING");
    await expectCode(controller.execute("inspectBrowserBackup"),"MIGRATION_PENDING");
    await controller.execute("cancelMigration");assert.deepEqual(readdirSync(w),[]);
    await controller.execute("prepareMigration",TEST_PASSWORD);
    const done=await controller.execute("finishMigration");
    assert.equal(done.state,"welcome");assert.equal(done.migrationPrepared,undefined);
    assert.equal(done.migrationResult.result.imported,true);assert.equal(done.migrationResult.result.caseCount,1);
    assert.equal(done.migrationResult.result.backup.logicalMatch,true);
    assert.equal(done.migrationRecoveryKey,undefined);
    await controller.execute("copyMigrationResult");
    assert.deepEqual(JSON.parse(copied),done.migrationResult.result);
    assert.doesNotMatch(copied,/PRIVATE-CASE-NAME|private-case-id|PRIVATE-SOURCE|AGE-SECRET|throwaway-06a|workspacePath|backupPath/);
    await expectCode(controller.execute("finishMigration"),"NO_MIGRATION_CHECK");
    assert.equal(readdirSync(w).length,1);assert.equal(readdirSync(b).length,1);
  }finally{await controller.close();rmSync(root,{recursive:true,force:true});}
});
