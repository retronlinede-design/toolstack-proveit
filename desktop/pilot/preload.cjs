// Sandboxed preload: one fixed method per action, no IPC handles or arbitrary args.
const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("proveitPilot", Object.freeze({
    status: () => ipcRenderer.invoke("proveit-synthetic:status"),
    saveSample: () => ipcRenderer.invoke("proveit-synthetic:saveSample"),
    reopen: () => ipcRenderer.invoke("proveit-synthetic:reopen"),
    checkpoint: () => ipcRenderer.invoke("proveit-synthetic:checkpoint"),
    restoreCheck: () => ipcRenderer.invoke("proveit-synthetic:restoreCheck"),
  }));
}
