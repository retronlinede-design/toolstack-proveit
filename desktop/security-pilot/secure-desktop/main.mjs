// 06A desktop lifecycle pilot. No browser storage, user case imports or networking.
import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, session } from "electron";
import { readFile } from "node:fs/promises";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { trustedPilotSender } from "../../pilot/security.mjs";
import { CASE_URL, caseAssets, configureCaseSession, installCaseHandlers, caseError } from "./caseViewSecurity.mjs";
import { installFullHandlers, installCandidateHandlers, installLiveHandlers } from "./fullAppSecurity.mjs";
import { liveExtensions } from "./liveAttachments.mjs";
import { createSecureDesktopController } from "./controller.mjs";
import { PILOT_URL, PILOT_ASSETS, PILOT_CSP, isPilotAsset, installSecureHandlers, restrictPilotContents, restrictPilotSession } from "./security.mjs";

protocol.registerSchemesAsPrivileged([{ scheme: "proveit-test", privileges: { standard: true, secure: true } },
  { scheme: "proveit-case", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const profile = mkdtempSync(join(realpathSync(tmpdir()), "proveit-secure-pilot-profile-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.setName("ProveIt Secure Workspace");
let window, viewer, controller, removeHandlers, removeCaseHandlers, caseActive = false, stopping = false, stopped = false;
const OPEN_CASE = "proveit-secure-pilot:openCaseView";
const OPEN_FULL = "proveit-secure-pilot:openFullApp";
const OPEN_CANDIDATE = "proveit-secure-pilot:openCandidateApp";
const OPEN_WORKING = "proveit-secure-pilot:openWorkingApp";
const viewSessions = new Map();
async function openCaseView(event, full, candidate, working, ...args) {
  if (!trustedPilotSender(event, window.webContents) || args.length || caseActive || stopping) return { error: "Rejected case request." };
  caseActive = true;
  try {
    // Check build before changing the test vault.
    const folder = full ? "full-app" : "case-view";
    const live=working&&(await controller.workingView("snapshot")).liveWorkspace===true;
    const sessionName=live?"live-full-app":working?"working-read-only-app":candidate?"candidate-full-app":folder;
    let viewSession = viewSessions.get(sessionName);
    if (!viewSession) {
      const assets = caseAssets(fileURLToPath(new URL(folder + "/dist/", import.meta.url)));
      viewSession = session.fromPartition("proveit-"+sessionName, { cache: false });
      configureCaseSession(viewSession, assets, {generatedImages:full&&!candidate,candidateImages:candidate});
      viewSessions.set(sessionName,viewSession);
    }
    if(working)await controller.workingView("snapshot");
    else if(candidate)await controller.candidateView("snapshot");
    else if (full) await controller.fullView("prepare");
    else await controller.caseView("prepare");
    if (stopping || window.isDestroyed()) throw new Error("Session closing.");
    viewer = new BrowserWindow({ parent: window, modal: true, title: live?"ProveIt · Encrypted case workspace":working?"ProveIt · Working copy — Read only view":candidate?"ProveIt · Encrypted workspace — Read only":"ProveIt · Generated case file", width: 1200, height: 850,
      minWidth: 720, minHeight: 600, backgroundColor: "#07111f", show: false,
      webPreferences: { session: viewSession, preload: fileURLToPath(new URL(folder + (live?"/live-preload.cjs":candidate?"/candidate-preload.cjs":"/preload.cjs"), import.meta.url)),
        sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, devTools: false, navigateOnDragDrop: false, spellcheck: false } });
    viewer.removeMenu();
    restrictPilotContents(viewer.webContents);
    const caseWindow=viewer;
    const returnToDashboard=async()=>{
      if(stopping||caseWindow.isDestroyed()||viewer!==caseWindow)return {error:"Workspace is closing."};
      const result=await dialog.showMessageBox(caseWindow,{type:"question",title:"Return to secure workspace",
        message:"Lock this workspace and return to backups?",
        detail:"Saved changes are kept. Any unsaved form changes will be discarded.",
        buttons:["Cancel","Lock and return"],defaultId:0,cancelId:0,noLink:true});
      if(result.response!==1)return {cancelled:true};
      await controller.waitForIdle();
      // Same close path as the native window control; the viewer's close
      // lifecycle releases the writer lock and discards any staged originals.
      if(!stopping&&!caseWindow.isDestroyed()&&viewer===caseWindow)caseWindow.close();
      return {closing:true};
    };
    removeCaseHandlers = live?installLiveHandlers(ipcMain,viewer.webContents,controller,returnToDashboard):candidate?installCandidateHandlers(ipcMain,viewer.webContents,working?{candidateView:controller.workingView}:controller):full ? installFullHandlers(ipcMain, viewer.webContents, controller) : installCaseHandlers(ipcMain, viewer.webContents, controller);
    const closed = new Promise(resolve => viewer.once("closed", resolve));
    let loaded = false;
    viewer.webContents.on("did-finish-load", () => { if (loaded) app.quit(); loaded = true; });
    viewer.webContents.on("render-process-gone", () => app.quit());
    viewer.once("ready-to-show", () => viewer?.show());
    await viewer.loadURL(CASE_URL);
    await closed;
    await controller.waitForIdle();
    if (stopping) return { error: "Workspace closing." };
    if(working){
      try{return await controller.execute("lockWorking");}catch{return await controller.execute("status");}
    }
    if(candidate)return await controller.execute("lockCandidate");
    if (full) await controller.fullView("discard");
    return await controller.execute("status");
  } catch (error) { return candidate ? {error:"Could not open the encrypted workspace. Return to the dashboard and unlock again.",code:"CANDIDATE_OPEN_FAILED"} : caseError(error); }
  finally {
    removeCaseHandlers?.(); removeCaseHandlers = undefined;
    if (viewer && !viewer.isDestroyed()) viewer.destroy();
    viewer = undefined; caseActive = false;
  }
}
async function start() {
  const pilotSession = session.fromPartition("proveit-secure-desktop-pilot", { cache: false });
  restrictPilotSession(pilotSession);
  pilotSession.protocol.handle("proveit-test", async request => {
    if (request.method !== "GET" || !isPilotAsset(request.url)) return new Response("Not found", { status: 404 });
    const asset = PILOT_ASSETS[request.url];
    return new Response(await readFile(new URL(asset.file, import.meta.url)), {
      headers: { "Content-Type": asset.type, "Content-Security-Policy": PILOT_CSP, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
    });
  });
  controller = createSecureDesktopController({
    copyToClipboard: text => clipboard.writeText(text),
    chooseLiveFiles: async()=>{
      if(!viewer||viewer.isDestroyed()||stopping)return [];
      const result=await dialog.showOpenDialog(viewer,{title:"Select original evidence files",properties:["openFile","multiSelections"],filters:[{name:"Supported evidence files",extensions:[...liveExtensions]}]});
      return result.canceled?[]:result.filePaths;
    },
    chooseTestFiles: async ({directory}) => {
      if (!viewer || viewer.isDestroyed() || stopping) return [];
      const result = await dialog.showOpenDialog(viewer, { title: "Select generated test files only",
        defaultPath: directory, properties: ["openFile","multiSelections"],
        filters: [{name:"Generated test files",extensions:["png","pdf","txt","docx"]}] });
      return result.canceled ? [] : result.filePaths;
    },
    chooseDestination: async purpose => {
      const title=purpose==="working-workspace"?"Choose permanent parent for a NEW writable working copy":purpose==="working-backup"?"Choose separate parent for the encrypted working backup":purpose==="working-recovery"?"Choose a separate parent for the recovered working copy":purpose==="replacement-workspace"?"Choose parent folder for the NEW encrypted workspace":purpose==="replacement-backup"?"Choose a separate parent folder for the NEW encrypted backup":purpose==="migration-recovery"?"Choose a new permanent folder for the recovered encrypted candidate":purpose==="migration-workspace"?"Choose a permanent folder for the new encrypted migration candidate":purpose==="migration-backup"?"Choose a distinct folder for the encrypted migration backup":purpose==="backup"?"Choose a separate backup folder":purpose==="recovery"?"Choose a folder for the recovered test workspace":"Choose a permanent folder for the generated workspace";
      const result=await dialog.showOpenDialog(window,{title,defaultPath:app.getPath("documents"),properties:["openDirectory","createDirectory"],buttonLabel:"Select folder"});
      return result.canceled?null:result.filePaths[0];
    },
    confirmMigration: async ({report,missing}) => {
      const details=missing.length?missing.map(row=>row.collection+": "+row.fileName+" — "+row.recordTitle+(row.imageId?" (storage ID: "+row.imageId+")":"")).join("\n"):"No missing stored originals.";
      const result=await dialog.showMessageBox(window,{type:"warning",title:"Confirm local encrypted migration",
        message:"Create a NEW encrypted migration candidate?",
        detail:report.caseCount+" cases, "+report.attachments.uniquePayloads+" verified originals. Missing references: "+report.attachments.missing+".\n\n"+details+"\n\nMissing bytes cannot be reconstructed; the record and missing reference will be retained. No existing workspace or source backup will be replaced. The candidate is not yet a production editing workspace.",
        buttons:["Cancel","Approve exact backup and missing references"],defaultId:0,cancelId:0,noLink:true});
      return result.response===1;
    },
    chooseCandidate:async()=>{
      const result=await dialog.showOpenDialog(window,{title:"Select the exact encrypted candidate folder",defaultPath:app.getPath("documents"),properties:["openDirectory"],buttonLabel:"Select encrypted workspace"});
      return result.canceled?null:result.filePaths[0];
    },
    chooseCandidateBackup:async()=>{
      const result=await dialog.showOpenDialog(window,{title:"Select the exact encrypted migration backup folder",defaultPath:app.getPath("documents"),properties:["openDirectory"],buttonLabel:"Select encrypted backup"});
      return result.canceled?null:result.filePaths[0];
    },
    chooseWorking:async()=>{
      const result=await dialog.showOpenDialog(window,{title:"Select exact encrypted working-copy folder",defaultPath:app.getPath("documents"),properties:["openDirectory"],buttonLabel:"Select working copy"});
      return result.canceled?null:result.filePaths[0];
    },
    chooseWorkingBackup:async()=>{
      const result=await dialog.showOpenDialog(window,{title:"Select exact encrypted working-copy backup",defaultPath:app.getPath("documents"),properties:["openDirectory"],buttonLabel:"Select working backup"});
      return result.canceled?null:result.filePaths[0];
    },
    chooseBrowserBackup: async () => {
      const result = await dialog.showOpenDialog(window,{title:"Check a saved ProveIt full backup (read only)",defaultPath:app.getPath("downloads"),properties:["openFile"],filters:[{name:"ProveIt JSON backup",extensions:["json"]}]});
      return result.canceled?null:result.filePaths[0];
    },
    chooseGeneration: async () => {
      const result=await dialog.showOpenDialog(window,{title:"Choose a generated backup generation folder",defaultPath:app.getPath("documents"),properties:["openDirectory"],buttonLabel:"Select backup generation"});
      return result.canceled?null:result.filePaths[0];
    },
    chooseDirectory: async () => {
      const result = await dialog.showOpenDialog(window, { title: "Open generated test workspace",
        defaultPath: realpathSync(tmpdir()), properties: ["openDirectory"], buttonLabel: "Select test workspace" });
      return result.canceled ? null : result.filePaths[0];
    },
  });
  window = new BrowserWindow({ title: "ProveIt · Secure Workspace", width: 1100, height: 820,
    minWidth: 720, minHeight: 620, backgroundColor: "#111923", show: false,
    webPreferences: { session: pilotSession, preload: fileURLToPath(new URL("preload.cjs", import.meta.url)),
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false,
      webviewTag: false, devTools: false, navigateOnDragDrop: false, spellcheck: false },
  });
  window.removeMenu();
  restrictPilotContents(window.webContents);
  removeHandlers = installSecureHandlers(ipcMain, window.webContents, controller, () => !caseActive);
  ipcMain.handle(OPEN_CASE, (event,...args)=>openCaseView(event,false,false,false,...args));
  ipcMain.handle(OPEN_FULL, (event,...args)=>openCaseView(event,true,false,false,...args));
  ipcMain.handle(OPEN_CANDIDATE,(event,...args)=>openCaseView(event,true,true,false,...args));
  ipcMain.handle(OPEN_WORKING,(event,...args)=>openCaseView(event,true,true,true,...args));
  // Close the decrypted session if the renderer terminates or reloads. Quit
  // rather than leave a background unlocked vault. Initial navigation excluded.
  window.webContents.on("render-process-gone", () => app.quit());
  let loaded = false;
  window.webContents.on("did-finish-load", () => { if (loaded) app.quit(); loaded = true; });
  window.once("ready-to-show", () => window.show());
  await window.loadURL(PILOT_URL);
}
app.on("window-all-closed", () => app.quit());
app.on("before-quit", event => {
  if (stopped) return;
  event.preventDefault();
  if (stopping) return;
  stopping = true;
  removeHandlers?.();
  ipcMain.removeHandler(OPEN_CASE);
  ipcMain.removeHandler(OPEN_FULL);
  ipcMain.removeHandler(OPEN_CANDIDATE);
  ipcMain.removeHandler(OPEN_WORKING);
  removeCaseHandlers?.();
  if (viewer && !viewer.isDestroyed()) viewer.destroy();
  (controller?.close() || Promise.resolve()).catch(() => { process.exitCode = 1; }).finally(() => { stopped = true; app.quit(); });
});
app.whenReady().then(start).catch(async () => {
  console.error("Synthetic secure desktop pilot could not start.");
  removeHandlers?.();
  try { await controller?.close(); } finally { app.exit(1); }
});
