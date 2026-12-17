// 06A desktop lifecycle pilot. No browser storage, user case imports or networking.
import { app, BrowserWindow, clipboard, dialog, ipcMain, protocol, session } from "electron";
import { readFile } from "node:fs/promises";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { trustedPilotSender } from "../../pilot/security.mjs";
import { CASE_URL, caseAssets, configureCaseSession, installCaseHandlers, caseError } from "./caseViewSecurity.mjs";
import { createSecureDesktopController } from "./controller.mjs";
import { PILOT_URL, PILOT_ASSETS, PILOT_CSP, isPilotAsset, installSecureHandlers, restrictPilotContents, restrictPilotSession } from "./security.mjs";

protocol.registerSchemesAsPrivileged([{ scheme: "proveit-test", privileges: { standard: true, secure: true } },
  { scheme: "proveit-case", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const profile = mkdtempSync(join(realpathSync(tmpdir()), "proveit-secure-pilot-profile-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.setName("ProveIt Secure Workspace — Synthetic Pilot");
let window, viewer, controller, removeHandlers, removeCaseHandlers, caseActive = false, stopping = false, stopped = false;
const OPEN_CASE = "proveit-secure-pilot:openCaseView";
let viewSession;
async function openCaseView(event, ...args) {
  if (!trustedPilotSender(event, window.webContents) || args.length || caseActive || stopping) return { error: "Rejected case request." };
  caseActive = true;
  try {
    // Check build before changing the test vault.
    if (!viewSession) {
      const assets = caseAssets(fileURLToPath(new URL("case-view/dist/", import.meta.url)));
      viewSession = session.fromPartition("proveit-generated-case-view", { cache: false });
      configureCaseSession(viewSession, assets);
    }
    await controller.caseView("prepare");
    if (stopping || window.isDestroyed()) throw new Error("Session closing.");
    viewer = new BrowserWindow({ parent: window, modal: true, title: "ProveIt · Generated case file", width: 1200, height: 850,
      minWidth: 720, minHeight: 600, backgroundColor: "#07111f", show: false,
      webPreferences: { session: viewSession, preload: fileURLToPath(new URL("case-view/preload.cjs", import.meta.url)),
        sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, devTools: false, navigateOnDragDrop: false, spellcheck: false } });
    viewer.removeMenu();
    restrictPilotContents(viewer.webContents);
    removeCaseHandlers = installCaseHandlers(ipcMain, viewer.webContents, controller);
    const closed = new Promise(resolve => viewer.once("closed", resolve));
    let loaded = false;
    viewer.webContents.on("did-finish-load", () => { if (loaded) app.quit(); loaded = true; });
    viewer.webContents.on("render-process-gone", () => app.quit());
    viewer.once("ready-to-show", () => viewer?.show());
    await viewer.loadURL(CASE_URL);
    await closed;
    await controller.waitForIdle();
    if (stopping) return { error: "Workspace closing." };
    return await controller.execute("status");
  } catch (error) { return caseError(error); }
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
    chooseDirectory: async () => {
      const result = await dialog.showOpenDialog(window, { title: "Open generated 06A test workspace",
        defaultPath: realpathSync(tmpdir()), properties: ["openDirectory"], buttonLabel: "Select test workspace" });
      return result.canceled ? null : result.filePaths[0];
    },
  });
  window = new BrowserWindow({ title: "ProveIt · Secure Workspace (test only)", width: 1100, height: 820,
    minWidth: 720, minHeight: 620, backgroundColor: "#111923", show: false,
    webPreferences: { session: pilotSession, preload: fileURLToPath(new URL("preload.cjs", import.meta.url)),
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false,
      webviewTag: false, devTools: false, navigateOnDragDrop: false, spellcheck: false },
  });
  window.removeMenu();
  restrictPilotContents(window.webContents);
  removeHandlers = installSecureHandlers(ipcMain, window.webContents, controller, () => !caseActive);
  ipcMain.handle(OPEN_CASE, openCaseView);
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
  removeCaseHandlers?.();
  if (viewer && !viewer.isDestroyed()) viewer.destroy();
  (controller?.close() || Promise.resolve()).catch(() => { process.exitCode = 1; }).finally(() => { stopped = true; app.quit(); });
});
app.whenReady().then(start).catch(async () => {
  console.error("Synthetic secure desktop pilot could not start.");
  removeHandlers?.();
  try { await controller?.close(); } finally { app.exit(1); }
});
