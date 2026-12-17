// No arbitrary IPC or path access. Only the exact test operations.
const { contextBridge, ipcRenderer } = require("electron");
if (process.isMainFrame) {
  const invoke = (name, ...args) => ipcRenderer.invoke("proveit-secure-pilot:" + name, ...args);
  contextBridge.exposeInMainWorld("proveitSecurePilot", Object.freeze({
    status: () => invoke("status"),
    create: password => invoke("create", password),
    choose: () => invoke("choose"),
    acknowledge: () => invoke("acknowledge"),
    unlockPassword: password => invoke("unlockPassword", password),
    unlockRecovery: identity => invoke("unlockRecovery", identity),
    lock: () => invoke("lock"),
    saveSample: () => invoke("saveSample"),
    openCaseView: () => invoke("openCaseView"),
    openFullApp: () => invoke("openFullApp"),
    checkpoint: () => invoke("checkpoint"),
    verifyBackup: () => invoke("verifyBackup"),
    restorePassword: password => invoke("restorePassword", password),
    restoreRecovery: identity => invoke("restoreRecovery", identity),
    copySummary: () => invoke("copySummary"),
    inspectBrowserBackup: () => invoke("inspectBrowserBackup"),
    copyMigrationCheck: () => invoke("copyMigrationCheck"),
    prepareMigration: password => invoke("prepareMigration",password),
    finishMigration: () => invoke("finishMigration"),
    cancelMigration: () => invoke("cancelMigration"),
    copyMigrationResult: () => invoke("copyMigrationResult"),
    makeDurable: () => invoke("makeDurable"),
    externalBackup: () => invoke("externalBackup"),
    recoverPortablePassword: password => invoke("recoverPortablePassword",password),
    recoverPortableRecovery: identity => invoke("recoverPortableRecovery",identity),
  }));
}
