// Verified live workspace: record-scoped native operations only.
const {contextBridge,ipcRenderer}=require("electron");
if(process.isMainFrame){
  const invoke=(action,...args)=>ipcRenderer.invoke("proveit-live-workspace:"+action,...args);
  contextBridge.exposeInMainWorld("proveitFullApp",Object.freeze({
    liveWorkspace:true,
    snapshot:()=>invoke("snapshot"),original:id=>invoke("original",id),
    record:payload=>invoke("record",payload),stage:context=>invoke("stage",context),discard:()=>invoke("discard"),
    organize:(action,payload)=>invoke("organize",action,payload),
    copyContext:context=>invoke("copyContext",context),
    previewDelta:request=>invoke("previewDelta",request),applyDelta:token=>invoke("applyDelta",token),discardDelta:()=>invoke("discardDelta"),returnToDashboard:()=>invoke("returnToDashboard"),
  }));
}
