import test from "node:test";
import assert from "node:assert/strict";
import { rmSync, readdirSync } from "node:fs";
import { EventEmitter } from "node:events";
import { PILOT_URL, PILOT_ASSETS, PILOT_CSP, CHANNEL_PREFIX, trustedPilotSender, installPilotHandlers, restrictPilotSession, restrictPilotContents, isPilotAsset } from "./security.mjs";
const supported = Number(process.versions.node.split(".")[0]) >= 24;
const controllerModule = supported ? await import("./controller.mjs") : null;
const vaultModule = supported ? await import("../syntheticVault.mjs") : null;
async function fixture(t) {
  const paths = vaultModule.createSyntheticVaultDirectory();
  const controller = controllerModule.createPilotController(paths);
  t.after(async () => { await controller.close(); rmSync(paths.root, { recursive: true, force: true }); });
  return { paths, controller };
}

test("desktop pilot saves generated cases and originals, reopens, checkpoints and verifies an independent restore", { skip: !supported }, async t => {
  const { paths, controller } = await fixture(t);
  const initial = await controller.execute("status");
  assert.equal(initial.caseCount, 0);
  assert.equal(initial.encrypted, false);
  await assert.rejects(() => controller.execute("checkpoint"), /complete synthetic/);
  const saved = await controller.execute("saveSample");
  assert.equal(saved.caseCount, 1);
  assert.equal(saved.incidentCount, 1);
  assert.equal(saved.originalCount, 1);
  assert.equal(saved.missingReferences, 0);
  assert.equal(saved.revision, 1);
  assert.equal((await controller.execute("reopen")).reopened, true);
  assert.equal((await controller.execute("checkpoint")).checkpointRevision, 1);
  const savedAgain = await controller.execute("saveSample");
  assert.equal(savedAgain.revision, 2);
  assert.equal(savedAgain.incidentCount, 2);
  assert.equal(savedAgain.originalCount, 2);
  const restore = await controller.execute("restoreCheck");
  assert.equal(restore.restored, true);
  assert.equal(restore.checkpointRevision, 1);
  assert.equal(restore.revision, 2, "restore must not replace the live synthetic vault");
  assert.equal(restore.originalCount, 2);
  assert.equal(readdirSync(paths.root).filter(name => /^restore-.*\.sqlite$/.test(name)).length, 1);
  await controller.execute("checkpoint");
  assert.equal(readdirSync(paths.checkpointDirectory).filter(name => /^checkpoint-.*\.sqlite$/.test(name)).length, 2);
  assert.equal((await controller.execute("restoreCheck")).checkpointRevision, 2);
});

test("desktop commands reject caller data, arbitrary methods, path parameters and command flooding", { skip: !supported }, async t => {
  const { controller } = await fixture(t);
  for (const [action, ...args] of [["saveSample", { id: "external-case" }], ["checkpoint", "c:/secret"], ["migrateFullBackup", {}], ["__proto__"], ["constructor"], ["status", undefined]]) {
    await assert.rejects(() => controller.execute(action, ...args), /Unsupported pilot/);
  }
  assert.equal((await controller.execute("status")).caseCount, 0);
  const saves = Array.from({ length: 4 }, () => controller.execute("saveSample"));
  await assert.rejects(() => controller.execute("saveSample"), /busy/);
  await Promise.all(saves);
  assert.equal((await controller.execute("status")).revision, 4);
  const last = controller.execute("saveSample");
  const shutdown = controller.close();
  assert.equal((await last).revision, 5);
  await shutdown;
  await assert.rejects(() => controller.execute("status"), /closed/);
});

test("renderer request must come from the exact selected main frame and immutable local URL", async () => {
  const frame = { url: PILOT_URL, parent: null };
  const contents = { isDestroyed: () => false, mainFrame: frame };
  const good = { sender: contents, senderFrame: frame };
  assert.equal(trustedPilotSender(good, contents), true);
  const bad = [
    null, { sender: contents, senderFrame: null }, { sender: {}, senderFrame: frame },
    { sender: contents, senderFrame: { ...frame, parent: frame } },
    { sender: contents, senderFrame: { ...frame } },
  ];
  for (const event of bad) assert.equal(trustedPilotSender(event, contents), false);
  frame.url += "?external=1";
  assert.equal(trustedPilotSender(good, contents), false);
  frame.url = PILOT_URL;
  const calls = new Map(), executed = [];
  const teardown = installPilotHandlers({
    handle: (name, fn) => calls.set(name, fn), removeHandler: name => calls.delete(name),
  }, contents, { execute: async action => { executed.push(action); return { ok: true }; } }, ["status", "saveSample"]);
  const save = calls.get(CHANNEL_PREFIX + "saveSample");
  for (const event of bad) await assert.rejects(() => save(event), /Rejected/);
  await assert.rejects(() => save(good, { path: "C:/user-file" }), /Rejected/);
  assert.deepEqual(executed, []);
  assert.deepEqual(await save(good), { ok: true });
  assert.deepEqual(executed, ["saveSample"]);
  assert.equal(calls.has(CHANNEL_PREFIX + "deleteCase"), false);
  teardown();
  assert.equal(calls.size, 0);
});

test("desktop session allows only bundled assets, denies permissions and blocks navigation and new windows", () => {
  const session = new EventEmitter();
  const hooks = {};
  session.setPermissionCheckHandler = fn => hooks.check = fn;
  session.setPermissionRequestHandler = fn => hooks.request = fn;
  session.setDevicePermissionHandler = fn => hooks.device = fn;
  session.webRequest = { onBeforeRequest: fn => hooks.requestUrl = fn };
  restrictPilotSession(session);
  assert.equal(hooks.check(), false);
  assert.equal(hooks.device(), false);
  hooks.request(null, "media", allowed => assert.equal(allowed, false));
  const allow = Object.keys(PILOT_ASSETS);
  for (const url of allow) hooks.requestUrl({ url }, result => assert.equal(result.cancel, false));
  const deny = ["file:///C:/Users/data.json", "https://example.com", PILOT_URL + "?x=1", "proveit-test://pilot/../main.mjs", "proveit-test://pilot/%2e%2e/security.mjs", "proveit-test://evil/index.html", "data:text/html,test"];
  for (const url of deny) {
    assert.equal(isPilotAsset(url), false);
    hooks.requestUrl({ url }, result => assert.equal(result.cancel, true));
  }
  const contents = new EventEmitter();
  contents.setWindowOpenHandler = fn => hooks.open = fn;
  restrictPilotContents(contents);
  assert.deepEqual(hooks.open(), { action: "deny" });
  for (const name of ["will-navigate", "will-frame-navigate", "will-redirect", "will-attach-webview"]) {
    let prevented = false;
    contents.emit(name, { preventDefault: () => prevented = true });
    assert.equal(prevented, true);
  }
  let prevented = false;
  session.emit("will-download", { preventDefault: () => prevented = true });
  assert.equal(prevented, true);
  assert.match(PILOT_CSP, /default-src 'none'/);
  assert.match(PILOT_CSP, /connect-src 'none'/);
  assert.doesNotMatch(PILOT_CSP, /unsafe-inline|unsafe-eval/);
});

test("pilot entry point keeps renderer sandboxed and preload exposes only the five zero-argument methods", async () => {
  const { readFile } = await import("node:fs/promises");
  const main = await readFile(new URL("main.mjs", import.meta.url), "utf8");
  const preload = await readFile(new URL("preload.cjs", import.meta.url), "utf8");
  for (const setting of ["sandbox: true", "contextIsolation: true", "nodeIntegration: false", "nodeIntegrationInWorker: false", "nodeIntegrationInSubFrames: false", "webSecurity: true", "webviewTag: false", "allowRunningInsecureContent: false", "devTools: false"]) assert.ok(main.includes(setting), setting);
  assert.match(main, /createSyntheticVaultDirectory\(\)/);
  assert.match(main, /session\.fromPartition\("proveit-synthetic-pilot"/);
  assert.match(main, /isPilotAsset\(request\.url\)/);
  assert.doesNotMatch(main, /loadFile\(|shell\.openExternal|--no-sandbox/);
  const calls = [...preload.matchAll(/\(\) => ipcRenderer\.invoke\("proveit-synthetic:([\w]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(calls, ["status", "saveSample", "reopen", "checkpoint", "restoreCheck"]);
  assert.match(preload, /if \(process\.isMainFrame\)/);
  assert.doesNotMatch(preload, /ipcRenderer\.send\(|ipcRenderer\.on\(/);
});

test("failed checkpoint destination reports safe stage/code, retains prior checkpoint and active data", { skip: !supported }, async t => {
  const { paths, controller } = await fixture(t);
  const { renameSync } = await import("node:fs");
  await controller.execute("saveSample");
  await controller.execute("checkpoint");
  const relocated = paths.checkpointDirectory + "-relocated";
  renameSync(paths.checkpointDirectory, relocated);
  let failure;
  try {
    await controller.execute("checkpoint");
    assert.fail("Missing destination must fail closed");
  } catch (error) {
    failure = error;
  } finally { renameSync(relocated, paths.checkpointDirectory); }
  const { formatPilotError } = await import("./security.mjs");
  const message = formatPilotError("checkpoint", failure);
  assert.match(message, /checkpoint \/ destination; ENOENT/);
  assert.ok(!message.includes(paths.root));
  assert.equal((await controller.execute("status")).checkpointRevision, 1);
  assert.equal((await controller.execute("restoreCheck")).restored, true);
});

test("checkpoint diagnostics identify failing stage without disclosing paths or arbitrary text", async () => {
  const { formatPilotError } = await import("./security.mjs");
  const error = new Error("Private path C:/Users/example");
  error.name = "SyntheticCheckpointError";
  error.stage = "flush";
  error.cause = Object.assign(new Error("C:/Users/example"), { code: "EBADF" });
  assert.match(formatPilotError("checkpoint", error), /checkpoint \/ flush; EBADF/);
  assert.doesNotMatch(formatPilotError("checkpoint", error), /Users|example/);
  error.stage = "C:/Users/example";
  error.cause.code = "C:/Users/example";
  assert.match(formatPilotError("checkpoint", error), /checkpoint; UNKNOWN/);
  assert.doesNotMatch(formatPilotError("checkpoint", error), /Users|example/);
});

test("checkpoint flush uses writable nontruncating file handle on Windows and other platforms", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../syntheticVault.mjs", import.meta.url), "utf8");
  assert.match(source, /openSync\(temporary, "r\+"\)/);
  assert.match(source, /fsyncSync\(fd\)/);
  assert.match(source, /linkSync\(temporary, dest\)/);
});
