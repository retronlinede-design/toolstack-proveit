# STORAGE-04A — Synthetic desktop pilot
An isolated engineering test, not the production ProveIt app.

The Electron shell serves only three bundled assets in a dedicated temporary Chromium session. Its sandboxed preload exposes only five test actions. No imported files, arbitrary case payloads, credentials, database locations, real workspace access, or network-backed features are available. Each launch creates a new, marked temporary synthetic directory. Its database is **not encrypted**. Closing and reopening SQLite inside the application tests persistence; closing and relaunching the entire pilot intentionally starts a new synthetic session. The pilot leaves synthetic checkpoint files under the temporary directory for inspection; do not treat them as independent real-world backups.

## Run on Windows from the repository folder
The following command retrieves the Electron test runtime in the npm cache (not a production dependency) and runs the pilot:
```powershell
npm exec --yes --package=electron@45.7.0 -- electron desktop/pilot/main.mjs
```
Electron 45.7.0 was chosen as a supported stable runtime with Node 24 (verified on the engineering host). Review supported releases before later use. The npm command downloads Electron if the runtime is not already cached. It does not install a standalone Windows app or change the existing production application's dependency manifest.

In the window, click **Save sample**, **Reopen**, **Checkpoint**, **Save sample** again, and **Test restore**. Expected final state: one generated case, two incidents, two original files and revision 2, checkpoint revision 1. The separate restored copy verifies against revision 1 while the active synthetic case remains at revision 2. A new checkpoint can then be created at revision 2. No live rescue snapshot or full app backup is needed for this test.

## Automated tests (Node 24 or newer)
```powershell
node --test desktop/pilot/controller.test.mjs desktop/syntheticVault.test.mjs
```
Electron's graphical launch must be confirmed on Windows; the controller also runs under Electron's embedded Node runtime and was tested there. Never disable Chromium's sandbox to make the pilot launch.

## Outstanding
Encrypted vault/key recovery, durable directory design, independently retained backups, complete renderer/repository integration, Windows installation, security review, real-workspace migration and mobile/cloud integration remain outside this pilot. Do not copy real data into it.
