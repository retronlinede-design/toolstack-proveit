import { createRoot } from "react-dom/client";
import App from "../../../../src/App.jsx";
import "../../../../src/index.css";
import { invoke } from "./bridge.js";
import { initializeDesktopSnapshot } from "./runtime.js";
import { safeCandidateViewError } from "./candidateViewData.js";
const root = createRoot(document.getElementById("root"));
async function start() {
  try {
    const result = await invoke("snapshot");
    if (result.syntheticOnly !== true && !(result.syntheticOnly===false && (result.readOnly===true || (result.readOnly===false && result.liveWorkspace===true && globalThis.proveitFullApp?.liveWorkspace===true)))) throw new Error("Expected verified workspace.");
    initializeDesktopSnapshot(result);
    root.render(<App />);
  } catch (error) {
    root.render(<main role="alert" className="p-6 text-red-200">Encrypted workspace could not be displayed. No case data was changed. Close this window and return to the secure dashboard. Diagnostic: {safeCandidateViewError(error)}</main>);
  }
}
start();
