import { readdirSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateCaseArgs } from "./caseWorkspace.mjs";
export const CASE_URL = "proveit-case://workspace/index.html";
export const CASE_PREFIX = "proveit-generated-case:";
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MIME = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", png: "image/png" };
export function caseAssets(root) {
  const assets = new Map();
  function add(url, file, type) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) throw new Error("Invalid generated case asset.");
    assets.set(url, { bytes: readFileSync(file), type });
  }
  add(CASE_URL, join(root,"index.html"), MIME.html);
  const dir = join(root,"assets");
  if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) throw new Error("Invalid generated asset directory.");
  for (const name of readdirSync(dir)) {
    const match = /^[a-zA-Z0-9_-]+\.(js|css|png)$/.exec(name);
    if (!match) throw new Error("Unexpected generated case asset.");
    add("proveit-case://workspace/assets/" + name, join(dir,name), MIME[match[1]]);
  }
  if (![...assets.keys()].some(url => url.endsWith(".js")) || ![...assets.keys()].some(url => url.endsWith(".css"))) throw new Error("Build the generated case view first.");
  return assets;
}
export function trustedCaseSender(event, contents) {
  try {
    const frame = event.senderFrame;
    return !!frame && !contents.isDestroyed() && event.sender === contents && frame === contents.mainFrame &&
      frame.url === CASE_URL && frame.parent === null;
  } catch { return false; }
}
const ERRORS = Object.freeze({ LOCKED: "Workspace locked. Close and reopen the case file.", STALE_REVISION: "Case revision changed. Close and reopen before editing.", BUSY: "Wait for the current operation.", INVALID_REQUEST: "Unsupported generated case request.", ORIGINAL_FAILED: "Generated original could not be verified.", SAMPLE_LIMIT: "Generated sample limit reached." });
export function caseError(error) {
  const code = error?.code;
  return Object.hasOwn(ERRORS, code) ? { error: ERRORS[code], code } : { error: "Generated case operation could not be verified. Reopen to check saved data.", code: "CHECK_FAILED" };
}
export function installCaseHandlers(ipcMain, contents, controller) {
  const actions = ["snapshot","original","edit"];
  for (const action of actions) {
    ipcMain.handle(CASE_PREFIX + action, async (event,...args) => {
      if (!trustedCaseSender(event,contents)) return { error: "Rejected case request.", code: "REJECTED_SENDER" };
      try { validateCaseArgs(action,args); return await controller.caseView(action,...args); }
      catch (error) { return caseError(error); }
    });
  }
  return () => actions.forEach(action => ipcMain.removeHandler(CASE_PREFIX + action));
}
export function configureCaseSession(session, assets, {generatedImages=false,candidateImages=false}={}) {
  const csp=generatedImages||candidateImages ? CSP.replace("img-src 'self'","img-src 'self' data:") : CSP;
  session.setPermissionCheckHandler(() => false);
  session.setPermissionRequestHandler((_contents,_permission,callback) => callback(false));
  session.setDevicePermissionHandler(() => false);
  session.webRequest.onBeforeRequest((details,callback) => {
    const generated=generatedImages&&details.resourceType==="image"&&details.url.length<=65536&&/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(details.url);
    const candidate=candidateImages&&details.resourceType==="image"&&details.url.length<=45*1024*1024&&/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(details.url);
    callback({cancel:!assets.has(details.url)&&!generated&&!candidate});
  });
  session.on("will-download",event => event.preventDefault());
  session.protocol.handle("proveit-case", request => {
    const asset = request.method === "GET" && assets.get(request.url);
    return asset ? new Response(asset.bytes, { headers: { "Content-Type": asset.type, "Content-Security-Policy": csp, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } }) : new Response("Not found",{status:404});
  });
}
