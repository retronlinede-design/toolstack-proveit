import { createRoot } from "react-dom/client";
import App from "../../../../src/App.jsx";
import "../../../../src/index.css";
import { invoke } from "./bridge.js";
import { seedWorkspace, setDesktopReadOnly } from "./runtime.js";
const root = createRoot(document.getElementById("root"));
async function start() {
  try {
    const result = await invoke("snapshot");
    if (result.syntheticOnly !== true && !(result.syntheticOnly===false && result.readOnly===true)) throw new Error("Expected verified workspace.");
    setDesktopReadOnly(result.readOnly===true);
    seedWorkspace(result.workspace);
    root.render(<App />);
  } catch {
    root.render(<main role="alert" style={{padding:24}}>Encrypted workspace could not be opened. Close this window and return to the secure workspace dashboard.</main>);
  }
}
start();
