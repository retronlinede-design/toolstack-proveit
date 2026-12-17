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
