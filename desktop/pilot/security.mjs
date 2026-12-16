// No arbitrary channels or URLs. The explicit local scheme serves three bundled files.
export const PILOT_URL = "proveit-test://pilot/index.html";
export const PILOT_ASSETS = Object.freeze({
  [PILOT_URL]: Object.freeze({ file: "index.html", type: "text/html; charset=utf-8" }),
  "proveit-test://pilot/styles.css": Object.freeze({ file: "styles.css", type: "text/css; charset=utf-8" }),
  "proveit-test://pilot/renderer.js": Object.freeze({ file: "renderer.js", type: "text/javascript; charset=utf-8" }),
});
export const PILOT_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
export const CHANNEL_PREFIX = "proveit-synthetic:";
export function isPilotAsset(url) { return typeof url === "string" && Object.hasOwn(PILOT_ASSETS, url); }

export function trustedPilotSender(event, contents) {
  // Electron's senderFrame can be null after frame destruction. Fail closed.
  try {
    const source = event?.senderFrame;
    const main = contents?.mainFrame;
    return !!source && !!main && !contents.isDestroyed() &&
      event.sender === contents && source === main && source.url === PILOT_URL &&
      main.url === PILOT_URL && source.parent === null;
  } catch { return false; }
}

const CHECKPOINT_STAGES = Object.freeze(["destination", "sqlite-backup", "verification", "flush", "publish"]);
const SAFE_ACTIONS = Object.freeze(["status", "saveSample", "reopen", "checkpoint", "restoreCheck"]);
function safeErrorCode(code) {
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,39}$/.test(code) ? code : "UNKNOWN";
}
export function formatPilotError(action, error) {
  const operation = SAFE_ACTIONS.includes(action) ? action : "operation";
  const checkpointFailure = operation === "checkpoint" && error?.name === "SyntheticCheckpointError" && CHECKPOINT_STAGES.includes(error?.stage);
  const stage = checkpointFailure ? " / " + error.stage : "";
  const code = safeErrorCode(checkpointFailure ? error.cause?.code : error?.code);
  // No raw exception messages, stack traces, directory names or record contents.
  return `Synthetic test failed (${operation}${stage}; ${code}). The pilot did not replace your live data.`;
}

export function installPilotHandlers(ipcMain, contents, controller, actions) {
  const channels = [];
  for (const action of actions) {
    const channel = CHANNEL_PREFIX + action;
    ipcMain.handle(channel, async (event, ...args) => {
      if (!trustedPilotSender(event, contents) || args.length !== 0) throw new Error("Rejected pilot request.");
      try { return await controller.execute(action); }
      catch (error) { return { error: formatPilotError(action, error) }; }
    });
    channels.push(channel);
  }
  return () => { for (const channel of channels) ipcMain.removeHandler(channel); };
}

export function restrictPilotSession(session) {
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setDevicePermissionHandler(() => false);
  session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isPilotAsset(details.url) }));
  session.on("will-download", event => event.preventDefault());
}

export function restrictPilotContents(contents) {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  for (const name of ["will-navigate", "will-frame-navigate", "will-redirect", "will-attach-webview"]) {
    contents.on(name, event => event.preventDefault());
  }
}
