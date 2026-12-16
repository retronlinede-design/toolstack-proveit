// Electron entry point. Test data only. This file is not part of the Vite bundle.
import { app, BrowserWindow, ipcMain, protocol, session } from "electron";
import { readFile } from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createSyntheticVaultDirectory } from "../syntheticVault.mjs";
import { createPilotController, PILOT_ACTIONS } from "./controller.mjs";
import { PILOT_URL, PILOT_ASSETS, PILOT_CSP, isPilotAsset, installPilotHandlers, restrictPilotSession, restrictPilotContents } from "./security.mjs";

protocol.registerSchemesAsPrivileged([{ scheme: "proveit-test", privileges: { standard: true, secure: true } }]);
const paths = createSyntheticVaultDirectory();
const profile = join(paths.root, "electron-profile");
mkdirSync(profile, { mode: 0o700 });
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.setName("ProveIt — Synthetic Desktop Pilot");

let window;
let controller;
let removeHandlers;
let stopping = false;
let stopped = false;

async function start() {
  const pilotSession = session.fromPartition("proveit-synthetic-pilot", { cache: false });
  restrictPilotSession(pilotSession);
  pilotSession.protocol.handle("proveit-test", async request => {
    if (request.method !== "GET" || !isPilotAsset(request.url)) return new Response("Not found", { status: 404 });
    const asset = PILOT_ASSETS[request.url];
    return new Response(await readFile(new URL(asset.file, import.meta.url)), {
      headers: { "Content-Type": asset.type, "Content-Security-Policy": PILOT_CSP, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
    });
  });
  controller = createPilotController(paths);
  window = new BrowserWindow({
    title: "ProveIt — Synthetic Desktop Pilot", width: 1040, height: 760,
    minWidth: 700, minHeight: 600, backgroundColor: "#111827", show: false,
    webPreferences: {
      session: pilotSession, preload: fileURLToPath(new URL("preload.cjs", import.meta.url)),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, devTools: false,
      navigateOnDragDrop: false, spellcheck: false,
    },
  });
  window.removeMenu();
  restrictPilotContents(window.webContents);
  removeHandlers = installPilotHandlers(ipcMain, window.webContents, controller, PILOT_ACTIONS);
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
  (controller?.close() || Promise.resolve()).catch(() => { process.exitCode = 1; }).finally(() => {
    stopped = true;
    app.quit();
  });
});
app.whenReady().then(start).catch(async () => {
  console.error("Synthetic desktop pilot could not start.");
  removeHandlers?.();
  try { await controller?.close(); } finally { app.exit(1); }
});
