// Real migration candidate: exactly two read-only native requests.
const {contextBridge,ipcRenderer}=require("electron");
if(process.isMainFrame)contextBridge.exposeInMainWorld("proveitFullApp",Object.freeze({
  snapshot:()=>ipcRenderer.invoke("proveit-candidate-read:snapshot"),
  original:id=>ipcRenderer.invoke("proveit-candidate-read:original",id),
}));
