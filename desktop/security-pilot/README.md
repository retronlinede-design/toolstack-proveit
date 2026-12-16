# STORAGE-05A — encrypted storage capability proof

**Synthetic engineering experiment.** This is not a production ProveIt database, an import tool, a real password setup screen or an approved security design. It accepts no real records, paths, passwords, private keys or attachments. Each run generates its own test credentials and temporary workspace, then deletes the generated workspace.

## Candidate choice
- Native SQLite: `better-sqlite3-multiple-ciphers@13.2.0` (SQLite3MC 2.7.1 / SQLite 3.54.1). Explicit native ChaCha20-Poly1305 cipher with non-legacy profile and no plaintext header; random 256-bit database key supplied as a hex-text passphrase. No custom database encryption.
- Key protection: `age-encryption@0.3.1` — interoperable age encrypted files. One envelope protected by a passphrase (scrypt work factor 18); another encrypted to an independently generated age recovery recipient. A real user would retain the recovery identity separately, offline; the recovery public recipient may be stored locally. Neither raw key nor actual user password belongs in backups, logs, repo or chat.
- The package is isolated from root dependencies and never imported into the existing browser bundle or the plaintext STORAGE-03/04 pilot process. Avoid loading two SQLite implementations in the same process. Candidate dependency provenance, security history, licenses, update/ABI handling and Windows package support must be reviewed before a production choice.
- Encrypted SQLite checkpoint: `VACUUM INTO` with a bound ordinary file path on the pinned native build inherits encryption from the keyed connection; output checked for ciphertext format, reopened with correct key and independently verified, no plaintext backup intermediate intentionally created. Do not substitute generic `.backup()` or a plaintext export. Explicitly flush writable nontruncating file handles before publication.
- Backup comprises encrypted database plus two age key envelopes and a ciphertext manifest. A new complete directory is published only after verification. Manifest is a copy-integrity check, not an adversarial signature or anti-rollback mechanism; age/SQLite page authentication is independent.
- Encryption is at rest. Unlocked memory, OS page files, crash dumps, compromised user account, endpoint malware, clipboard/exported documents, and malicious rollback/deletion are not solved by this test. Test marker absence is an empirical smoke test, not a cryptographic proof. Directory-durability/power-loss and external backup drive failures remain untested. Do not use for confidential data.

## Run
From a fresh extracted copy of the exact source:
```powershell
npm ci --prefix desktop/security-pilot --ignore-scripts --no-audit --no-fund
node desktop/security-pilot/run.mjs
```
For testing the Electron embedded Node 24 runtime used by the desktop pilot, set `ELECTRON_RUN_AS_NODE=1` for the process only and launch:
```powershell
$env:ELECTRON_RUN_AS_NODE = "1"
npm exec --yes --package=electron@45.7.0 -- electron desktop/security-pilot/run.mjs
Remove-Item Env:ELECTRON_RUN_AS_NODE
```
Use a fresh terminal or restore the previous environment value if it was set. No GUI opens for this stage. Expected final JSON: passed true, one synthetic case, two originals, activeRevision 2, checkpointRevision 1. No passwords or recovery identities are printed.

## Tests
`npm test --prefix desktop/security-pilot`. Set `PROVEIT_SECURITY_SCALE=1` for the optional 81-file scale case. The root test runner skips isolated executable tests if their dependencies are not installed; use this isolated command for the proof rather than installing dependencies into main. All passwords and recovery identities are generated for the test. The pilot uses a deliberately minimal case schema; full repository integration, Windows support, backup destination selection, unlock/lock UI, actual offline recovery key handling, key rotation/revocation, authenticated metadata, crash/rollback and independent external recovery drills remain gated.

References: https://utelle.github.io/SQLite3MultipleCiphers/docs/ciphers/cipher_chacha20/ ; https://utelle.github.io/SQLite3MultipleCiphers/docs/features/feat_rekey/ ; https://github.com/m4heshd/better-sqlite3-multiple-ciphers/releases ; https://github.com/FiloSottile/typage ; https://age-encryption.org/v1
