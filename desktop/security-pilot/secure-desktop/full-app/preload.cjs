const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) {
  const invoke = (action, ...args) => ipcRenderer.invoke("proveit-generated-full:" + action, ...args);
  contextBridge.exposeInMainWorld("proveitFullApp", Object.freeze({
    snapshot: () => invoke("snapshot"),
    original: id => invoke("original", id),
    record: payload => invoke("record", payload),
    stage: context => invoke("stage",context),
    discard: () => invoke("discard"),
    case: payload => invoke("case",payload),
    folder: payload => invoke("folder",payload),
    assignFolder: payload => invoke("assignFolder",payload),
    navigation: payload => invoke("navigation",payload),
  }));
}
