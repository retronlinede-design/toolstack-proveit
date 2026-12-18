# STORAGE-06A — Secure desktop workspace (synthetic pilot)

**Do not use real cases, personal records, personal passwords, or actual recovery keys.** This is an isolated generated-data workspace, separate from the deployed ProveIt app, browser IndexedDB, and previous unencrypted pilot. It is not a production security review or an approved migration.

## Launch
From a fresh extracted copy of the exact source:
```powershell
npm ci --prefix desktop/security-pilot --ignore-scripts --no-audit --no-fund
npm exec --yes --package=electron@45.7.0 -- electron desktop/security-pilot/secure-desktop/main.mjs
```
Make sure ELECTRON_RUN_AS_NODE is not set for the GUI launch. In a separate Node process, run the automated test:
`node --test desktop/security-pilot/secure-desktop/controller.test.mjs`.
Or use the pinned Electron runtime in Node mode for the automated test (not the GUI).

## Manual acceptance
1. Create a test vault with a throwaway passphrase of 12 or more characters. Confirm it. Save the generated **test-only** recovery key somewhere separate for this test (do not send it to ChatGPT). Acknowledge it.
2. Save sample, create backup, then save sample again. Expect 1 case, 2 incidents, 2 originals, active case revision 2 and checkpoint revision 1.
3. Lock. Confirm record counts are hidden and write/backup operations unavailable. Try a wrong test password, then unlock correctly.
4. Verify backup; test restore using the password and then the independent recovery key. Expect restored case revision 1, active case revision 2. Copy test result (no key, password or local path). Paste that summary only into chat.
5. Lock and try recovery-key unlock. Quit and reopen the pilot; choose the generated workspace folder in your system temporary directory (name displayed while unlocked). Unlock again and verify the saved backup. These test workspaces remain in the temporary directory and may be removed by the OS; they are not durable production workspaces.

## Engineering boundaries
- Only a genuine generated directory directly beneath the system temp root is selected; native directory selection comes from the main process. Required marker, completion marker, files and directory checked before unlock. Missing active vault fails closed; no implicit empty recreation.
- Native encryption/key protection uses the previous pinned 05B SQLite3MC and age implementation. Strong random DB key, password-wrapped and separately recovery-recipient-wrapped key files. One-time recovery identity sent to the local UI and discarded by controller after setup. Credentials not stored in browser storage, logs or plaintext files. UI fields clear on submission/lock. Strings and JS/native memory cannot be guaranteed securely erased; lock closes the DB and releases the references. No production key rotation/revocation or password reset yet.
- Narrow per-action IPC, exact trusted main-frame sender, context isolation, sandbox, no Node in renderer, local asset allowlist, network/permissions/download/navigation/window blocking, sanitized errors and one in-flight command. Renderer failure or window close triggers session close. Unlock failure cooldown after three failures is a pilot UX guard, not a production brute-force defense.
- Full synthetic save uses transactional repository. Verified encrypted checkpoint publication is generation-based, with encrypted original key envelopes and a ciphertext manifest; restore opens an independent copied generation with a supplied password or recovery key. The active database and prior generations are not replaced. Integrity manifest is not a malicious rollback defense. Backups are in synthetic test folders only, not configured external-device backup; the tested copy is temporary and deleted after verification.
- User input is limited to disposable test credentials and a native directory picker. No raw cases/attachments/paths from renderer. Test summary clipboard excludes path and credentials. Do not copy the recovery key into chat.
- No production data. Auto-lock on idle/suspend, robust concurrent-process/OS lock and power-loss tests, safe external backup selection, key lifecycle, data migration, production packaging/signing/dependency review and the integration with the actual React application remain gated. Desktop visual Windows acceptance still required.

Security guidance: https://www.electronjs.org/docs/latest/tutorial/security and https://www.electronjs.org/docs/latest/tutorial/context-isolation .

## STORAGE-06B — Generated React case file
Before launching the pilot, install the root UI dependencies and build its isolated case bundle:
```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run build -- --config desktop/security-pilot/secure-desktop/case-view/vite.config.mjs
```
Then use the 06A launch command above. Unlock a test vault, select **Open case file**, and the pilot atomically appends a generated incident, linked evidence and an original once. It preserves any existing generated samples. On subsequent opening it reads the existing case without writing.
- Browse Overview, Incidents, Evidence and Timeline; the original ProveIt incident and evidence cards are reused with destructive actions hidden.
- In Incidents, open **Generated delivery incident**, select **Generated delivery incident — reviewed**, and click Save incident. Look for an advanced case revision. In Evidence, open **Generated observation file** and preview the attached text file; its bytes and SHA-256 are verified by the main process. Review the linked incident.
- Close the case window, lock, and unlock again; open the case file and verify the edited title remains and preview still works. Close it and use Copy test result to share the generated title and revision (never copy credentials).
- The generated case renderer runs in its own in-memory session with a distinct local protocol, fixed asset map, no network/permissions/downloads, and only snapshot, single-original, and single-incident edit IPC. It has no direct IndexedDB, generic case write, browser App, or key access. The old browser storage label is retained for browser cards, but desktop cards identify the encrypted storage.
- Only generated titles are accepted. No live migration, general CRUD, mobile sync, full application shell, production packaging, or visual Windows sign-off yet.

## STORAGE-07A — Full ProveIt interface integration
The new **Open ProveIt test app** button launches the existing React App (dashboard,
case navigation, actual record editors) in another restricted in-memory Electron
session. Build both separate renderer bundles before launching:
```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm ci --prefix desktop/security-pilot --ignore-scripts --no-audit --no-fund
npm run build -- --config desktop/security-pilot/secure-desktop/case-view/vite.config.mjs
npm run build -- --config desktop/security-pilot/secure-desktop/full-app/vite.config.mjs
npm exec --yes --package=electron@45.7.0 -- electron desktop/security-pilot/secure-desktop/main.mjs
```
Only disposable test values. Opening this generated test app prepares/canonicalizes
the synthetic 06A/06B case once; original references and record IDs are checked.
Actual App record form saves now go through the native domain upsert with exact case
ID, existing record ID, record type and revision. Generated/Test titles only. Create
an incident, create a linked evidence note, edit it and check the existing original
preview. Close the full app, lock, unlock, reopen and check both new records; then
close and create/verify a backup from the secure dashboard. Copy test result.
Generic case writes, case/record deletion, imports, file uploads, browser backups,
and other mutations are not enabled. Existing files are read-only and original
bytes are verified. No browser storage fallback, no plaintext rescue snapshot.
Folders and current navigation are seeded from the vault; navigation/layout
changes are in memory for now. Production directory, full data migration,
durable workspace metadata, broader writes and full security review remain gated.

## STORAGE-07B — Generated attachment transaction
In the full ProveIt test application, create an incident or evidence entry with a
title starting Test or Generated. Use **Select generated test files**. The native
picker opens its own temporary directory populated with four disposable sample
originals (PNG, PDF, TXT and DOCX). Select only those files. Canceling the picker,
changing a sample or selecting any other path cannot import arbitrary bytes.
The sample folder is removed after selection.

The renderer receives metadata only; a native memory-only draft binds each
original to the exact case, record and revision. Save commits the record and all
selected originals together in one encrypted transaction and verifies exact
readback. Canceling the editor or closing/locking the workspace discards staged
files. Previously committed originals cannot be removed or replaced; append
samples by editing a record. Maximum eight attachments per record and 100 stored
original IDs in this generated workspace. No arbitrary file import, raw generic
image write, renderer backup, or download enabled.

Preview a committed PNG or TXT in the existing case card. For PDF and DOCX the
preview shows the verified original's identity and checksum; no embedded document
viewer or external opening is enabled. No HTML, iframe, SVG or document scripts.
The full renderer allows data raster images without allowing network requests.
The previous case-view renderer retains its stricter CSP.

Create and verify a new encrypted backup, then Test restore using the disposable
test password or recovery key. New checkpoint manifests include an all-record,
all-referenced-original logical digest; restore checks that exact logical digest
and ciphertext copy integrity while preserving the active workspace. Old
generations remain readable (without a prior logical digest). Copy test result
includes generated counts by file type and independent restore verification.
Never enter real data in these test workspaces.

## STORAGE-07C — Generated multi-case workspace
Create up to five generated cases (including the original test case), add/edit
folders and assign cases to them, and create/edit incidents, evidence, documents,
parties, strategy items and ledger entries. All names/titles/labels must start
with Test or Generated. Case and record IDs are minted by the native process.
Case edits, folder assignment and record edits check the target case revision.
Folder commands operate on the latest workspace revision; edits patch only the
specified metadata. Selected case and active tab persist. Layout preferences
remain session-only. Documents and strategy accept the same generated-file
attachment transaction as incidents and evidence.

Manual acceptance: create Test second case, create Test folder, assign the case
to the folder, add a Test party, a Test document with one generated PDF, a Test
strategy entry and a Test ledger entry. Edit a record and reopen after locking.
Check the original generated case and its originals remain unchanged. Close the
full app, create and verify backup, test restore, copy test result. Expect two
cases, zero missing references and a verified logical match with both case
revisions and all originals. The sample case revision by itself is not a global
workspace revision.

No production data, deletion, arbitrary attachment upload, bulk import, general
case replacement, issue/task/watch/goal editing, GPT import, package install,
or online retirement is authorized by this test. Production path, recovery,
migration reconciliation and genuine-file handling remain separate gates.

## STORAGE-07C visibility follow-up
A Windows test reported that a case appeared missing in the application, despite
the native diagnostic and independent restore verifying two cases. The exact
cause on Windows is not yet established. Desktop Home now opens an unfiltered
All Cases view; the All Cases selector is available independently of folders.
Missing folder references appear in Inbox without changing stored case metadata.
The full application loads coherent case/folder data from a single verified
native snapshot and shows a persistent error rather than permitting replacement
case creation when loading fails. The unlocked secure dashboard also lists the
generated case names, folder names and revisions directly from the native vault;
Copy test result includes that list. Locked/error states clear the list. The
older case-file button explicitly identifies itself as the original sample only.

On Windows reopen the same synthetic workspace, confirm its two saved cases in
the secure dashboard, open the full ProveIt test app, click Home, and check All
Cases. Do not create a replacement case or import real data. Copy the summary
if any name differs or fails to appear. No vault migration or destructive action
is part of this follow-up.

## STORAGE-08A — Chosen permanent generated workspace and separate backup
From the unlocked test workspace, use **Copy to permanent folder** and choose an
existing folder outside the OS temporary directory and all generated vaults
(e.g. a new folder under Documents). The native process creates a unique new
generated vault below it, copies the encrypted checkpoint and both key envelopes,
checks the complete logical digest, and only then marks the new copy ready.
The previous workspace remains untouched. The pilot locks and points to the new
copy; unlock with the same disposable credential. The location is displayed
locally, omitted from Copy test result. Close and reopen the pilot, select the
exact generated folder in the chosen permanent location, and unlock it.

Use **Create separate backup** and choose a different folder (preferably on a
different physical drive; the app verifies folder separation, not the physical
device). It creates a new named generation containing only ciphertext, key
envelopes and a hash manifest. It verifies an independently opened copy against
the logical digest and keeps all earlier generations. Test restore still
checks a separate temporary copy. Close and reopen the pilot, without selecting
the active workspace. On the welcome screen use **Recover to new folder**:
enter the disposable password or recovery key, choose the separate backup
generation directory, then choose a recovery parent folder outside temporary
storage. A new recovered workspace is created, verified and locked. Unlock it;
all cases, folders, record revisions and original hashes must match the backup.
Copy test result only, never send credentials or full local paths.

The native provider can access only its original generated temporary workspace
or an explicitly selected marked generated root; no arbitrary renderer supplied
path is accepted. Recovery rejects bad credentials, damaged manifests, logical
mismatch and non-generated case IDs/names. Failed creation removes only its own
new incomplete destination. No existing workspace or older backup is overwritten.
The copy shares the original encryption identity and credentials: treat the
copies as branches, not as synchronized workspaces. Directory/device durability,
concurrent-process protections, physical drive failure and Windows reboot
acceptance, packaging, security review, real backup migration and genuine-file
support remain gated. Do not select real case data yet.

## 08B: read-only migration readiness check

The welcome screen has **Check saved backup** and **Copy backup check result**.
The first explicitly permits selecting a real existing full-app JSON backup in
the native file picker solely for read-only inspection. No cases are imported.
The file is opened read-only in the main process; no content is sent to the
renderer or network, no vault is opened or created, and no copy is written.
The clipboard result contains only aggregate counts, fixed outcome codes,
and a SHA-256 fingerprint and size of the selected file. OS paging, crash
dumps and the user's existing plaintext backup remain outside this guarantee.

The check requires a nonempty checksum-enabled FULL_BACKUP_ALL v2.0 backup,
verifies both attachment and library integrity using the existing verifier,
and checks stable workspace/record identities, consistent duplicate workspace
metadata and exact reference/unique payload counts. Unbound originals, separate
legacy evidence, inconsistent IDs/counts and damaged backups block readiness.
Known missing references are not treated as silently fixed or discarded:
a verified partial backup returns `review-required` and missing counts by
collection. The exact missing owners must still be reconciled in a later
explicit migration approval. This stage never approves missing originals or
lets a real backup into the generated vault.

Close/reopen to the welcome screen, select the newest saved full backup (not a
case export, rescue snapshot or delta), wait for the local check, then copy
only the backup check result. The file size limit is 450 MiB; the optional
generated scale test uses 10 cases, 4 folders, 157 embedded references and
81 unique originals plus one missing Task reference (>300 MB).
`PROVEIT_MIGRATION_SCALE=1 node --test desktop/security-pilot/secure-desktop/migrationCheck.test.mjs`
runs it on a Unix development host. Actual Windows acceptance and production
migration, security and reboot tests remain separate gates.

## 09A: one-way real-data migration candidate

After the 08B local inspection, the migration card can create a **distinct,
durable encrypted migration candidate**, not an editable production workspace.
The generated-data workspace and its provider remain restricted to synthetic
cases. The migration candidate has a separate directory prefix, marker, key
envelope format and database application identity. Do not select candidate
folders through the synthetic workspace opener.

1. Check the same full-app backup again; the source SHA-256 binds migration to
   the exact inspected file. Enter a new strong, unique workspace passphrase
   locally. Do not share it. The native confirmation shows missing-reference
   metadata locally, redacting locked record/file names, with opaque storage IDs.
   Review the known missing attachment; do not approve unexpected gaps.
2. Select two distinct permanent nonnested parent folders outside existing
   vaults and temp storage. Prefer a local, nonsynced workspace folder and a
   separate physical drive for backup. Folder separation does not prove drive
   independence. Save the new recovery key securely before confirming.
3. Migration rereads and verifies the exact approved file and missing reference
   identities before writing. The source remains read-only. A new unique
   directory is allocated; the existing core migrates into an empty encrypted
   SQLite transaction, preserving case revisions, original record JSON,
   relationships and retired Tasks. Missing references are retained with exact
   accepted exceptions. Verify the source records, workspace state and all
   original data URLs; close and reopen using the new password. Create a
   separate encrypted backup and verify a separately opened copy using the
   backup's own key envelopes. Publish the completion markers only after
   verification. No existing workspace, source file or earlier backup is
   replaced. An incomplete new directory must not be used. The result includes
   local paths on screen only; Copy migration result omits paths, credentials,
   all case/record IDs and contents.
4. Keep both new encrypted folders and all original backups. The isolated
   candidate is not yet a production application or a replacement for the
   browser. Real candidate browsing, independently initiated recovery after
   restart, normal save/edit and real-file capture, single-writer protection,
   reboot/crash acceptance, installer and independent security review remain
   separate work. Database encryption doesn't control OS paging/crash dumps,
   unlocked process memory, or the pre-existing plaintext browser backup.

The optional actual-scale generated candidate test (10 cases, 4 folders,
157 available references, 81 originals, 1 known missing) is run on the
engineering host with
`PROVEIT_CANDIDATE_SCALE=1 node --test desktop/security-pilot/secure-desktop/migrationCandidate.test.mjs`.

## 09B: reopen and recover a migrated candidate, read-only

Launch the dashboard after stopping the previous build. Choose **Open encrypted
migration candidate**, select the actual `proveit-encrypted-candidate-...`
folder, and unlock locally. The native database connection is read-only and
the logical digest of all records and originals must match the published 09A
checkpoint before the reader opens. Copy verification contains aggregate
counts and hashes, not paths, case names, record contents or credentials.
Open ProveIt to browse using the familiar interface; the real reader has no
write IPC or attachment import. Verified raster images and small plain text
are previewable; full PDF, Word and other original previews/downloads are
intentionally unavailable in this stage. Close the reader to lock again.
Case-level UI locks are not separate cryptographic vaults.

To test independent recovery, return to welcome, choose the separate
`proveit-encrypted-backup-...` generation and provide its password or recovery
key locally. Select a distinct permanent destination parent. Recovery verifies
the encrypted file checksums and key envelope, allocates a unique new
candidate and compares its logical digest. Unlock this recovered copy and
check its copied summary against the original. Do not delete the original
candidate, browser data or source backup. The recovered copy is a recovery
test, not a second editable workspace. This stage does not yet enable real
writes, capture, or production cutover. Windows reopen/recovery and reboot
acceptance are required; folder separation alone is not off-device backup.

### 09B reader display follow-up

Native real-candidate unlock and counts passed on Windows; the case renderer
reported a load error. A frozen multi-case snapshot reproduces the existing
in-place sort failure. Reuse the initial verified read-only snapshot for the
session, return fresh mutable JSON copies to the UI, and validate/normalize
each case on a disposable copy before mounting. No case is silently dropped,
no normalized data is written to the candidate, and no new native write API
is exposed. If the view still cannot be prepared, show a fixed diagnostic
code and (where relevant) case ordinal only, never raw exception text, case
contents or credentials. The exact Windows failure cause is not confirmed
until the updated reader is tested with the same workspace.

### 09B-D2: Windows snapshot handover

The actual Windows diagnostic was SNAPSHOT / SNAPSHOT_UNAVAILABLE with zero
cases received by App, while initial renderer startup and native encrypted
verification had succeeded. Canonicalize aliases and direct imports to exactly
one raw Vite runtime ID (including Windows separators); fail the build if
multiple runtime IDs exist. Independently identify a candidate session from
the trusted read-only preload, allowing the case loader to obtain and validate
its native read-only snapshot even without entry-point initialization state.
The candidate preload still exposes only snapshot and original retrieval,
plus an immutable read-only flag. No data or write methods change. Tests
exercise a Windows-style resolver and independently imported runtime state;
actual Windows acceptance remains required.

### 09B-R1: independent recovery diagnostics

The Windows candidate reader passed reopen, but both real recovery attempts
failed. The saved backup folder's three file SHA-256 checksums match the
manifest. Fixed native recovery failure stages R01–R11 now identify source,
credential, destination, copy, copied key, database open, logical verification,
source recheck, publication, readiness or cleanup failure. No private error
text crosses IPC. Existing source and active workspace are never replaced;
only an exclusively allocated incomplete copy may be cleaned up. No changes
to recovery verification requirements. Windows retry and independent recovery
remain required.

### 09B-K1: candidate recovery-key unlock diagnostics

A real password-based independent recovery passed, but the user's recovery-key
unlock subsequently failed. The cause is not yet determined. Test the same
completed original candidate using the existing recovery key locally; report
only the fixed on-screen code U01–U05 or the success summary. U01 is folder
validation, U02 key decoding/validation, U03 envelope unlock, U04 native
read-only open and U05 logical integrity. U03 does not establish that the key
is incorrect; a damaged or mismatched envelope is also possible. No secrets
or native error text leave the main process. Do not generate a replacement
key or modify any source file during this diagnostic. The same lock state,
attempt throttling, read-only open and full digest verification remain
required. Generated tests now exercise the dashboard IPC recovery-key route,
standalone recovery, reopen after a fresh controller session, distinct wrong
keys and checksum errors, and native/digest faults on a disposable recovered
copy. Windows verification of the user's actual key is still required.

## 09C: replace a recovery key from a verified encrypted migration backup

Use **Replace recovery key** on the welcome screen. Supply the original working
passphrase locally, select the exact completed encrypted migration backup, and
choose two distinct permanent nonnested parent folders outside existing vaults
and backups. New UUID folders are allocated only after you save the generated
recovery key and paste it back from your saved copy. A wrong re-entry or cancel
does not create any workspace or backup. Label this key with the NEW workspace
path; preserve the earlier keys and folders.

This operation copies the encrypted database bytes without changing the source
database or its files, and creates new password/recovery envelopes for the
same database key and vault ID. It verifies source manifest hashes again at
completion, verifies both new credentials independently against the copied
native database and a separate encrypted copy of the new backup, and reconciles
the complete migration logical digest and original inventory. Readiness
markers are issued only after verification. An existing generation is never
overwritten. If verification fails, only new incomplete directories allocated
by that operation may be removed; a crash can leave an incomplete folder that
must not be treated as ready. The original password remains valid. This is
credential rewrapping, NOT database-key rotation or revocation of old keys.
Old copies and their original credentials remain usable. It does not repair
already missing originals or enable real edits.

After completion, use **Copy verification result**, then **Open new workspace**
to select the exact new candidate without guessing a folder. Unlock with the
new saved key, lock and reopen with the original passphrase. Restart the
dashboard and independently recover the NEW backup with the new saved key into
a separate permanent recovery-test folder. Compare digests. Retain all original
copies. Independent Windows acceptance and the writable workspace gate remain
required. Do not copy raw keys or passwords to chat; copied summaries contain
only aggregate metadata. Prefer keeping the separate backup on another device.

Focused test:
`node --test desktop/security-pilot/secure-desktop/recoveryKeyReplacement.test.mjs`

Optional generated actual-scale test:
`PROVEIT_REPLACEMENT_SCALE=1 node --test --test-name-pattern=actual-scale desktop/security-pilot/secure-desktop/recoveryKeyReplacement.test.mjs`

## STORAGE-10A — Isolated encrypted writable-copy validation

Choose **Encrypted working copy — storage validation** on the welcome screen.
Use the verified encrypted migration backup (not an existing live candidate)
and its matching passphrase or recovery key. Choose a permanent local parent
outside any existing vault/backup. A fresh UUID directory is allocated and
verified, with no overwrite of the source. Unlock the new working copy.
The same key envelopes are copied; this is not database-key rotation.

The copy has a distinct readiness marker and encrypted SQLite writer guard.
Only one supported writer session may open that directory at a time; the
guard holds an OS file lock until the data connection closes, including after
process failure. Use a normal local filesystem, not a network/shared/synced
directory. The guard is not a distributed lock across distinct copies.
The data DB retains committed WAL pages after process failure. Never delete
the guard or SQLite sidecar files.

Save the generated validation case and then edit its generated incident.
Only the dedicated validation case and original may change; all migrated
cases, original hashes, folders, and existing missing-reference inventory
are checked. These operations are revision-guarded atomic commits; a
readback failure locks the copy for reconciliation. Real cases are viewable
through the existing read-only ProveIt interface, not editable in this stage.
This validation copy is disposable and must not become the primary live vault.

Create a separate verified working-copy backup using the same actual credential.
The native encrypted snapshot is checked against the current logical digest
and independently reopened using the backup's own envelope. Close and reopen
the original working copy to check the saved revision. Then return to welcome
and recover the new *working-copy* backup with the other credential into a
new separate permanent parent. Match the edited logical digest and counts.
An original migration backup is not a substitute for the post-edit backup.
Backup-generation verification is shown per session; retain the backup path.
Separate folder placement alone is not protection against disk failure;
prefer a separate physical device. No keys, paths or case content in copied
verification summaries. Do not select any of the vaults as code destinations.

Tests:
`node --test desktop/security-pilot/secure-desktop/workingWorkspace.test.mjs`

Optional generated actual-scale test:
`PROVEIT_WORKING_SCALE=1 node --test --test-name-pattern=actual-scale desktop/security-pilot/secure-desktop/workingWorkspace.test.mjs`

## STORAGE-10B — First real case editing release

The welcome dashboard now prioritizes **Open workspace**, **First-time setup
from migration backup**, and **Recover from backup**. Advanced migration,
read-only candidates, key replacement and generated pilot tools are collapsed.
No existing data or older generations are automatically removed or promoted.

For first-time live use select **First-time setup from migration backup**,
authenticate with the verified 09C backup credential and choose a permanent
local workspace parent. The source must be a completed migration backup.
A new marked live working copy is created with the exact migrated digest,
without the STORAGE-10A validation case. Only copies explicitly created for
live use, or recovered from a live working backup, can use the live preload.
Old 10A working copies remain read-only in the full app and cannot be promoted
through the UI. Do not select any of the validation/recovery-test folders as
the main live workspace.

Unlock, then click **Open ProveIt**. In the familiar case interface, create and
edit **incidents and evidence** in existing non-PIN-locked cases. The native
record boundary takes bounded named form fields, checks the exact case
revision and existing original references, writes changed record fields and
intended reciprocal incident/evidence links without normalizing unrelated
stored case data, and atomically commits any newly selected originals. Legacy
and unknown existing fields and all other original hashes remain unchanged.
A post-commit readback compares the complete workspace; uncertain save locks
the workspace and instructs the user to reopen before retrying. Legacy
sequence-group membership is not editable in this release. PIN-locked cases
can only be browsed with their existing UI access control; native writes are
refused until native PIN authorization is implemented.

**Select original files** invokes a native picker. Supported extensions: png,
jpg, jpeg, gif, webp, pdf, txt, eml, doc, docx, xls, xlsx, csv. Limit 25 MiB per
file, 12 new files and 64 MiB total per save. Selected regular files are read
into memory and stored byte-for-byte, with verified checksum. File
extensions do not prove safety or authenticity; executables or documents are
never opened/executed by the native picker. Existing originals cannot be
removed or replaced. Cancelling discards unsaved files. Supported raster/text
preview is bounded; PDF/Word/Excel rendering and original export are not
enabled here. Keep the source files separately.

Closing the case interface locks the workspace. Unlock to create a separate
verified working backup, copy its verification result, restart and reopen
the exact same live workspace. For acceptance use a separate recovered copy
from the new post-edit backup and compare logical fingerprint/counts using the
recovery key. Retain all original migration and browser backups. Do not use
the recovered test copy as primary. Local folder separation does not protect
against disk failure; keep independent off-device copies. No automatic backup
scheduler, installer, live GPT delta, case/folder management, deletion,
document/ledger/strategy/party/issue editing, full report workflow or mobile
sync in this release; the browser version must stay available until cutover
and remaining features are accepted.

Build the desktop renderer after installing the sources:
`npm exec -- vite build --config desktop/security-pilot/secure-desktop/full-app/vite.config.mjs`

Focused tests:
`node --test --test-name-pattern="live workspace:" desktop/security-pilot/secure-desktop/workingWorkspace.test.mjs`
`node --test desktop/security-pilot/secure-desktop/liveAttachments.test.mjs`
Optional actual-scale generated test:
`PROVEIT_LIVE_SCALE=1 node --test --test-name-pattern="actual-scale live editing" desktop/security-pilot/secure-desktop/workingWorkspace.test.mjs`
