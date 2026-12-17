const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) {
  const invoke = (action, ...args) => ipcRenderer.invoke("proveit-generated-case:" + action, ...args);
  contextBridge.exposeInMainWorld("proveitCaseView", Object.freeze({
    snapshot: () => invoke("snapshot"),
    original: id => invoke("original", id),
    edit: payload => invoke("edit", payload),
  }));
}
