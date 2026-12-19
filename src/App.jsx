import { localStorage, sessionStorage, desktopPilot, desktopReadOnly, desktopLive, readDiagnosticImages, readPilotWorkspace, savePilotRecord, stagePilotAttachments, discardPilotAttachments, savePilotManagement, returnToSecureDashboard } from "./platform/runtime.js";
import { caseLoadDiagnostic } from "./domain/caseLoadDiagnostic.js";
import { useMemo, useRef, useState, useEffect, useCallback } from "react";
import { workspaceRepository } from "./workspaceRepository.js";
import { collectEmbeddedCaseImageIds } from "./storage/attachmentInventory.js";
import StorageRecoveryPanel from "./components/StorageRecoveryPanel.jsx";
import AttachmentPreview from "./components/AttachmentPreview";
import RecordModal from "./components/RecordModal";
import DialogShell from "./components/shared/DialogShell";
import CaseDetail from "./components/CaseDetail";
import FilePreviewModal from "./components/FilePreviewModal";
import GptDeltaModal from "./components/gpt/GptDeltaModal";
import DesktopGptDeltaModal from "./components/gpt/DesktopGptDeltaModal";
import LinkedPartiesSelector from "./components/caseDetail/LinkedPartiesSelector";
import PartyLinksRow from "./components/caseDetail/PartyLinksRow";
import {
  buildFullBackupAllPayload,
  buildFullBackupCasePayload,
  restoreFullBackupCase,
  restoreFullBackupQuickCapture,
} from "./backup/fullBackup";
import { createRestoreSession } from "./backup/restoreSession.js";
import { canWriteRescueSnapshot, getFullBackupBlockReason, normalizeFullBackupMeta } from "./backup/backupHealth.js";
import { preflightBackupPayload, validateBackupBinaryIntegrity, validateBackupIntelligenceLibraryIntegrity, validateBackupReportLibraryIntegrity, validateStoredCaseForNormalization } from "./backup/importPreflight.js";
import { buildImportPreview, matchesImportPreviewBaseline } from "./backup/importPreview.js";
import { downloadJson } from "./browser/downloadJson";
import {
  buildCaseReasoningExportPayload,
} from "./export/caseExport";
import { buildCaseReasoningExportV3Payload } from "./export/reasoningExportV3";
import { buildCaseLinkMapExportPayload } from "./export/linkMapExport";
import {
  buildGptDeltaPreview,
  ingestGptDelta,
  prepareGptDeltaPayloadForSelectedCase,
} from "./gpt/gptDelta";
import {
  convertQuickCaptureToRecord,
  deleteDocumentEntryFromCase,
  deleteLedgerEntryFromCase,
  deletePartyFromCase,
  deleteRecordFromCase,
  generateId,
  normalizeCase,
  normalizeCategory,
  syncCaseLinks,
  upsertDocumentEntryInCase,
  upsertLedgerEntryInCase,
  upsertPartyInCase,
  upsertRecordInCase,
} from "./domain/caseDomain";
import {
  archiveQuickCapture,
  createQuickCaptureFromForm,
  markQuickCaptureConverted,
  normalizeQuickCapture,
} from "./domain/quickCaptureDomain";
import { getFileSizeWarning } from "./lib/fileSecurity.js";
import { removeRecordAttachmentFromForm } from "./domain/recordFormDomain";
import { Activity, ChevronLeft, ChevronRight, Download, FileJson, Folder, FolderOpen, House, Lock, Menu, MoreHorizontal, Plus, Settings, Trash2, Upload, X } from "lucide-react";
import { buildShareableStorageDiagnostics } from "./storageDiagnostics";
import { readRescueSnapshot, writeRescueSnapshot } from "./rescueSnapshot";
import {
  createAppLockConfig,
  createDisabledAppLockConfig,
  isValidAppPin,
  normalizeAppAutoLockMinutes,
  readAppLockConfig,
  sanitizeAppPinInput,
  verifyAppPin,
  writeAppLockConfig,
} from "./appLock";
import {
  getSequenceGroupMetaForCase,
  mergeSequenceGroupMetaStoreToStorage,
  readSequenceGroupMetaStore,
} from "./sequenceGroupMeta.js";
import { normalizeCaseIssues } from "./domain/issueDomain.js";
import { mergeImportedCasesWithIntelligence } from "./domain/caseImport.js";
import { normalizeStoredCase } from "./domain/caseNormalization.js";
import { casesForFolder, effectiveCaseFolderId } from "./domain/caseFolderView.js";
import { buildTrackingRecordText, DEFAULT_TRACKING_RECORD_TABLE_TEXT, replaceTrackingRecordTableText } from "./domain/trackingRecordFormat.js";

const lastUsedGroupByType = {};
const SHOW_REVIEW_QUEUE = false;
const CREATE_NEW_SEQUENCE_GROUP_OPTION = "__create_new_sequence_group__";
const LAST_FULL_BACKUP_ALL_AT_KEY = "toolstack.proveit.v1.lastFullBackupAt";
const LAST_BACKUP_META_KEY = "toolstack.proveit.v1.lastBackupMeta";
const CASE_FOLDERS_STORAGE_KEY = "toolstack.proveit.v1.folders";
const {
  createEmergencyBackupFromDb,
  getAllCases,
  readBackupSnapshot,
  saveCase,
  saveCasesAndImages,
  deleteCase,
  saveImage,
  addImage,
  getImageById,
  deleteImages,
  getStorageDiagnostics,
  readAttachmentInventory,
} = workspaceRepository;

const QUICK_CAPTURES_STORAGE_KEY = "toolstack.proveit.v1.captures";
const SIDEBAR_COLLAPSED_STORAGE_KEY = "toolstack.proveit.v1.sidebarCollapsed";
const APP_LOCK_SESSION_UNLOCK_KEY = "toolstack.proveit.v1.appLock.sessionUnlocked";
const FULL_BACKUP_ALL_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000;
const RISKY_ACTION_BACKUP_MESSAGE = "Before applying changes, download a Full App Backup. ProveIt stores data locally in this browser, and browser storage can be lost.";
const EMPTY_DB_WARNING_MESSAGE = "No cases found in this browser storage. If this is unexpected, stop and check Storage Diagnostics before importing or creating new data.";

function safeText(value) {
  return typeof value === "string" ? value : "";
}

function parseBackupTimestamp(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string" || !value.trim()) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function readLastBackupMeta() {
  try {
    const saved = localStorage.getItem(LAST_BACKUP_META_KEY);
    const parsed = saved ? JSON.parse(saved) : null;
    return normalizeFullBackupMeta(parsed);
  } catch {
    return null;
  }
}

function readAppLockSessionUnlock() {
  try {
    return sessionStorage.getItem(APP_LOCK_SESSION_UNLOCK_KEY) === "true";
  } catch {
    return false;
  }
}

function writeAppLockSessionUnlock(enabled) {
  try {
    if (enabled) {
      sessionStorage.setItem(APP_LOCK_SESSION_UNLOCK_KEY, "true");
    } else {
      sessionStorage.removeItem(APP_LOCK_SESSION_UNLOCK_KEY);
    }
  } catch {
    // Session unlock is convenience-only. If sessionStorage is unavailable, keep normal App Lock behavior.
  }
}

function hasRecentFullBackupAll(timestamp) {
  const parsedTimestamp = parseBackupTimestamp(timestamp);
  const ageMs = Date.now() - parsedTimestamp;
  return parsedTimestamp > 0 && ageMs >= 0 && ageMs <= FULL_BACKUP_ALL_RECENT_WINDOW_MS;
}

function hasRecentFullBackupMeta(meta) {
  return meta?.exportType === "FULL_BACKUP_ALL" && meta.complete === true && hasRecentFullBackupAll(meta.timestamp);
}

function getBackupStatus(meta) {
  if (!meta || meta.exportType !== "FULL_BACKUP_ALL" || !meta.timestamp) {
    return {
      label: "Backup none recorded",
      className: "border-red-200 bg-red-50 text-red-700",
    };
  }

  if (meta.complete === false) {
    return {
      label: meta.empty ? "Empty backup — no case data" : "Partial backup downloaded",
      className: "border-red-200 bg-red-50 text-red-700",
    };
  }

  if (meta.complete !== true) {
    return {
      label: "Backup integrity unverified",
      className: "border-amber-200 bg-amber-50 text-amber-800",
    };
  }

  if (hasRecentFullBackupMeta(meta)) {
    return {
      label: "Full backup within 24h",
      className: "border-lime-200 bg-lime-50 text-lime-700",
    };
  }

  return {
    label: "Full backup older than 24h",
    className: "border-amber-200 bg-amber-50 text-amber-800",
  };
}

function formatBackupMetaTimestamp(meta) {
  const timestamp = meta?.exportType === "FULL_BACKUP_ALL" ? meta.timestamp : "";
  const parsedTimestamp = parseBackupTimestamp(timestamp);
  if (!parsedTimestamp) return "No full app backup recorded";
  return new Date(parsedTimestamp).toLocaleString();
}

function getCompactBackupStatus(meta) {
  if (!meta || meta.exportType !== "FULL_BACKUP_ALL" || !meta.timestamp) {
    return {
      label: "Backup: None",
      className: "border-red-200 bg-red-50 text-red-700",
    };
  }

  const parsedTimestamp = parseBackupTimestamp(meta.timestamp);
  if (!parsedTimestamp) {
    return {
      label: "Backup: None",
      className: "border-red-200 bg-red-50 text-red-700",
    };
  }

  if (meta.complete === false) {
    return {
      label: meta.empty ? "Backup: Empty" : "Backup: Partial",
      className: "border-red-200 bg-red-50 text-red-700",
    };
  }

  if (meta.complete !== true) {
    return {
      label: "Backup: Unverified",
      className: "border-amber-200 bg-amber-50 text-amber-800",
    };
  }

  const ageMs = Math.max(0, Date.now() - parsedTimestamp);
  const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
  const label = ageDays === 0 ? "Backup: Today" : `Backup: ${ageDays}d old`;

  return {
    label,
    className: hasRecentFullBackupMeta(meta)
      ? "border-lime-200 bg-lime-50 text-lime-700"
      : "border-amber-200 bg-amber-50 text-amber-800",
  };
}

function getPartialBackupMessage(binaryData, label = "Full Backup") {
  const expected = binaryData?.expected ?? 0;
  const included = binaryData?.included ?? 0;
  const missing = binaryData?.missing ?? 0;
  const failed = binaryData?.failed ?? 0;
  const failureText = failed > 0 ? ` (${failed} retrieval or validation failure${failed === 1 ? "" : "s"})` : "";
  return `${label} download initiated, but it is partial: ${included} of ${expected} referenced attachment binaries were included; ${missing} missing${failureText}. This file cannot be treated as a complete recoverable backup.`;
}

function isTrackingRecordDocument(doc) {
  return typeof doc?.textContent === "string" && doc.textContent.includes("[TRACK RECORD]");
}

function normalizeCaseFolder(folder) {
  if (!folder || typeof folder !== "object") return null;
  const name = safeText(folder.name).trim();
  if (!name) return null;
  const now = new Date().toISOString();
  return {
    id: safeText(folder.id).trim() || generateId(),
    name,
    description: safeText(folder.description).trim(),
    color: safeText(folder.color).trim(),
    createdAt: safeText(folder.createdAt).trim() || now,
    updatedAt: safeText(folder.updatedAt).trim() || safeText(folder.createdAt).trim() || now,
  };
}

function getShortFolderId(folderId) {
  return safeText(folderId).trim().slice(0, 8) || "unknown";
}

function makeUniqueFolderNames(folders) {
  const usedNames = new Set();

  return folders.map((folder) => {
    const baseName = safeText(folder.name).trim() || `Recovered Folder ${getShortFolderId(folder.id)}`;
    let name = baseName;
    const normalizedBaseName = baseName.toLowerCase();

    if (usedNames.has(normalizedBaseName)) {
      name = `${baseName} (${getShortFolderId(folder.id)})`;
    }

    let normalizedName = name.toLowerCase();
    let suffix = 2;
    while (usedNames.has(normalizedName)) {
      name = `${baseName} (${getShortFolderId(folder.id)}-${suffix})`;
      normalizedName = name.toLowerCase();
      suffix += 1;
    }

    usedNames.add(normalizedName);
    return { ...folder, name };
  });
}

function getImportedFolderSource(parsed, imported) {
  const candidates = [
    parsed?.appData?.folders,
    imported?.appData?.folders,
    imported?.folders,
  ];
  const folderSource = candidates.find((candidate) => Array.isArray(candidate));

  return {
    hasFolderData: Array.isArray(folderSource),
    folders: Array.isArray(folderSource) ? folderSource.map(normalizeCaseFolder).filter(Boolean) : [],
  };
}

function mergeImportedCaseFolders(localFolders, importedFolders, importedCases) {
  const folderMap = new Map();

  for (const folder of localFolders || []) {
    const normalized = normalizeCaseFolder(folder);
    if (normalized) folderMap.set(normalized.id, normalized);
  }

  for (const folder of importedFolders || []) {
    const normalized = normalizeCaseFolder(folder);
    if (normalized) folderMap.set(normalized.id, normalized);
  }

  const now = new Date().toISOString();
  const referencedFolderIds = new Set(
    (importedCases || [])
      .map((caseItem) => typeof caseItem?.folderId === "string" ? caseItem.folderId.trim() : "")
      .filter(Boolean)
  );

  for (const folderId of referencedFolderIds) {
    if (folderMap.has(folderId)) continue;
    folderMap.set(folderId, {
      id: folderId,
      name: `Recovered Folder ${getShortFolderId(folderId)}`,
      description: "",
      color: "",
      createdAt: now,
      updatedAt: now,
    });
  }

  return makeUniqueFolderNames(Array.from(folderMap.values()));
}

function readCaseFolders() {
  try {
    const saved = localStorage.getItem(CASE_FOLDERS_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.map(normalizeCaseFolder).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function readQuickCaptures() {
  try {
    const saved = localStorage.getItem(QUICK_CAPTURES_STORAGE_KEY);
    const parsed = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.map((item) => normalizeQuickCapture(item)) : [];
  } catch {
    return [];
  }
}

function formatImportFileSize(size) {
  if (!Number.isFinite(size) || size < 0) return "Unknown size";
  if (size < 1024) return `${size} bytes`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function readSidebarCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function ProveItMark({ className = "" }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={className} fill="none">
      <path d="M16 2.8 26.1 7v8.1c0 6.15-4.15 11.63-10.1 14.1C10.05 26.73 5.9 21.25 5.9 15.1V7L16 2.8Z" fill="currentColor" opacity=".18" />
      <path d="M16 2.8 26.1 7v8.1c0 6.15-4.15 11.63-10.1 14.1C10.05 26.73 5.9 21.25 5.9 15.1V7L16 2.8Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="m10.8 15.9 3.35 3.35 7.1-7.25" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const EVIDENCE_TYPE_LABELS = {
  documented: "Documented",
  witnessed: "Witness Statement",
  observed: "Observation",
  verbal: "Verbal / Meeting",
  derived: "Derived / Calculated",
};

const EMPTY_RECORD_FORM = {
  title: "",
  date: "",
  description: "",
  notes: "",
  attachments: [],
  linkedRecordIds: [],
  linkedPartyIds: [],
  linkedIncidentIds: [], // Added for evidence
  linkedEvidenceIds: [], // Added for incidents
  evidenceStatus: "needs_evidence",
  linkedIncidentRefs: [],
  isMilestone: false,
  importance: "unreviewed",
  relevance: "medium",
  status: "needs_review",
  usedIn: [],
  reviewNotes: "",
  evidenceRole: "OTHER",
  evidenceType: "",
  sequenceGroup: "",
  strategyType: "",
  objective: "",
  rationale: "",
  desiredOutcome: "",
  priority: "",
  reviewDate: "",
  decisionStatus: "",
  ownerPartyId: "",
  assumptions: [],
  risks: [],
  nextSteps: [],
  functionSummary: "",
  sourceType: "other",
  capturedAt: "",
  availability: {
    physical: { hasOriginal: false, location: "", notes: "" },
    digital: { hasDigital: false, files: [] }
  },
  createFollowUpTask: false,
  followUpTaskTitle: "",
};

const EMPTY_LEDGER_FORM = {
  id: "",
  category: "other",
  subType: "",
  label: "",
  period: "",
  expectedAmount: "",
  paidAmount: "",
  currency: "EUR",
  dueDate: "",
  paymentDate: "",
  status: "planned",
  method: "bank_transfer",
  reference: "",
  counterparty: "",
  proofType: "other",
  proofStatus: "missing",
  notes: "",
  batchLabel: "",
  groupMode: "none",
  linkedRecordIds: [],
  linkedPartyIds: [],
};

const EMPTY_CAPTURE_FORM = {
  caseId: "",
  title: "",
  date: "",
  note: "",
  attachments: [],
};

const EMPTY_DOCUMENT_FORM = {
  id: "",
  title: "",
  category: "other",
  documentDate: "",
  source: "",
  summary: "",
  textContent: "",
  attachments: [],
  linkedRecordIds: [],
  linkedPartyIds: [],
  basedOnEvidenceIds: [],
  sequenceGroup: "",
};

const DOCUMENT_GPT_SUMMARY_PROMPT = `Read this uploaded document and produce ProveIt-ready source text.

Requirements:
- Max about 1000 characters
- Keep names, dates, amounts, duties, deadlines, and key clauses
- Use bullets or very short sections
- Do not be vague
- Focus on facts that matter for CASE_REASONING_EXPORT
- Documents are source or working documents. Identify which incidents, evidence, ledger entries, or strategy threads they may support.
- If a sequence/thread is clear, suggest a short sequenceGroup label.

Structure:
- Document type
- Date
- Parties / sender
- Key facts
- Key clause(s)
- Links or sequenceGroup to consider
- Why it matters`;

const RECORD_GPT_PROMPT = `Convert the information I gave you into a ProveIt tracking record.

Requirements:
- Return ONLY the tracking record
- Do NOT add explanation outside the format
- Keep it clean, structured, and updateable
- Use consistent units (EUR for money, hours for time)
- Keep rows chronological
- Tracking records become documents in ProveIt. They summarize measurable financial, time, compliance, or custom records for CASE_REASONING_EXPORT.
- If source evidence is known, mention it in the summary so it can be linked in ProveIt.

Use this format:

[TRACK RECORD]

meta:
type: <payment_tracker / work_time / compliance / custom>
subject: <what this tracks>
period:
status:

Title:
<short clear title>

Record Type:
<Financial / Work Time / Compliance / Custom>

Purpose:
<what this tracks and why>

--- TABLE ---
${DEFAULT_TRACKING_RECORD_TABLE_TEXT}
| ...         | ...      | ...    | ...        | ...  | ...    | ...   |

--- SUMMARY (GPT READY) ---
<short explanation of totals, patterns, and key issues>`;

const RECORD_TYPE_OPTIONS = [
  { value: "financial", label: "Financial", metaType: "payment_tracker" },
  { value: "work_time", label: "Work Time", metaType: "work_time" },
  { value: "compliance", label: "Compliance", metaType: "compliance" },
  { value: "custom", label: "Custom", metaType: "custom" },
];

const EMPTY_PIN_FORM = {
  currentPin: "",
  newPin: "",
  confirmPin: "",
  confirmRemoval: false,
};

const EMPTY_APP_LOCK_FORM = {
  currentPin: "",
  newPin: "",
  confirmPin: "",
  confirmDisable: false,
};

function sanitizePinInput(value = "") {
  return String(value || "").replace(/\D/g, "").slice(0, 6);
}

function isValidCasePin(pin = "") {
  return /^\d{4,6}$/.test(String(pin || ""));
}

function isCasePinLocked(caseItem) {
  return isValidCasePin(caseItem?.privacyLock?.pin);
}

function getRecordMetaType(recordType = "financial") {
  return RECORD_TYPE_OPTIONS.find((option) => option.value === recordType)?.metaType || "custom";
}

function getRecordTypeFromMeta(metaType = "") {
  return RECORD_TYPE_OPTIONS.find((option) => option.metaType === metaType)?.value || "custom";
}

function getTrackingSection(text = "", startMarker, endMarker = null) {
  if (!text || !startMarker) return "";
  const start = text.indexOf(startMarker);
  if (start === -1) return "";
  const from = start + startMarker.length;
  const rest = text.slice(from);
  if (!endMarker) return rest.trim();
  const end = rest.indexOf(endMarker);
  return end === -1 ? rest.trim() : rest.slice(0, end).trim();
}

function getTrackingMetaValue(text = "", key = "") {
  const metaText = getTrackingSection(text, "meta:", "--- TABLE ---");
  const line = metaText
    .split("\n")
    .map((item) => item.trim())
    .find((item) => item.toLowerCase().startsWith(`${key.toLowerCase()}:`));
  return line ? line.slice(line.indexOf(":") + 1).trim() : "";
}

function hasTrackingRecordMarker(text = "") {
  return safeText(text).includes("[TRACK RECORD]");
}

function getRecordFormType(form = {}) {
  if (RECORD_TYPE_OPTIONS.some((option) => option.value === form.category)) return form.category;
  return getRecordTypeFromMeta(getTrackingMetaValue(form.textContent, "type"));
}

function getRecordFormPurpose(form = {}) {
  return form.source || getTrackingMetaValue(form.textContent, "subject");
}

function getRecordTableText(form = {}) {
  const tableText = getTrackingSection(form.textContent, "--- TABLE ---", "--- SUMMARY (GPT READY) ---");
  return tableText;
}

function getRecordSummaryText(form = {}) {
  return form.summary || getTrackingSection(form.textContent, "--- SUMMARY (GPT READY) ---", "--- FILE LINKS ---");
}

function getRecordNotesText(form = {}) {
  return getTrackingSection(form.textContent, "--- NOTES ---");
}

function getRecordFileLinksText(form = {}) {
  return getTrackingSection(form.textContent, "--- FILE LINKS ---", "--- NOTES ---");
}

function getRecordPeriodText(form = {}) {
  return getTrackingMetaValue(form.textContent, "period");
}

function getRecordStatusText(form = {}) {
  return getTrackingMetaValue(form.textContent, "status");
}

async function fileToSerializable(file, recordId) {
  const isEml = file.type === "message/rfc822" || file.name.toLowerCase().endsWith(".eml");
  let emailMeta = null;

  if (isEml) {
    try {
      const text = await file.text();
      emailMeta = {
        subject: (text.match(/^Subject:\s*(.*)$/im)?.[1] || "").trim(),
        from: (text.match(/^From:\s*(.*)$/im)?.[1] || "").trim(),
        to: (text.match(/^To:\s*(.*)$/im)?.[1] || "").trim(),
        date: (text.match(/^Date:\s*(.*)$/im)?.[1] || "").trim(),
      };
    } catch (e) {
      console.error("Failed to extract EML metadata", e);
    }
  }

  return new Promise((resolve, reject) => {
    const imageId = generateId();
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await saveImage({
          id: imageId,
          evidenceId: recordId,
          dataUrl: reader.result,
          createdAt: new Date().toISOString(),
        });
        resolve({
          id: generateId(),
          name: file.name,
          type: file.type || "application/octet-stream",
          mimeType: file.type || "application/octet-stream",
          size: file.size,
          kind: (file.type || "").startsWith("image/") ? "image" : isEml ? "document" : "other",
          createdAt: new Date().toISOString(),
          emailMeta,
          storage: {
            type: "indexeddb",
            imageId
          }
        });
      } catch (err) {
        reject(err);
      }
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function getNewImageIdsForCaseUpdate(previousCase, nextCase) {
  const previousIds = collectEmbeddedCaseImageIds(previousCase);
  const nextIds = collectEmbeddedCaseImageIds(nextCase);
  return [...nextIds].filter((imageId) => !previousIds.has(imageId));
}

function CaseEditorDialog({ editingCase, form, setForm, onSave, onDismiss, renameOnly = false }) {
  const caseNameInputRef = useRef(null);
  const initialFormFingerprintRef = useRef(JSON.stringify(form));
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);
  const isEditing = !!editingCase;

  const requestClose = () => {
    if (initialFormFingerprintRef.current !== JSON.stringify(form)) {
      setDiscardPromptOpen(true);
      return;
    }
    onDismiss();
  };

  const footer = discardPromptOpen ? (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" role="alert">
      <p className="text-sm text-amber-100">Discard unsaved changes? This case has not been saved.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setDiscardPromptOpen(false)} className="proveit-record-secondary-action">Keep editing</button>
        <button type="button" onClick={onDismiss} className="proveit-record-danger-action">Discard changes</button>
      </div>
    </div>
  ) : (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" onClick={onSave} className="proveit-record-primary-action">{isEditing ? "Save case" : "Create case"}</button>
      <button type="button" onClick={requestClose} className="proveit-record-secondary-action">Cancel</button>
    </div>
  );

  return (
    <DialogShell
      title={renameOnly ? "Rename case" : isEditing ? "Edit case" : "Create case"}
      description={renameOnly ? "Change the name without changing any case records." : "Set the case name, description, category, and optional working notes."}
      width="compact"
      onRequestClose={requestClose}
      dismissOnBackdrop={false}
      initialFocusRef={caseNameInputRef}
      footer={footer}
      className="proveit-case-editor-dialog"
    >
      <div className="space-y-5">
        <section aria-labelledby="case-editor-basics">
          <h3 id="case-editor-basics" className="text-sm font-semibold text-slate-100">Case details</h3>
          <p className="mt-1 text-sm leading-5 text-slate-300">Use a recognisable name. Categories help organise cases but do not change the records inside them.</p>
          <div className="mt-4 space-y-4">
            <div>
              <label htmlFor="case-editor-name" className="mb-1.5 block text-sm font-medium text-slate-100">Case name</label>
              <input id="case-editor-name" ref={caseNameInputRef} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Case name" className="proveit-case-editor-input" />
            </div>
            {!renameOnly && <div>
              <label htmlFor="case-editor-description" className="mb-1.5 block text-sm font-medium text-slate-100">Description</label>
              <textarea id="case-editor-description" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="Briefly describe the case" className="proveit-case-editor-input min-h-20 resize-y" rows={3} />
            </div>}
          </div>
        </section>
        {!renameOnly && <><section aria-labelledby="case-editor-classification" className="border-t border-slate-700/80 pt-5">
          <h3 id="case-editor-classification" className="text-sm font-semibold text-slate-100">Classification</h3>
          <div className="mt-4 space-y-4">
            <div>
              <label htmlFor="case-editor-category" className="mb-1.5 block text-sm font-medium text-slate-100">Category</label>
              <select id="case-editor-category" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })} className="proveit-case-editor-input">
                <option value="general">General</option>
                <option value="personal">Personal</option>
                <option value="work">Work</option>
                <option value="housing">Property / Housing</option>
                <option value="legal">Legal</option>
                <option value="custom">Custom category</option>
              </select>
            </div>
            {form.category === "custom" && (
              <div>
                <label htmlFor="case-editor-custom-category" className="mb-1.5 block text-sm font-medium text-slate-100">Custom category</label>
                <input id="case-editor-custom-category" value={form.customCategory} onChange={(event) => setForm({ ...form, customCategory: event.target.value })} placeholder="For example: Business, Family, Medical" className="proveit-case-editor-input" />
              </div>
            )}
          </div>
        </section>
        <section aria-labelledby="case-editor-notes" className="border-t border-slate-700/80 pt-5">
          <h3 id="case-editor-notes" className="text-sm font-semibold text-slate-100">Working notes</h3>
          <p className="mt-1 text-sm leading-5 text-slate-300">Optional notes for the case owner. They do not replace structured records.</p>
          <label htmlFor="case-editor-notes-field" className="sr-only">Working notes</label>
          <textarea id="case-editor-notes-field" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Optional notes" className="proveit-case-editor-input mt-4 min-h-28 resize-y" rows={5} />
        </section></>}
      </div>
    </DialogShell>
  );
}

function DesktopFolderNameDialog({ folder, onSave, onDismiss }) {
  const nameInput = useRef(null);
  const saving = useRef(false);
  const [name, setName] = useState(folder?.name || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dismiss = () => { if (!saving.current) onDismiss(); };
  const submit = async (event) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      await onSave(folder, trimmed);
      onDismiss();
    } catch (saveError) {
      setError(saveError.message || "Could not save this folder.");
      saving.current = false;
      setBusy(false);
    }
  };
  return <DialogShell
    title={folder ? "Rename folder" : "New folder"}
    width="compact"
    initialFocusRef={nameInput}
    onRequestClose={dismiss}
    footer={<div className="flex justify-end gap-2">
      <button type="button" className="proveit-record-secondary-action" onClick={dismiss} disabled={busy}>Cancel</button>
      <button type="submit" form="desktop-folder-name-form" className="proveit-record-primary-action" disabled={busy || !name.trim()}>{busy ? "Saving…" : folder ? "Save" : "Create folder"}</button>
    </div>}
  >
    <form id="desktop-folder-name-form" onSubmit={submit}>
      <label htmlFor="desktop-folder-name" className="mb-1.5 block text-sm font-medium">Folder name</label>
      <input id="desktop-folder-name" ref={nameInput} value={name} onChange={event => setName(event.target.value)} maxLength={240} disabled={busy} className="proveit-case-editor-input" />
      {error && <p role="alert" className="mt-2 text-sm text-red-200">{error}</p>}
    </form>
  </DialogShell>;
}

export default function ProveItApp() {
  const [cases, setCases] = useState([]);
  const [loadingCases, setLoadingCases] = useState(true);
  const [caseLoadError, setCaseLoadError] = useState(false);
  const [caseSearchQuery] = useState("");
  const [caseSort, setCaseSort] = useState("updated");
  const [folderSort, setFolderSort] = useState("activity");
  const [caseFolders, setCaseFolders] = useState(() => readCaseFolders());
  const [activeFolderId, setActiveFolderId] = useState(desktopPilot ? "all" : null);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [desktopFolderEditor, setDesktopFolderEditor] = useState(null);
  const [folderNameInput, setFolderNameInput] = useState("");
  const folderNameInputRef = useRef(null);
  const [folderMenuId, setFolderMenuId] = useState(null);
  const [folderMenuPlacement, setFolderMenuPlacement] = useState("below");
  const folderMenuRef = useRef(null);
  const folderMenuTriggerRef = useRef(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed());
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [editingCase, setEditingCase] = useState(null);
  const [imageCache, setImageCache] = useState({});
  const [attachmentDiagnosticImages, setAttachmentDiagnosticImages] = useState([]);
  const [previewFile, setPreviewFile] = useState(null);
  const [viewingRecord, setViewingRecord] = useState(null);
  const [unlockedCaseIds, setUnlockedCaseIds] = useState([]);
  const [pinManagerState, setPinManagerState] = useState({ open: false, caseId: null, mode: "set" });
  const pinManagerInputRef = useRef(null);
  const [pinForm, setPinForm] = useState(EMPTY_PIN_FORM);
  const [pinModalError, setPinModalError] = useState("");
  const [lockPromptPin, setLockPromptPin] = useState("");
  const [lockPromptError, setLockPromptError] = useState("");
  const [appLockState, setAppLockState] = useState(() => readAppLockConfig());
  const [appUnlocked, setAppUnlocked] = useState(() => {
    const initialAppLockState = readAppLockConfig();
    return !initialAppLockState.enabled || (!initialAppLockState.corrupt && readAppLockSessionUnlock());
  });
  const [appUnlockPin, setAppUnlockPin] = useState("");
  const [appUnlockError, setAppUnlockError] = useState("");
  const [appLockMode, setAppLockMode] = useState("set");
  const [appLockForm, setAppLockForm] = useState(EMPTY_APP_LOCK_FORM);
  const [appLockFormError, setAppLockFormError] = useState("");
  const [appLockSaving, setAppLockSaving] = useState(false);
  const [appLockSessionUnlocked, setAppLockSessionUnlocked] = useState(() => readAppLockSessionUnlock());
  const [appLockSessionUnlockEligible, setAppLockSessionUnlockEligible] = useState(() => readAppLockSessionUnlock());

  const [showCreate, setShowCreate] = useState(false);
  const [selectedCaseId, setSelectedCaseId] = useState(() => {
    try {
      const saved = localStorage.getItem("toolstack.proveit.v1.selectedCase");
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const saved = localStorage.getItem("toolstack.proveit.v1.activeTab");
      return (saved && saved !== "tasks") ? saved : "overview";
    } catch {
      return "overview";
    }
  });
  const [recordType, setRecordType] = useState(null);
  const [recordForm, setRecordForm] = useState(EMPTY_RECORD_FORM);
  const [editingRecord, setEditingRecord] = useState(null);
  const [recordFocusField, setRecordFocusField] = useState(null);
  const [recordFocusHint, setRecordFocusHint] = useState("");
  const [recordOpenedFromIssue, setRecordOpenedFromIssue] = useState(false);
  const [recordOpenedFromSequenceManager, setRecordOpenedFromSequenceManager] = useState(null);
  const [recordIssueFeedback, setRecordIssueFeedback] = useState("");
  const [parentRecordForNewChild, setParentRecordForNewChild] = useState(null);
  const [showGptDeltaModal, setShowGptDeltaModal] = useState(false);
  const [gptDeltaText, setGptDeltaText] = useState("");
  const [gptDeltaError, setGptDeltaError] = useState("");
  const [gptDeltaPreview, setGptDeltaPreview] = useState(null);
  const [gptDeltaValidatedCase, setGptDeltaValidatedCase] = useState(null);
  const [gptDeltaApplying, setGptDeltaApplying] = useState(false);
  const [gptDeltaBackupPromptOpen, setGptDeltaBackupPromptOpen] = useState(false);
  const [lastBackupMeta, setLastBackupMeta] = useState(() => readLastBackupMeta());
  const [riskyActionGuardOpen, setRiskyActionGuardOpen] = useState(false);
  const riskyActionGuardResolverRef = useRef(null);
  const riskyActionBackupButtonRef = useRef(null);

  const [ledgerModalOpen, setLedgerModalOpen] = useState(false);
  const [ledgerForm, setLedgerForm] = useState(EMPTY_LEDGER_FORM);
  const ledgerLabelInputRef = useRef(null);
  const ledgerFormFingerprintRef = useRef("");
  const [ledgerDiscardPromptOpen, setLedgerDiscardPromptOpen] = useState(false);
  const [editingLedgerId, setEditingLedgerId] = useState(null);

  const [documentModalOpen, setDocumentModalOpen] = useState(false);
  const [documentBusy, setDocumentBusy] = useState(false);
  const documentBusyRef = useRef(false);
  const [documentForm, setDocumentForm] = useState(EMPTY_DOCUMENT_FORM);
  const documentTitleInputRef = useRef(null);
  const documentFormFingerprintRef = useRef("");
  const [documentDiscardPromptOpen, setDocumentDiscardPromptOpen] = useState(false);
  const [editingDocumentId, setEditingDocumentId] = useState(null);
  const [documentSequenceGroupMode, setDocumentSequenceGroupMode] = useState("");
  const [documentPromptCopied, setDocumentPromptCopied] = useState(false);
  const [recordPromptCopied, setRecordPromptCopied] = useState(false);
  const [documentOpenedFromSequenceManager, setDocumentOpenedFromSequenceManager] = useState(null);
  const [documentModalMode, setDocumentModalMode] = useState("document");
  const [recordAdvancedOpen, setRecordAdvancedOpen] = useState(false);
  const [appNotice, setAppNotice] = useState(null);
  const appNoticeTone = ["success", "info", "warning", "error"].includes(appNotice?.tone) ? appNotice.tone : "info";
  const [storageDiagnosticsOpen, setStorageDiagnosticsOpen] = useState(false);
  const [storageDiagnostics, setStorageDiagnostics] = useState(null);
  const [storageDiagnosticsError, setStorageDiagnosticsError] = useState("");
  const [storageDiagnosticsLoading, setStorageDiagnosticsLoading] = useState(false);
  const [attachmentInventory, setAttachmentInventory] = useState(null);
  const [attachmentInventoryError, setAttachmentInventoryError] = useState("");
  const [emptyDbWarning, setEmptyDbWarning] = useState("");
  const [exportImportOpen, setExportImportOpen] = useState(false);
  const [exportImportExpandedSection, setExportImportExpandedSection] = useState("backup");
  const [importBusy, setImportBusy] = useState(false);
  const [importSelectedFileName, setImportSelectedFileName] = useState("");
  const [importPreview, setImportPreview] = useState(null);
  const [exportImportStatus, setExportImportStatus] = useState({ tone: "info", message: "" });
  const exportImportBackupButtonRef = useRef(null);
  const importFileInputRef = useRef(null);
  const pendingImportFileRef = useRef(null);
  const importConfirmationRef = useRef(false);
  const importSelectionTokenRef = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsExpandedSection, setSettingsExpandedSection] = useState("security");
  const settingsLockButtonRef = useRef(null);
  const [rescueSnapshot, setRescueSnapshot] = useState(() => readRescueSnapshot());
  const [rescueSnapshotRecoveryIgnored, setRescueSnapshotRecoveryIgnored] = useState(false);
  const rescueSnapshotTimerRef = useRef(null);

  const showAppNotice = useCallback((tone, message) => {
    if (!message) return;
    setAppNotice({ tone, message, id: `${Date.now()}-${Math.random().toString(36).slice(2)}` });
  }, []);

  const toggleSettingsSection = (section) => {
    setSettingsExpandedSection((current) => {
      if (appLockFormError && current === "security") return "security";
      return current === section ? null : section;
    });
  };

  const toggleExportImportSection = (section) => {
    setExportImportExpandedSection((current) => {
      if (importBusy || importConfirmationRef.current || exportImportStatus.tone === "error") return "restore";
      if (current === section) return null;
      return section;
    });
  };

  const clearPendingImportPreview = ({ status } = {}) => {
    importSelectionTokenRef.current += 1;
    pendingImportFileRef.current = null;
    setImportPreview(null);
    setImportSelectedFileName("");
    if (importFileInputRef.current) importFileInputRef.current.value = "";
    if (status) setExportImportStatus(status);
  };

  const requestExportImportClose = () => {
    if (importBusy || importConfirmationRef.current) {
      setExportImportExpandedSection("restore");
      setExportImportStatus({ tone: "warning", message: "Import confirmation is in progress. Wait for it to finish before closing this dialog." });
      return;
    }
    clearPendingImportPreview();
    setExportImportOpen(false);
  };

  const setSidebarCollapsedPreference = (collapsed) => {
    setSidebarCollapsed(collapsed);
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(collapsed));
    } catch {
      // The layout still works for this session when localStorage is unavailable.
    }
  };

  const navigateDashboard = (folderId = desktopPilot ? "all" : null) => {
    setSelectedCaseId(null);
    setActiveFolderId(folderId);
    setMobileSidebarOpen(false);
  };

  const showFileSizeWarnings = (files) => {
    const warnings = Array.from(files || []).map(getFileSizeWarning).filter(Boolean);
    if (warnings.length > 0) {
      showAppNotice("warning", warnings[0]);
    }
  };

  const refreshBackupMeta = () => {
    const meta = readLastBackupMeta();
    setLastBackupMeta(meta);
    return meta;
  };

  const refreshRescueSnapshot = useCallback(() => {
    const rescue = readRescueSnapshot();
    setRescueSnapshot(rescue);
    return rescue;
  }, []);

  const refreshAppLockState = () => {
    const nextState = readAppLockConfig();
    setAppLockState(nextState);
    return nextState;
  };

  const resetAppLockForm = () => {
    setAppLockForm(EMPTY_APP_LOCK_FORM);
    setAppLockFormError("");
    setAppLockSaving(false);
  };

  const handleUnlockApp = async (event) => {
    event.preventDefault();
    const pin = sanitizeAppPinInput(appUnlockPin);
    if (!isValidAppPin(pin)) {
      setAppUnlockError("Enter your 4 to 8 digit app PIN.");
      return;
    }

    try {
      const latestState = refreshAppLockState();
      if (!latestState.enabled || latestState.corrupt) {
        setAppUnlockError("App lock settings are unavailable.");
        return;
      }
      const verified = await verifyAppPin(pin, latestState.config);
      if (!verified) {
        setAppUnlockError("Wrong PIN. Check the digits and try again.");
        return;
      }
      setAppUnlocked(true);
      setAppLockSessionUnlockEligible(true);
      setAppUnlockPin("");
      setAppUnlockError("");
    } catch (error) {
      console.error("App unlock failed", error);
      setAppUnlockError("Could not verify the app PIN.");
    }
  };

  const lockApp = () => {
    writeAppLockSessionUnlock(false);
    setAppUnlocked(false);
    setAppLockSessionUnlocked(false);
    setAppLockSessionUnlockEligible(false);
    setAppUnlockPin("");
    setAppUnlockError("");
    setExportImportOpen(false);
    setSettingsOpen(false);
    setStorageDiagnosticsOpen(false);
    setSelectedCaseId(null);
  };

  const handleSaveAppLock = async () => {
    const currentPin = sanitizeAppPinInput(appLockForm.currentPin);
    const newPin = sanitizeAppPinInput(appLockForm.newPin);
    const confirmPin = sanitizeAppPinInput(appLockForm.confirmPin);
    const latestState = refreshAppLockState();
    const effectiveMode = latestState.enabled ? appLockMode : "set";

    setAppLockSaving(true);
    setAppLockFormError("");

    try {
      if (effectiveMode === "set") {
        if (!isValidAppPin(newPin)) {
          setAppLockFormError("PIN must be numeric and 4 to 8 digits.");
          return;
        }
        if (newPin !== confirmPin) {
          setAppLockFormError("PIN confirmation does not match.");
          return;
        }
        const config = await createAppLockConfig(newPin, latestState.config);
        writeAppLockConfig(config);
        setAppLockState({ enabled: true, corrupt: false, config });
        setAppUnlocked(true);
        resetAppLockForm();
        showAppNotice("success", "App Lock enabled.");
        return;
      }

      if (effectiveMode === "change") {
        if (!latestState.enabled || latestState.corrupt) {
          setAppLockFormError("App Lock is not available to change.");
          return;
        }
        if (!(await verifyAppPin(currentPin, latestState.config))) {
          setAppLockFormError("Current PIN is incorrect.");
          return;
        }
        if (!isValidAppPin(newPin)) {
          setAppLockFormError("New PIN must be numeric and 4 to 8 digits.");
          return;
        }
        if (newPin !== confirmPin) {
          setAppLockFormError("New PIN confirmation does not match.");
          return;
        }
        const config = await createAppLockConfig(newPin, latestState.config);
        writeAppLockConfig(config);
        setAppLockState({ enabled: true, corrupt: false, config });
        setAppUnlocked(true);
        resetAppLockForm();
        showAppNotice("success", "App Lock PIN changed.");
        return;
      }

      if (effectiveMode === "disable") {
        if (!latestState.enabled || latestState.corrupt) {
          setAppLockFormError("App Lock is not available to disable.");
          return;
        }
        if (!(await verifyAppPin(currentPin, latestState.config))) {
          setAppLockFormError("Current PIN is incorrect.");
          return;
        }
        if (!appLockForm.confirmDisable) {
          setAppLockFormError("Confirm that you want to disable App Lock.");
          return;
        }
        const config = createDisabledAppLockConfig(latestState.config);
        writeAppLockConfig(config);
        writeAppLockSessionUnlock(false);
        setAppLockState({ enabled: false, corrupt: false, config });
        setAppUnlocked(true);
        setAppLockSessionUnlocked(false);
        setAppLockSessionUnlockEligible(false);
        resetAppLockForm();
        setAppLockMode("set");
        showAppNotice("warning", "App Lock disabled.");
      }
    } catch (error) {
      console.error("Could not save App Lock settings", error);
      setAppLockFormError(error.message || "Could not save App Lock settings.");
    } finally {
      setAppLockSaving(false);
    }
  };

  const resetCorruptAppLock = () => {
    const confirmed = window.confirm("Reset corrupted App Lock settings? This does not delete cases or attachments.");
    if (!confirmed) return;
    const config = createDisabledAppLockConfig();
    try {
      writeAppLockConfig(config);
      writeAppLockSessionUnlock(false);
      setAppLockState({ enabled: false, corrupt: false, config });
      setAppUnlocked(true);
      setAppLockSessionUnlocked(false);
      setAppLockSessionUnlockEligible(false);
      setAppUnlockPin("");
      setAppUnlockError("");
      resetAppLockForm();
      showAppNotice("warning", "Corrupted App Lock settings were reset. Case data was not deleted.");
    } catch (error) {
      console.error("Could not reset App Lock settings", error);
      showAppNotice("error", "Could not reset App Lock settings.");
    }
  };

  const handleAppLockSessionUnlockToggle = (enabled) => {
    writeAppLockSessionUnlock(enabled);
    setAppLockSessionUnlocked(enabled);
  };

  const handleAutoLockChange = (value) => {
    const latestState = refreshAppLockState();
    if (!latestState.config || latestState.corrupt) return;

    const config = {
      ...latestState.config,
      autoLockMinutes: normalizeAppAutoLockMinutes(value === "off" ? null : Number(value)),
      updatedAt: new Date().toISOString(),
    };

    try {
      writeAppLockConfig(config);
      setAppLockState({ enabled: config.enabled === true, corrupt: false, config });
    } catch (error) {
      console.error("Could not save Auto-Lock setting", error);
      showAppNotice("error", "Could not save Auto-Lock setting.");
    }
  };

  const closeRiskyActionGuard = (shouldContinue) => {
    setRiskyActionGuardOpen(false);
    const resolve = riskyActionGuardResolverRef.current;
    riskyActionGuardResolverRef.current = null;
    if (resolve) resolve(shouldContinue);
  };

  const requireRecentFullBackup = () => {
    if (hasRecentFullBackupMeta(refreshBackupMeta())) return Promise.resolve(true);

    return new Promise((resolve) => {
      riskyActionGuardResolverRef.current = resolve;
      setRiskyActionGuardOpen(true);
    });
  };

  const handleRiskyActionDownloadBackup = async () => {
    const backupCreated = await handleFullBackup();
    if (backupCreated) {
      closeRiskyActionGuard(true);
    }
  };

  const handleStorageDiagnostics = async () => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    setStorageDiagnosticsOpen(true);
    refreshRescueSnapshot();
    refreshBackupMeta();
    setStorageDiagnosticsLoading(true);
    setStorageDiagnosticsError("");
    setAttachmentInventory(null);
    setAttachmentInventoryError("");
    try {
      const [diagnostics, inventory] = await Promise.all([
        getStorageDiagnostics({ includeBrowserInfo: true }),
        readAttachmentInventory().then(value => ({ value }), () => ({ error: "Could not scan saved attachment references. Refresh to try again." })),
      ]);
      setAttachmentInventory(inventory.value || null);
      setAttachmentInventoryError(inventory.error || "");
      setStorageDiagnostics({
        ...diagnostics,
        ...(inventory.value ? { attachmentInventory: inventory.value.summary } : {}),
      });
    } catch (error) {
      console.error("Storage diagnostics failed", error);
      setStorageDiagnostics(null);
      setStorageDiagnosticsError(error.message || "Could not read storage diagnostics.");
    } finally {
      setStorageDiagnosticsLoading(false);
    }
  };

  const copyStorageDiagnostics = async () => {
    try {
      const diagnostics = buildShareableStorageDiagnostics(
        storageDiagnostics || { error: storageDiagnosticsError || "Diagnostics unavailable" },
        readLastBackupMeta()
      );
      await navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2));
      showAppNotice("success", "Storage Diagnostics copied.");
    } catch (error) {
      showAppNotice("error", error.message || "Could not copy Storage Diagnostics.");
    }
  };

  const requestStoragePersistence = async () => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    try {
      if (typeof navigator.storage?.persist !== "function") throw new Error("This browser does not support persistent-storage requests.");
      const granted = await navigator.storage.persist();
      showAppNotice(granted ? "success" : "warning", granted
        ? "Browser granted persistent storage. External backups are still required."
        : "Browser did not grant persistent storage. Continue keeping external backups.");
      await handleStorageDiagnostics();
    } catch (error) {
      showAppNotice("error", error.message || "Could not request persistent storage.");
    }
  };

  useEffect(() => {
    if (!appNotice) return;
    const timeout = window.setTimeout(() => setAppNotice(null), appNotice.tone === "error" ? 8000 : 6000);
    return () => window.clearTimeout(timeout);
  }, [appNotice]);

  useEffect(() => {
    const autoLockMinutes = normalizeAppAutoLockMinutes(appLockState.config?.autoLockMinutes);
    const autoLockEnabled = appLockState.enabled && !appLockState.corrupt && appUnlocked && autoLockMinutes;
    if (!autoLockEnabled) return undefined;

    let timeoutId = null;
    const lockAfterInactivity = () => {
      writeAppLockSessionUnlock(false);
      setAppUnlocked(false);
      setAppLockSessionUnlocked(false);
      setAppLockSessionUnlockEligible(false);
      setAppUnlockPin("");
      setAppUnlockError("");
      setExportImportOpen(false);
      setSettingsOpen(false);
      setStorageDiagnosticsOpen(false);
      setSelectedCaseId(null);
      showAppNotice("warning", "ProveIt auto-locked after inactivity.");
    };
    const resetAutoLockTimer = () => {
      if (timeoutId) window.clearTimeout(timeoutId);
      timeoutId = window.setTimeout(lockAfterInactivity, autoLockMinutes * 60 * 1000);
    };
    const activityEvents = ["mousemove", "keydown", "click", "touchstart"];

    resetAutoLockTimer();
    activityEvents.forEach((eventName) => {
      window.addEventListener(eventName, resetAutoLockTimer, { passive: true });
    });

    return () => {
      if (timeoutId) window.clearTimeout(timeoutId);
      activityEvents.forEach((eventName) => {
        window.removeEventListener(eventName, resetAutoLockTimer);
      });
    };
  }, [appLockState, appUnlocked, showAppNotice]);

  useEffect(() => {
    let cancelled = false;

    async function checkEmptyStorage() {
      try {
        const diagnostics = await getStorageDiagnostics();
        if (!cancelled) {
          setStorageDiagnostics(diagnostics);
          refreshRescueSnapshot();
          if (diagnostics.recordCounts?.cases === 0) {
            setEmptyDbWarning(EMPTY_DB_WARNING_MESSAGE);
          }
        }
      } catch (error) {
        console.error("Startup storage diagnostics failed", error);
      }
    }

    checkEmptyStorage();
    return () => {
      cancelled = true;
    };
  }, [refreshRescueSnapshot]);

  const handleFullBackup = async () => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    try {
      const capturesForBackup = quickCapturesRef.current;
      const snapshot = await readBackupSnapshot({ quickCaptures: capturesForBackup });
      const allCases = snapshot.cases;
      const blockReason = getFullBackupBlockReason(allCases, readRescueSnapshot());
      if (blockReason) {
        showAppNotice("error", blockReason);
        return false;
      }
      const foldersForBackup = readCaseFolders();
      const payload = await buildFullBackupAllPayload({
        cases: allCases,
        quickCaptures: capturesForBackup,
        folders: foldersForBackup,
        sequenceGroupMeta: readSequenceGroupMetaStore(),
        selectedCaseId,
        activeTab,
      }, { getImageById: snapshot.getImageById });

      downloadJson(
        payload,
        `proveit-full-backup-all${payload.binaryData.complete ? "" : "-partial"}-${new Date()
          .toISOString()
          .slice(0, 10)}.json`
      );
      await updateRescueSnapshot({
        cases: await getAllCases(),
        folders: readCaseFolders(),
        quickCaptures: quickCapturesRef.current,
      });

      const backupTimestamp = new Date().toISOString();
      const backupMeta = {
        exportType: "FULL_BACKUP_ALL",
        timestamp: backupTimestamp,
        complete: payload.binaryData.complete,
        binaryData: payload.binaryData,
        downloadInitiated: true,
        caseCount: allCases.length,
        quickCaptureCount: capturesForBackup.length,
        folderCount: foldersForBackup.length,
      };
      try {
        if (payload.binaryData.complete) {
          localStorage.setItem(LAST_FULL_BACKUP_ALL_AT_KEY, backupTimestamp);
        } else {
          localStorage.removeItem(LAST_FULL_BACKUP_ALL_AT_KEY);
        }
        localStorage.setItem(LAST_BACKUP_META_KEY, JSON.stringify(backupMeta));
      } catch {
        // If localStorage is unavailable, keep the timestamp in state for this session only.
      }
      setLastBackupMeta(backupMeta);
      refreshRescueSnapshot();
      if (!payload.binaryData.complete) {
        showAppNotice("warning", getPartialBackupMessage(payload.binaryData));
      }
      return payload.binaryData.complete;
    } catch (err) {
      console.error("FULL BACKUP failed", err);
      showAppNotice("error", "Full backup failed.");
      alert("Full backup failed");
      return false;
    }
  };

  const handleUpdateCase = async (updatedCase, options = {}) => {
    if (desktopPilot) { showAppNotice("warning", "Use the supported generated case and record editors to save changes."); return false; }
    try {
      const sequenceGroupMeta = options.sequenceGroupMeta || getSequenceGroupMetaForCase(updatedCase.id, readSequenceGroupMetaStore());
      const issueResult = normalizeCaseIssues(updatedCase, {
        sequenceGroupMeta,
      });
      if (issueResult.conflicts.length) throw new Error(`Issue validation failed: ${issueResult.conflicts.map((item) => item.code).join(", ")}`);
      const canonicalCase = issueResult.caseData;
      await saveCase(canonicalCase, {
        allowIntelligenceLibraryWrite: options.allowIntelligenceLibraryWrite === true,
      });
      setCases((prev) => prev.map((c) => (c.id === canonicalCase.id ? canonicalCase : c)));
      return true;
    } catch (error) {
      console.error("Failed to update case", error);
      showAppNotice("error", error.message || "Could not save case changes.");
      return false;
    }
  };

  const resetPinModalState = () => {
    setPinForm(EMPTY_PIN_FORM);
    setPinModalError("");
  };

  const closePinManager = () => {
    setPinManagerState({ open: false, caseId: null, mode: "set" });
    resetPinModalState();
  };

  const openPinManager = (caseItem, mode = null) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    if (!caseItem) return;
    setPinManagerState({
      open: true,
      caseId: caseItem.id,
      mode: mode || (isCasePinLocked(caseItem) ? "change" : "set"),
    });
    resetPinModalState();
  };

  const closeLockPrompt = () => {
    setLockPromptPin("");
    setLockPromptError("");
    setSelectedCaseId(null);
  };

  const unlockCaseWithPin = (caseItem, pin) => {
    if (!caseItem || !isCasePinLocked(caseItem)) return false;
    if (String(caseItem.privacyLock.pin) !== String(pin)) return false;

    setUnlockedCaseIds((prev) => (prev.includes(caseItem.id) ? prev : [...prev, caseItem.id]));
    setLockPromptPin("");
    setLockPromptError("");
    return true;
  };

  const handleUnlockSelectedCase = (event) => {
    event.preventDefault();
    if (!selectedCase || !selectedCaseLocked) return;

    const candidatePin = sanitizePinInput(lockPromptPin);
    if (!candidatePin) {
      setLockPromptError("Enter the case PIN to continue.");
      return;
    }

    if (!unlockCaseWithPin(selectedCase, candidatePin)) {
      setLockPromptError("Wrong PIN. Check the digits and try again.");
    }
  };

  const handleSavePinFlow = async () => {
    if (!pinManagerCase) return;

    if (pinManagerState.mode === "set") {
      const newPin = sanitizePinInput(pinForm.newPin);
      const confirmPin = sanitizePinInput(pinForm.confirmPin);

      if (!isValidCasePin(newPin)) {
        setPinModalError("PIN must be numeric and 4 to 6 digits.");
        return;
      }

      if (newPin !== confirmPin) {
        setPinModalError("PIN confirmation does not match.");
        return;
      }

      const updatedCase = {
        ...pinManagerCase,
        privacyLock: {
          pin: newPin,
          enabledAt: pinManagerCase.privacyLock?.enabledAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      };

      const saved = await handleUpdateCase(updatedCase);
      if (!saved) {
        setPinModalError("Could not save the new PIN.");
        return;
      }
      setUnlockedCaseIds((prev) => (prev.includes(updatedCase.id) ? prev : [...prev, updatedCase.id]));
      closePinManager();
      return;
    }

    if (pinManagerState.mode === "change") {
      const currentPin = sanitizePinInput(pinForm.currentPin);
      const newPin = sanitizePinInput(pinForm.newPin);
      const confirmPin = sanitizePinInput(pinForm.confirmPin);

      if (currentPin !== pinManagerCase?.privacyLock?.pin) {
        setPinModalError("Current PIN is incorrect.");
        return;
      }

      if (!isValidCasePin(newPin)) {
        setPinModalError("New PIN must be numeric and 4 to 6 digits.");
        return;
      }

      if (newPin !== confirmPin) {
        setPinModalError("New PIN confirmation does not match.");
        return;
      }

      const updatedCase = {
        ...pinManagerCase,
        privacyLock: {
          pin: newPin,
          enabledAt: pinManagerCase.privacyLock?.enabledAt || new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      };

      const saved = await handleUpdateCase(updatedCase);
      if (!saved) {
        setPinModalError("Could not save the new PIN.");
        return;
      }
      setUnlockedCaseIds((prev) => (prev.includes(updatedCase.id) ? prev : [...prev, updatedCase.id]));
      closePinManager();
      return;
    }

    if (pinManagerState.mode === "remove") {
      const currentPin = sanitizePinInput(pinForm.currentPin);

      if (currentPin !== pinManagerCase?.privacyLock?.pin) {
        setPinModalError("Current PIN is incorrect.");
        return;
      }

      if (!pinForm.confirmRemoval) {
        setPinModalError("Confirm PIN removal to continue.");
        return;
      }

      const updatedCase = {
        ...pinManagerCase,
        privacyLock: null,
        updatedAt: new Date().toISOString(),
      };

      const saved = await handleUpdateCase(updatedCase);
      if (!saved) {
        setPinModalError("Could not remove the PIN.");
        return;
      }
      setUnlockedCaseIds((prev) => prev.filter((id) => id !== updatedCase.id));
      closePinManager();
    }
  };

  const reconcileUnlockedCaseIds = (nextCases, previousCases = cases) => {
    const previousLockByCaseId = new Map(
      (previousCases || []).map((caseItem) => [caseItem.id, caseItem?.privacyLock?.pin || ""])
    );

    setUnlockedCaseIds((prev) =>
      prev.filter((caseId) => {
        const nextCase = (nextCases || []).find((caseItem) => caseItem.id === caseId);
        if (!nextCase) return false;

        const previousPin = previousLockByCaseId.get(caseId) || "";
        const nextPin = nextCase?.privacyLock?.pin || "";

        if (!nextPin) return false;
        if (previousPin !== nextPin) return false;
        return true;
      })
    );
  };

  const resetGptDeltaModal = () => {
    setShowGptDeltaModal(false);
    setGptDeltaText("");
    setGptDeltaError("");
    setGptDeltaPreview(null);
    setGptDeltaValidatedCase(null);
    setGptDeltaApplying(false);
    setGptDeltaBackupPromptOpen(false);
  };

  const openGptDeltaModal = () => {
    if (desktopLive && !selectedCaseLocked) { setShowGptDeltaModal(true); return; }
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    setGptDeltaText("");
    setGptDeltaError("");
    setGptDeltaPreview(null);
    setGptDeltaValidatedCase(null);
    setGptDeltaApplying(false);
    setGptDeltaBackupPromptOpen(false);
    setShowGptDeltaModal(true);
  };

  const handleGptDeltaTextChange = (event) => {
    setGptDeltaText(event.target.value);
    setGptDeltaError("");
    setGptDeltaPreview(null);
    setGptDeltaValidatedCase(null);
    setGptDeltaBackupPromptOpen(false);
  };

  const handleValidateGptDelta = () => {
    setGptDeltaError("");
    setGptDeltaPreview(null);
    setGptDeltaValidatedCase(null);
    setGptDeltaBackupPromptOpen(false);

    if (!selectedCase) {
      setGptDeltaError("Select a case before applying a GPT update.");
      return;
    }

    let payload;
    try {
      payload = JSON.parse(gptDeltaText);
    } catch {
      setGptDeltaError("Invalid JSON.");
      return;
    }

    const payloadForValidation = prepareGptDeltaPayloadForSelectedCase(payload, selectedCase.id);
    const result = ingestGptDelta(selectedCase, payloadForValidation);
    if (!result.ok) {
      setGptDeltaError(result.reason || "GPT update validation failed.");
      return;
    }

    setGptDeltaValidatedCase(result.case);
    setGptDeltaPreview(buildGptDeltaPreview(payloadForValidation, selectedCase, result.case, result));
  };

  const applyValidatedGptDelta = async () => {
    try {
      await createEmergencyBackupFromDb("gptDelta:before-apply", { caseId: gptDeltaValidatedCase?.id || "" });
      await saveCase(gptDeltaValidatedCase, { operation: "gptDelta:apply" });
      setCases((prev) => prev.map((c) => (c.id === gptDeltaValidatedCase.id ? gptDeltaValidatedCase : c)));
      resetGptDeltaModal();
    } catch (error) {
      console.error("Failed to apply GPT update", error);
      setGptDeltaError(error.message || "Failed to apply GPT update.");
      setGptDeltaApplying(false);
    }
  };

  const handleApplyGptDelta = async () => {
    if (!gptDeltaValidatedCase) return;

    setGptDeltaError("");

    if (!(await requireRecentFullBackup())) {
      return;
    }

    setGptDeltaApplying(true);
    await applyValidatedGptDelta();
  };

  const handleCreateBackupThenApplyGptDelta = async () => {
    if (!gptDeltaValidatedCase) return;

    setGptDeltaBackupPromptOpen(false);
    setGptDeltaApplying(true);
    const backupCreated = await handleFullBackup();
    if (!backupCreated) {
      setGptDeltaError("Create a full backup before applying this GPT delta.");
      setGptDeltaApplying(false);
      return;
    }

    await applyValidatedGptDelta();
  };

  const handleApplyGptDeltaWithoutBackup = async () => {
    if (!gptDeltaValidatedCase) return;

    setGptDeltaBackupPromptOpen(false);
    setGptDeltaApplying(true);
    await applyValidatedGptDelta();
  };

  const handleCancelGptDeltaBackupPrompt = () => {
    setGptDeltaBackupPromptOpen(false);
    setGptDeltaApplying(false);
  };


  const openLedgerModal = (preset = {}, ledgerId = null) => {
    if (desktopReadOnly && !ledgerId) { showAppNotice("warning", "Read-only encrypted workspace."); return; }
    if (desktopLive && (preset.sourceTrackingRecordId || (ledgerId && !(selectedCase?.ledger || []).some(entry => entry.id === ledgerId)))) {
      showAppNotice("warning", "Payments generated from tracking records are read-only."); return;
    }
    const existingGroups = Array.from(new Set((selectedCase?.ledger || [])
      .map(item => item.batchLabel)
      .filter(label => label && label.trim() !== "")));

    const defaultGroups = {
      rent: "Rent",
      utility: "Utilities",
      furniture: "Furniture",
      installment: "Installments",
      repair: "Repairs",
      legal: "Legal",
      deposit: "Deposit"
    };

    let batchLabel = preset.batchLabel || "";
    if (preset.category && !batchLabel && !(desktopLive && ledgerId)) {
      batchLabel = lastUsedGroupByType[preset.category] || defaultGroups[preset.category] || "";
    }

    let groupMode = "none";
    if (batchLabel) {
      if (existingGroups.includes(batchLabel)) {
        groupMode = batchLabel;
      } else {
        groupMode = "__new__";
      }
    }

    const nextLedgerForm = {
      ...EMPTY_LEDGER_FORM,
      ...preset,
      linkedPartyIds: Array.isArray(preset.linkedPartyIds) ? preset.linkedPartyIds : [],
      batchLabel,
      groupMode
    };
    ledgerFormFingerprintRef.current = JSON.stringify(nextLedgerForm);
    setLedgerDiscardPromptOpen(false);
    setLedgerForm(nextLedgerForm);
    setEditingLedgerId(ledgerId);
    setLedgerModalOpen(true);
  };

  const duplicateLedgerEntry = (entry) => {
    if (!entry) return;

    const duplicated = {
      ...entry,
      id: "",
      label: entry.label ? `${entry.label} (Copy)` : "Copied Entry",
      edited: false,
      createdAt: "",
      updatedAt: "",
    };

    setEditingLedgerId(null);
    const nextLedgerForm = {
      ...EMPTY_LEDGER_FORM,
      ...duplicated,
      linkedPartyIds: Array.isArray(duplicated.linkedPartyIds) ? duplicated.linkedPartyIds : [],
    };
    ledgerFormFingerprintRef.current = JSON.stringify(nextLedgerForm);
    setLedgerDiscardPromptOpen(false);
    setLedgerForm(nextLedgerForm);
    setLedgerModalOpen(true);
  };

  async function saveTrackingRecordTable(documentId, tableText) {
    if (desktopLive) { showAppNotice("warning", "Tracking records are review-only in this desktop release."); return false; }
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    if (!selectedCaseId || !documentId) return false;

    const currentCase = cases.find((caseItem) => caseItem.id === selectedCaseId);
    const existingDocument = currentCase?.documents?.find((document) => document.id === documentId);
    if (!currentCase || !existingDocument) return false;

    const updatedDocument = replaceTrackingRecordTableText(existingDocument, tableText);
    const updatedCase = upsertDocumentEntryInCase(currentCase, updatedDocument, documentId);

    try {
      await saveCase(updatedCase, { operation: "updateTrackingRecordTable" });
      setCases((previousCases) => previousCases.map((caseItem) => (
        caseItem.id === updatedCase.id ? updatedCase : caseItem
      )));
      return true;
    } catch (error) {
      console.error("Failed to save tracking record table", error);
      showAppNotice("error", error.message || "Could not save this tracking record table.");
      return false;
    }
  }
  async function deleteDocumentEntry(entryId) {
    if (desktopPilot) { showAppNotice("warning", "Document deletion is not enabled in the encrypted desktop."); return false; }
    if (!selectedCaseId || !entryId) return;

    const confirmed = window.confirm("Delete this document?");
    if (!confirmed) return;

    const targetCase = cases.find(c => c.id === selectedCaseId);
    if (!targetCase) return;

    const updatedCase = deleteDocumentEntryFromCase(targetCase, entryId);
    try {
      await saveCase(updatedCase, {
        operation: "deleteDocumentEntry",
        allowSuspiciousOverwrite: true,
      });
      setCases(prev => prev.map(c => (c.id === updatedCase.id ? updatedCase : c)));
    } catch (error) {
      console.error("Failed to delete document entry", error);
      showAppNotice("error", error.message || "Could not delete this document.");
    }
  }

  async function deleteLedgerEntry(entryId) {
    if (!selectedCaseId || !entryId) return;

    const confirmed = window.confirm("Delete this ledger entry?");
    if (!confirmed) return;

    const targetCase = cases.find(c => c.id === selectedCaseId);
    if (!targetCase) return;

    const updatedCase = deleteLedgerEntryFromCase(targetCase, entryId);
    try {
      await saveCase(updatedCase, {
        operation: "deleteLedgerEntry",
        allowSuspiciousOverwrite: true,
      });
      setCases(prev => prev.map(c => (c.id === updatedCase.id ? updatedCase : c)));
    } catch (error) {
      console.error("Failed to delete ledger entry", error);
      showAppNotice("error", error.message || "Could not delete this ledger entry.");
    }
  }

  async function saveParty(partyInput, editingPartyId = null) {
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    if (!selectedCaseId || !partyInput) return false;

    const targetCase = cases.find(c => c.id === selectedCaseId);
    if (!targetCase) return false;

    let updatedCase = desktopPilot ? null : upsertPartyInCase(targetCase, partyInput, editingPartyId);
    try {
      if (desktopPilot) updatedCase = await savePilotRecord({caseId:targetCase.id,baseRevision:targetCase.revision,recordType:"parties",recordId:editingPartyId,input:partyInput});
      else await saveCase(updatedCase, {
        operation: editingPartyId ? "updateParty" : "createParty",
      });
      setCases(prev => prev.map(c => (c.id === updatedCase.id ? updatedCase : c)));
      if (desktopLive) showAppNotice("success", `Party saved to encrypted workspace · case revision ${updatedCase.revision}`);
      return true;
    } catch (error) {
      console.error("Failed to save party", error);
      showAppNotice("error", error.message || "Could not save this party.");
      return false;
    }
  }

  async function deleteParty(partyId) {
    if (desktopPilot) { showAppNotice("warning", "Deletion is disabled in this desktop test."); return false; }
    if (!selectedCaseId || !partyId) return false;

    const targetCase = cases.find(c => c.id === selectedCaseId);
    if (!targetCase) return false;

    try {
      const updatedCase = deletePartyFromCase(targetCase, partyId);
      await saveCase(updatedCase, {
        operation: "deleteParty",
        allowSuspiciousOverwrite: true,
      });
      setCases(prev => prev.map(c => (c.id === updatedCase.id ? updatedCase : c)));
      return true;
    } catch (error) {
      console.error("Failed to delete party", error);
      if (error?.code === "PARTY_OWNERSHIP_DEPENDENCY") {
        const issueLabels = (error.dependencies?.issues || []).map((issue) => issue.reference ? `${issue.reference} — ${issue.name || "Untitled Issue"}` : issue.name || "Untitled Issue");
        const strategyLabels = (error.dependencies?.strategy || []).map((strategy) => strategy.title || "Untitled Strategy");
        const blockers = [...issueLabels, ...strategyLabels];
        showAppNotice("error", `Cannot delete this Party while it is an owner of ${blockers.join(", ")}. Change or clear ownership explicitly before deleting the Party.`);
        return false;
      }
      showAppNotice("error", error.message || "Could not delete this party.");
      return false;
    }
  }

  const openDocumentModal = (preset = {}, documentId = null, mode = "document", options = {}) => {
    if (desktopLive && (mode === "record" || hasTrackingRecordMarker(preset.textContent || ""))) { showAppNotice("warning", "Tracking records are review-only in this desktop release."); return; }
    if (desktopLive && !documentId && (preset.sequenceGroup || preset.sequenceGroupId)) { showAppNotice("warning", "Create documents from the Documents tab. Issue assignment is not enabled yet."); return; }
    if (desktopReadOnly && !documentId) { showAppNotice("warning", "Read-only encrypted workspace."); return; }
    const nextForm = {
      ...EMPTY_DOCUMENT_FORM,
      ...preset,
      linkedPartyIds: Array.isArray(preset.linkedPartyIds) ? preset.linkedPartyIds : [],
    };
    if (mode === "record") {
      if (!hasTrackingRecordMarker(nextForm.textContent)) {
        nextForm.textContent = buildTrackingRecordText({
          metaType: getRecordMetaType(getRecordFormType(nextForm)),
          purpose: getRecordFormPurpose(nextForm),
          summary: nextForm.summary || "",
        });
      }
      const recordType = getRecordFormType(nextForm);
      const purpose = getRecordFormPurpose(nextForm);
      const summary = getRecordSummaryText(nextForm);
      nextForm.category = recordType;
      nextForm.source = purpose;
      nextForm.summary = summary;
      nextForm.textContent = buildTrackingRecordText({
        metaType: getRecordMetaType(recordType),
        purpose,
        period: getRecordPeriodText(nextForm),
        status: getRecordStatusText(nextForm),
        tableText: getRecordTableText(nextForm),
        summary,
        fileLinks: getRecordFileLinksText(nextForm),
        notes: getRecordNotesText(nextForm),
      });
    }
    setRecordAdvancedOpen(false);
    documentFormFingerprintRef.current = JSON.stringify(nextForm);
    setDocumentDiscardPromptOpen(false);
    setDocumentForm(nextForm);
    setEditingDocumentId(documentId);
    setDocumentModalMode(mode);
    setDocumentOpenedFromSequenceManager(options.fromSequenceManager || null);
    setDocumentModalOpen(true);
  };

  const closeDocumentModal = (options = {}) => {
    if (desktopPilot) void discardPilotAttachments().catch(() => {});
    if (!options.skipSequenceManagerRestore && documentOpenedFromSequenceManager?.onCancel) {
      documentOpenedFromSequenceManager.onCancel();
    }
    setDocumentModalOpen(false);
    setDocumentForm(EMPTY_DOCUMENT_FORM);
    setEditingDocumentId(null);
    setDocumentSequenceGroupMode("");
    setDocumentPromptCopied(false);
    setRecordPromptCopied(false);
    setDocumentOpenedFromSequenceManager(null);
    setDocumentModalMode("document");
    setRecordAdvancedOpen(false);
    setDocumentDiscardPromptOpen(false);
  };

  const requestCloseDocumentModal = () => {
    if (documentBusyRef.current) return;
    if (documentFormFingerprintRef.current !== JSON.stringify(documentForm)) {
      setDocumentDiscardPromptOpen(true);
      return;
    }
    closeDocumentModal();
  };

  const updateRecordDocumentForm = (patch) => {
    setDocumentForm((prev) => {
      const next = { ...prev, ...patch };
      const recordType = patch.recordType || getRecordFormType(next);
      const purpose = patch.purpose ?? getRecordFormPurpose(next);
      const period = patch.period ?? getRecordPeriodText(next);
      const status = patch.status ?? getRecordStatusText(next);
      const tableText = patch.tableText ?? getRecordTableText(next);
      const summary = patch.summary ?? getRecordSummaryText(next);
      const fileLinks = patch.fileLinks ?? getRecordFileLinksText(next);
      const notes = patch.notes ?? getRecordNotesText(next);
      return {
        ...next,
        category: recordType,
        source: purpose,
        summary,
        textContent: buildTrackingRecordText({
          metaType: getRecordMetaType(recordType),
          purpose,
          period,
          status,
          tableText,
          summary,
          fileLinks,
          notes,
        }),
      };
    });
  };

  const ensureRecordDocumentForm = (form = {}) => {
    if (hasTrackingRecordMarker(form.textContent)) return form;

    console.warn("Repairing tracking record textContent before save", {
      operation: "saveRecord",
      documentId: form.id || editingDocumentId || "",
      title: form.title || "",
      stack: new Error().stack,
    });

    return {
      ...form,
      textContent: buildTrackingRecordText({
        metaType: getRecordMetaType(getRecordFormType(form)),
        purpose: getRecordFormPurpose(form),
        period: getRecordPeriodText(form),
        status: getRecordStatusText(form),
        tableText: getRecordTableText(form),
        summary: getRecordSummaryText(form),
        fileLinks: getRecordFileLinksText(form),
        notes: getRecordNotesText(form),
      }),
    };
  };

  const copyDocumentGptPrompt = async () => {
    try {
      await navigator.clipboard.writeText(DOCUMENT_GPT_SUMMARY_PROMPT);
      setDocumentPromptCopied(true);
      window.setTimeout(() => setDocumentPromptCopied(false), 1800);
    } catch (error) {
      console.error("Failed to copy GPT prompt", error);
      showAppNotice("error", "Could not copy the document GPT prompt.");
    }
  };

  const copyRecordGptPrompt = async () => {
    try {
      await navigator.clipboard.writeText(RECORD_GPT_PROMPT);
      setRecordPromptCopied(true);
      window.setTimeout(() => setRecordPromptCopied(false), 1800);
    } catch (error) {
      console.error("Failed to copy record prompt", error);
      showAppNotice("error", "Could not copy the record GPT prompt.");
    }
  };

  const saveDocumentEntry = async () => {
    if (documentBusyRef.current) return;
    if (desktopLive && documentModalMode === "record") { showAppNotice("warning", "Tracking records are review-only in this desktop release."); return; }
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    if (!selectedCaseId || !documentForm.title.trim()) return;

    const currentCase = cases.find(c => c.id === selectedCaseId);
    if (!currentCase) return;

    const documentInput = documentModalMode === "record"
      ? ensureRecordDocumentForm(documentForm)
      : documentForm;
    let updatedCase = desktopPilot ? null : upsertDocumentEntryInCase(currentCase, documentInput, editingDocumentId);
    const newImageIds = desktopPilot ? [] : getNewImageIdsForCaseUpdate(currentCase, updatedCase);
    if (desktopLive) { documentBusyRef.current = true; setDocumentBusy(true); }

    try {
      if (desktopPilot) updatedCase = await savePilotRecord({caseId:currentCase.id,baseRevision:currentCase.revision,recordType:"documents",recordId:editingDocumentId,input:documentInput});
      else await saveCase(updatedCase);
      setCases((prev) => prev.map((c) => (c.id === currentCase.id ? updatedCase : c)));
      if (desktopLive) showAppNotice("success", `Document saved to encrypted workspace · case revision ${updatedCase.revision}`);
      if (!desktopLive && documentOpenedFromSequenceManager?.onSaved) {
        const savedDocument = updatedCase.documents?.find((doc) => doc.id === (editingDocumentId || documentInput.id));
        const sequenceManagerContext = documentOpenedFromSequenceManager;
        closeDocumentModal({ skipSequenceManagerRestore: true });
        sequenceManagerContext.onSaved({
          recordType: "documents",
          recordId: editingDocumentId || documentInput.id,
          previousSequenceGroup: sequenceManagerContext.activeGroupName || "",
          previousSequenceGroupId: sequenceManagerContext.activeGroupId || "",
          nextSequenceGroup: savedDocument?.sequenceGroup || "",
          nextSequenceGroupId: savedDocument?.sequenceGroupId || "",
        });
        return;
      }
    } catch (error) {
      console.error("Failed to save document entry", error);
      if (!desktopPilot && newImageIds.length > 0) {
        await deleteImages(newImageIds);
      }
      showAppNotice("error", error.message || "Could not save this document.");
      return;
    } finally {
      if (desktopLive) { documentBusyRef.current = false; setDocumentBusy(false); }
    }

    closeDocumentModal();
  };

  const handleDocumentFiles = async (event) => {
    if (desktopPilot) {
      if (!selectedCase || documentBusyRef.current || desktopReadOnly) return;
      if (desktopLive) { documentBusyRef.current = true; setDocumentBusy(true); }
      try {
        const staged = await stagePilotAttachments({caseId:selectedCase.id,baseRevision:selectedCase.revision,recordType:"documents",recordId:editingDocumentId});
        setDocumentForm(prev => ({...prev,attachments:[...(prev.attachments || []),...staged]}));
      } catch (error) { showAppNotice("error",error.message || "Could not select files."); }
      finally { if (desktopLive) { documentBusyRef.current = false; setDocumentBusy(false); } }
      return;
    }
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    showFileSizeWarnings(files);

    const documentId = documentForm.id || generateId();

    const serializable = await Promise.all(
      files.map((file) => fileToSerializable(file, documentId))
    );

    setDocumentForm((prev) => ({
      ...prev,
      id: prev.id || documentId,
      attachments: [...(prev.attachments || []), ...serializable],
    }));

    event.target.value = "";
  };

  const removeDocumentAttachment = (attachmentId) => {
    if (desktopPilot) return;
    setDocumentForm((prev) => ({
      ...prev,
      attachments: (prev.attachments || []).filter((file) => file.id !== attachmentId),
    }));
  };



  const closeLedgerModal = () => {
    setLedgerModalOpen(false);
    setLedgerForm(EMPTY_LEDGER_FORM);
    setEditingLedgerId(null);
    setLedgerDiscardPromptOpen(false);
  };

  const requestCloseLedgerModal = () => {
    if (ledgerFormFingerprintRef.current !== JSON.stringify(ledgerForm)) {
      setLedgerDiscardPromptOpen(true);
      return;
    }
    closeLedgerModal();
  };

  const saveLedgerEntry = async () => {
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    if (!selectedCaseId || !ledgerForm.label.trim()) return;

    if (ledgerForm.category && ledgerForm.batchLabel) {
      lastUsedGroupByType[ledgerForm.category] = ledgerForm.batchLabel;
    }

    const currentCase = cases.find(c => c.id === selectedCaseId);
    if (!currentCase) return;

    let updatedCase = desktopPilot ? null : upsertLedgerEntryInCase(currentCase, ledgerForm, editingLedgerId);

    try {
      if (desktopPilot) updatedCase = await savePilotRecord({caseId:currentCase.id,baseRevision:currentCase.revision,recordType:"ledger",recordId:editingLedgerId,input:ledgerForm});
      else await saveCase(updatedCase);
      setCases((prev) => prev.map((c) => (c.id === currentCase.id ? updatedCase : c)));
      if (desktopLive) { setActiveTab("ledger"); showAppNotice("success", "Ledger entry saved to the encrypted workspace."); }
    } catch (error) {
      console.error("Failed to save ledger entry", error);
      showAppNotice("error", error.message || "Could not save this ledger entry.");
      return;
    }

    closeLedgerModal();
  };

  const relatedTrackingRecordsForViewing = viewingRecord ? (selectedCase?.documents || []).filter((doc) =>
    isTrackingRecordDocument(doc) &&
    Array.isArray(doc.basedOnEvidenceIds) &&
    doc.basedOnEvidenceIds.includes(viewingRecord.id)
  ) : [];

  const [quickCaptures, setQuickCaptures] = useState(() => readQuickCaptures());
  const quickCapturesRef = useRef(quickCaptures);
  quickCapturesRef.current = quickCaptures;
  const updateRescueSnapshot = useCallback(async ({
    cases: snapshotCases,
    folders: snapshotFolders,
    quickCaptures: snapshotQuickCaptures,
  } = {}) => {
    if (desktopPilot) return null;
    const sourceCases = Array.isArray(snapshotCases) ? snapshotCases : await getAllCases();
    if (sourceCases.length === 0) return null;

    const diagnostics = await getStorageDiagnostics();
    if (!canWriteRescueSnapshot(sourceCases, diagnostics.recordCounts?.cases, readRescueSnapshot(), diagnostics.recordCounts?.images)) return null;
    const snapshot = writeRescueSnapshot({
      cases: sourceCases,
      folders: Array.isArray(snapshotFolders) ? snapshotFolders : readCaseFolders(),
      quickCaptures: Array.isArray(snapshotQuickCaptures) ? snapshotQuickCaptures : quickCaptures,
      imageCount: diagnostics.recordCounts?.images ?? 0,
    });
    refreshRescueSnapshot();
    return snapshot;
  }, [quickCaptures, refreshRescueSnapshot]);
  const [showQuickCapture, setShowQuickCapture] = useState(false);
  const reviewQueue = useMemo(
    () => quickCaptures.filter((item) => item.status === "unreviewed"),
    [quickCaptures]
  );
  const [captureForm, setCaptureForm] = useState(EMPTY_CAPTURE_FORM);
  const [form, setForm] = useState({ name: "", category: "general", customCategory: "", notes: "", description: "" });

  const setupSteps = [
    { step: "1", title: "Create your first case", text: "Start with one case file using a generic template or create your own custom case from scratch." },
    { step: "2", title: "Add core records", text: "Add your first evidence, incident, or strategy note. Upload a phone photo, PDF, screenshot, or document." },
    { step: "3", title: "Build the timeline", text: "Add dated incidents, evidence, documents, and records so the case story is easy to follow." },
    { step: "4", title: "Prepare reports and documentation", text: "Use Reports Centre when you need a printable case summary, report, or PDF." },
  ];

  const starterCases = [
  { name: "General Case", hint: "A flexible starting point for any issue, dispute, or project", category: "general", prefillName: "My Case" },
  { name: "Personal Matter", hint: "For personal admin, documents, appointments, or private issues", category: "personal", prefillName: "Personal Matter" },
  { name: "Work Matter", hint: "For workplace incidents, overtime, schedules, or HR-related issues", category: "work", prefillName: "Work Matter" },
  { name: "Property / Housing", hint: "For housing, landlord, rent, damage, or maintenance issues", category: "housing", prefillName: "Property / Housing Matter" },
  { name: "Create Your Own", hint: "Start with a blank custom case name and category", category: "custom", prefillName: "" },
];

  const tabs = [
    { id: "overview", label: "Overview" },
    { id: "parties", label: "Parties" },
    { id: "incidents", label: "Incidents" },
    { id: "evidence", label: "Evidence" },
    { id: "watch", label: "To Watch" },
    { id: "documents", label: "Documents" },
    { id: "ledger", label: "Ledger" },
    { id: "timeline", label: "Timeline" },
    { id: "ai-workspace", label: "AI Workspace" },
    { id: "generate-report", label: "Generate Report" },
    { id: "strategy", label: "Strategy" },
  ];

  const selectedCase = useMemo(
    () => cases.find((c) => c.id === selectedCaseId) || null,
    [cases, selectedCaseId]
  );

  const existingDocumentSequenceGroups = useMemo(() => {
    const normalizedCurrentValue = safeText(documentForm.sequenceGroup).trim().toLowerCase();
    const activeSequenceRecords = [
      ...(Array.isArray(selectedCase?.evidence) ? selectedCase.evidence : []),
      ...(Array.isArray(selectedCase?.incidents) ? selectedCase.incidents : []),
      ...(Array.isArray(selectedCase?.documents) ? selectedCase.documents : []),
      ...(Array.isArray(selectedCase?.strategy) ? selectedCase.strategy : []),
    ];
    const sorted = activeSequenceRecords
      .filter((item) => item?.id !== documentForm.id)
      .map((item) => safeText(item?.sequenceGroup).trim())
      .filter((value) => value && value.toLowerCase() !== normalizedCurrentValue)
      .sort((a, b) => a.localeCompare(b));

    const seen = new Set();
    return sorted.filter((value) => {
      const key = value.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [documentForm.id, documentForm.sequenceGroup, selectedCase]);

  useEffect(() => {
    if (!documentModalOpen) return;

    const currentValue = safeText(documentForm.sequenceGroup).trim();
    if (!currentValue) {
      setDocumentSequenceGroupMode("");
      return;
    }

    if (existingDocumentSequenceGroups.includes(currentValue)) {
      setDocumentSequenceGroupMode(currentValue);
      return;
    }

    setDocumentSequenceGroupMode(CREATE_NEW_SEQUENCE_GROUP_OPTION);
  }, [documentForm.sequenceGroup, documentModalOpen, existingDocumentSequenceGroups]);

  const renderDocumentSequenceGroupField = () => desktopLive ? (
    <div><label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Issue</label><p className="text-sm">{documentForm.sequenceGroup || "Not assigned"}</p><p className="text-xs text-neutral-500">Issue assignment is not editable in this desktop release.</p></div>
  ) : (
    <div>
      <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Issue</label>
      <p className="mb-2 text-xs text-neutral-500">Assign this document to the Issue or case thread it belongs to.</p>
      <select
        value={documentSequenceGroupMode}
        onChange={(e) => {
          const nextValue = e.target.value;
          setDocumentSequenceGroupMode(nextValue);
          if (nextValue === "") {
            setDocumentForm((prev) => ({ ...prev, sequenceGroup: "" }));
            return;
          }
          if (nextValue === CREATE_NEW_SEQUENCE_GROUP_OPTION) {
            if (existingDocumentSequenceGroups.includes(safeText(documentForm.sequenceGroup).trim())) {
              setDocumentForm((prev) => ({ ...prev, sequenceGroup: "" }));
            }
            return;
          }
          setDocumentForm((prev) => ({ ...prev, sequenceGroup: nextValue }));
        }}
        className="w-full rounded-xl border border-neutral-300 p-3 bg-white"
      >
        <option value="">Select an Issue or create a new one</option>
        {existingDocumentSequenceGroups.map((group) => (
          <option key={group} value={group}>
            {group}
          </option>
        ))}
        <option value={CREATE_NEW_SEQUENCE_GROUP_OPTION}>Create new Issue</option>
      </select>
      {documentSequenceGroupMode === CREATE_NEW_SEQUENCE_GROUP_OPTION && (
        <input
          value={documentForm.sequenceGroup || ""}
          onChange={(e) => setDocumentForm((prev) => ({ ...prev, sequenceGroup: e.target.value }))}
          placeholder="e.g. Heating defect, Notice and response, Payment dispute"
          className="mt-2 w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
        />
      )}
      {safeText(documentForm.sequenceGroup).trim() && (
        <div className="mt-2 flex items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2">
          <span className="min-w-0 truncate text-xs text-neutral-500">
            Current Issue: {safeText(documentForm.sequenceGroup).trim()}
          </span>
          <button
            type="button"
            onClick={() => {
              setDocumentSequenceGroupMode("");
              setDocumentForm((prev) => ({ ...prev, sequenceGroup: "" }));
            }}
            className="shrink-0 rounded-lg border border-neutral-300 bg-white px-2 py-1 text-[10px] font-bold text-neutral-700 shadow-sm hover:bg-neutral-50 transition-colors"
          >
            Clear Issue
          </button>
        </div>
      )}
    </div>
  );

  const pinManagerCase = useMemo(
    () => cases.find((c) => c.id === pinManagerState.caseId) || null,
    [cases, pinManagerState.caseId]
  );
  const selectedCaseLocked = selectedCase ? isCasePinLocked(selectedCase) : false;
  const selectedCaseUnlocked = selectedCase ? unlockedCaseIds.includes(selectedCase.id) : false;
  const selectedCaseRequiresPin = !!selectedCase && selectedCaseLocked && !selectedCaseUnlocked;

  const normalizeSearchText = (value) => String(value || "").trim().toLowerCase();

  const getCaseLastUpdated = (caseItem) => caseItem?.updatedAt || caseItem?.createdAt || "";

  const formatCaseLastUpdated = (caseItem) => {
    const timestamp = getCaseLastUpdated(caseItem);
    if (!timestamp) return "Unknown";

    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) return "Unknown";

    return parsed.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const getCaseStatusClasses = (status = "") => {
    const normalized = String(status || "").toLowerCase();
    if (normalized === "archived" || normalized === "done") return "border-neutral-200 bg-neutral-100 text-neutral-600";
    if (normalized === "needs_review") return "border-amber-200 bg-amber-50 text-amber-700";
    if (normalized === "open") return "border-lime-200 bg-lime-50 text-lime-700";
    return "border-blue-200 bg-blue-50 text-blue-700";
  };

  const getCaseCreatedLabel = (caseItem) => {
    const timestamp = caseItem?.createdAt || "";
    if (!timestamp) return "";

    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) return "";

    return parsed.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  const formatCaseStatus = (status = "") =>
    String(status || "open")
      .replaceAll("_", " ")
      .replace(/\b\w/g, (char) => char.toUpperCase());

  const getCountLabel = (count, singular, plural = `${singular}s`) =>
    `${count} ${count === 1 ? singular : plural}`;

  const getCaseListMetadata = (caseItem) => [
    getCountLabel(caseItem?.evidence?.length || 0, "evidence", "evidence"),
    getCountLabel(caseItem?.tasks?.length || 0, "task"),
    getCountLabel(caseItem?.documents?.length || 0, "document"),
    getCountLabel(caseItem?.ledger?.length || 0, "ledger", "ledger"),
  ];

  const getCaseFallbackFocus = (caseItem) => {
    const description = String(caseItem?.description || "").trim();
    const notes = String(caseItem?.notes || "").trim();
    const summarySource = description || notes;
    if (summarySource) {
      return summarySource.length > 140 ? `${summarySource.slice(0, 137)}...` : summarySource;
    }

    const counts = [
      `${caseItem?.incidents?.length || 0} incidents`,
      `${caseItem?.evidence?.length || 0} evidence`,
      `${caseItem?.documents?.length || 0} documents`,
    ];
    return `Resume ${caseItem?.category || "case"} work. ${counts.join(" · ")}.`;
  };

  const caseListItems = useMemo(() => {
    const query = normalizeSearchText(caseSearchQuery);
    const filteredCases = casesForFolder(cases, caseFolders, activeFolderId).filter((caseItem) => {
      if (!query) return true;
      return [caseItem?.name, caseItem?.category]
        .map(normalizeSearchText)
        .some((value) => value.includes(query));
    });

    const sortedCases = [...filteredCases].sort((a, b) => {
      if (caseSort === "title") {
        return String(a?.name || "").localeCompare(String(b?.name || ""));
      }

      if (caseSort === "created") {
        const dateA = new Date(a?.createdAt || 0).getTime();
        const dateB = new Date(b?.createdAt || 0).getTime();
        return dateB - dateA;
      }

      const dateA = new Date(getCaseLastUpdated(a) || 0).getTime();
      const dateB = new Date(getCaseLastUpdated(b) || 0).getTime();
      return dateB - dateA;
    });

    return sortedCases;
  }, [cases, caseFolders, caseSearchQuery, caseSort, activeFolderId]);

  const getCasesForFolder = (folderId) => casesForFolder(cases, caseFolders, folderId);
  const getFolderCaseCount = (folderId) => getCasesForFolder(folderId).length;

  const getFolderLastActivityTimestamp = (folderId) =>
    getCasesForFolder(folderId).reduce((latestTimestamp, caseItem) => {
      const caseTime = new Date(getCaseLastUpdated(caseItem) || 0).getTime();
      return Number.isFinite(caseTime) && caseTime > latestTimestamp ? caseTime : latestTimestamp;
    }, 0);

  const formatFolderLastActivity = (folderId) => {
    const timestamp = getFolderLastActivityTimestamp(folderId);
    if (!timestamp) return "No activity yet";

    return new Date(timestamp).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  };

  const getCaseFolder = (caseItem) =>
    caseFolders.find((folder) => folder.id === caseItem?.folderId) || null;

  const getCaseFolderName = (caseItem) => getCaseFolder(caseItem)?.name || "Inbox";

  const activeFolderName = !activeFolderId
    ? "Folders"
    : activeFolderId === "all"
    ? "All Cases"
    : activeFolderId === "unfiled"
    ? "Inbox"
    : caseFolders.find((folder) => folder.id === activeFolderId)?.name || "Folder";
  const activeCustomFolder = activeFolderId && activeFolderId !== "unfiled"
    ? caseFolders.find((folder) => folder.id === activeFolderId) || null
    : null;
  const selectedFolderHeaderStyle = activeCustomFolder
    ? {
        backgroundColor: "var(--case-surface)",
        borderColor: "color-mix(in srgb, var(--case-accent) 28%, var(--case-border))",
        borderLeftColor: "var(--case-accent)",
        borderLeftWidth: "3px",
      }
    : undefined;
  const selectedFolderBadgeStyle = activeCustomFolder
    ? {
        backgroundColor: "color-mix(in srgb, var(--case-accent) 5%, var(--case-surface))",
        borderColor: "color-mix(in srgb, var(--case-accent) 24%, var(--case-border))",
      }
    : undefined;
  const selectedFolderControlStyle = activeCustomFolder
    ? {
        borderColor: "color-mix(in srgb, var(--case-accent) 20%, var(--case-border))",
      }
    : undefined;
  const selectedFolderCaseHighlightStyle = activeCustomFolder
    ? {
        backgroundColor: "var(--case-surface)",
        borderColor: "color-mix(in srgb, var(--case-accent) 24%, var(--case-border))",
        boxShadow: "0 1px 3px rgb(15 23 42 / 0.06)",
      }
    : undefined;

  const saveDesktopFolderName = async (folder, name) => {
    const { workspace } = await savePilotManagement("folder", {
      folderId: folder?.id || null, expectedName: folder?.name ?? null, input: { name },
    });
    setCaseFolders(workspace.folders.map(normalizeCaseFolder).filter(Boolean));
    showAppNotice("success", folder ? "Folder renamed." : "Folder created.");
  };

  const createFolder = async () => {
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    const name = folderNameInput.trim();
    if (!name) return;
    if (desktopPilot) {
      try {
        const {workspace} = await savePilotManagement("folder", {folderId:null,input:{name,description:"",color:""}});
        setCaseFolders(workspace.folders); setFolderNameInput("");
      } catch (error) { showAppNotice("error",error.message || "Could not create folder."); }
      return;
    }
    const now = new Date().toISOString();
    setCaseFolders((prev) => [
      ...prev,
      {
        id: generateId(),
        name,
        description: "",
        color: "",
        createdAt: now,
        updatedAt: now,
      },
    ]);
    setFolderNameInput("");
  };

  const updateFolder = async (folderId, patch = {}) => {
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    if (desktopPilot) {
      const current = caseFolders.find(f => f.id === folderId);
      if (!current) return;
      const input = patch;
      try {
        const {workspace} = await savePilotManagement("folder",{folderId,input});
        setCaseFolders(workspace.folders);
      } catch (error) { showAppNotice("error",error.message || "Could not update folder."); }
      return;
    }
    setCaseFolders((prev) =>
      prev.map((item) =>
        item.id === folderId
          ? {
              ...item,
              ...patch,
              name: Object.prototype.hasOwnProperty.call(patch, "name") ? safeText(patch.name).trim() : item.name,
              description: Object.prototype.hasOwnProperty.call(patch, "description") ? safeText(patch.description) : item.description,
              color: Object.prototype.hasOwnProperty.call(patch, "color") ? safeText(patch.color) : item.color,
              updatedAt: new Date().toISOString(),
            }
        : item
      )
    );
  };

  const deleteFolder = async (folderId) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    const folder = caseFolders.find((item) => item.id === folderId);
    if (!folder) return;
    const affectedCases = cases.filter((caseItem) => caseItem.folderId === folderId);
    if (!window.confirm(`Delete folder "${folder.name}"? ${affectedCases.length} case(s) will move to Unfiled.`)) return;

    const updatedCases = cases.map((caseItem) => caseItem.folderId === folderId
      ? { ...caseItem, folderId: null, updatedAt: new Date().toISOString() }
      : caseItem
    );

    try {
      for (const caseItem of updatedCases.filter((item) => item.folderId === null && cases.find((c) => c.id === item.id)?.folderId === folderId)) {
        await saveCase(caseItem);
      }
      setCases(updatedCases);
      setCaseFolders((prev) => prev.filter((item) => item.id !== folderId));
      if (activeFolderId === folderId) setActiveFolderId(null);
    } catch (error) {
      console.error("Failed to delete folder", error);
      showAppNotice("error", error.message || "Could not delete this folder.");
    }
  };

  const moveCaseToFolder = async (caseItem, folderId) => {
    if (!caseItem) return;
    const normalizedFolderId = folderId === "unfiled" ? null : folderId;
    if (desktopPilot) {
      try {
        const {case: saved} = await savePilotManagement("assignFolder",{caseId:caseItem.id,baseRevision:caseItem.revision,folderId:normalizedFolderId});
        setCases(prev => prev.map(c => c.id === saved.id ? saved : c));
        if (desktopLive) showAppNotice("success", "Case moved.");
      } catch (error) { showAppNotice("error",error.message || "Could not move case."); }
      return;
    }
    const updatedCase = {
      ...caseItem,
      folderId: normalizedFolderId,
      updatedAt: new Date().toISOString(),
    };
    await handleUpdateCase(updatedCase);
  };

  const toggleFolderView = (folderId) => {
    setActiveFolderId(folderId);
  };

  const renameFolderFromDashboard = (folder) => {
    if (!folder) return;
    const nextName = window.prompt("Rename folder", folder.name || "");
    if (nextName === null) return;
    const trimmedName = nextName.trim();
    if (!trimmedName) return;
    updateFolder(folder.id, { name: trimmedName });
  };

  const closeFolderMenu = useCallback((restoreFocus = false) => {
    setFolderMenuId(null);
    if (restoreFocus) requestAnimationFrame(() => folderMenuTriggerRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!folderMenuId) return undefined;
    const handlePointerDown = (event) => {
      if (folderMenuRef.current?.contains(event.target) || folderMenuTriggerRef.current?.contains(event.target)) return;
      closeFolderMenu(true);
    };
    const handleKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeFolderMenu(true);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    requestAnimationFrame(() => {
      const menu = folderMenuRef.current;
      if (!menu) return;
      setFolderMenuPlacement(menu.getBoundingClientRect().bottom > window.innerHeight - 8 ? "above" : "below");
      menu.querySelector("[data-folder-menu-item]")?.focus();
    });
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeFolderMenu, folderMenuId]);

  const mostRecentlyUpdatedCaseId = useMemo(() => {
    if (cases.length === 0) return null;
    return [...cases]
      .sort((a, b) => new Date(getCaseLastUpdated(b) || 0) - new Date(getCaseLastUpdated(a) || 0))[0]?.id || null;
  }, [cases]);

  // Load cases from IndexedDB
  useEffect(() => {
    let mounted = true;
    
    async function loadCases() {
      let phase = "SNAPSHOT", receivedCount = 0, ordinal = 0;
      try {
        const desktopSnapshot = desktopPilot ? await readPilotWorkspace() : null;
        phase = "CASE_LIST";
        const loadedCases = desktopSnapshot ? desktopSnapshot.cases : await getAllCases();
        receivedCount = Array.isArray(loadedCases) ? loadedCases.length : 0;
        if (mounted) {
          phase = "FOLDERS";
          if (desktopSnapshot) {
            setCaseFolders(desktopSnapshot.workspace.folders.map(normalizeCaseFolder).filter(Boolean));
          }
          phase = "SORT";
          // Sort newest first using updatedAt or createdAt
          loadedCases.sort((a, b) => {
            const dateA = new Date(a.updatedAt || a.createdAt || 0);
            const dateB = new Date(b.updatedAt || b.createdAt || 0);
            return dateB - dateA;
          });
          phase = "METADATA";
          const metadataStore = readSequenceGroupMetaStore();
          phase = "VALIDATION";
          const validStoredCases = loadedCases.filter((caseItem) => validateStoredCaseForNormalization(caseItem).ok);
          const rejectedStoredCases = loadedCases.filter((caseItem) => !validateStoredCaseForNormalization(caseItem).ok);
          if (desktopPilot && rejectedStoredCases.length) throw new Error("Stored case structure could not be displayed; no data was changed.");
          phase = "NORMALIZATION";
          const normalized = validStoredCases.map((caseItem, index) => {
            ordinal = index + 1;
            return normalizeStoredCase(caseItem, {
              sequenceGroupMeta: getSequenceGroupMetaForCase(caseItem.id, metadataStore),
            });
          });
          phase = "PUBLISH";
          ordinal = 0;
          if (!desktopPilot) await Promise.all(normalized.filter((caseItem, index) => caseItem !== validStoredCases[index]).map(saveCase));
          setCases(normalized);
          if (rejectedStoredCases.length) showAppNotice("warning", `${rejectedStoredCases.length} stored case${rejectedStoredCases.length === 1 ? " was" : "s were"} skipped because its structure is unsupported or malformed.`);
        }
      } catch (error) {
        const diagnostic = desktopPilot ? caseLoadDiagnostic(phase, error, receivedCount, ordinal) : true;
        if (!desktopPilot) console.error("Failed to load cases", error);
        if (mounted) {
          setCaseLoadError(diagnostic);
          showAppNotice("error", "Could not load saved cases.");
        }
      } finally {
        if (mounted) {
          setLoadingCases(false);
        }
      }
    }

    loadCases();

    return () => {
      mounted = false;
    };
  }, [showAppNotice]);

  // Load images when a case is selected
  useEffect(() => {
    async function loadAllImages() {
      if (!selectedCase || selectedCaseRequiresPin) return;

      const newCache = {};
      const imageIds = new Set();

      const allRecords = [
        ...(selectedCase.evidence || []),
        ...(selectedCase.incidents || []),
        ...(selectedCase.strategy || []),
      ];

      for (const record of allRecords) {
        for (const att of record.attachments || []) {
          if (att.storage?.imageId) imageIds.add(att.storage.imageId);
        }
      }

      for (const doc of selectedCase?.documents || []) {
        for (const att of doc.attachments || []) {
          if (att.storage?.imageId) imageIds.add(att.storage.imageId);
        }
      }

      for (const capture of reviewQueue) {
        for (const att of capture.attachments || []) {
          if (att.storage?.imageId) imageIds.add(att.storage.imageId);
        }
      }

      for (const id of imageIds) {
        try {
          const img = await getImageById(id);
          if (img) newCache[id] = img;
        } catch (error) {
          console.error("Failed to load image", id, error);
        }
      }

      setImageCache((prev) => ({ ...prev, ...newCache }));
    }

    loadAllImages();
  }, [selectedCase, selectedCaseRequiresPin, reviewQueue]);

  useEffect(() => {
    let cancelled = false;

    async function loadAttachmentDiagnosticImages() {
      try {
        const images = await readDiagnosticImages();
        if (!cancelled) setAttachmentDiagnosticImages(images || []);
      } catch (error) {
        console.error("Failed to load attachment diagnostics images", error);
        if (!cancelled) setAttachmentDiagnosticImages([]);
      }
    }

    loadAttachmentDiagnosticImages();
    return () => {
      cancelled = true;
    };
  }, [cases, selectedCaseId, imageCache]);

  useEffect(() => {
    localStorage.setItem(QUICK_CAPTURES_STORAGE_KEY, JSON.stringify(quickCaptures));
  }, [quickCaptures]);

  useEffect(() => {
    localStorage.setItem(CASE_FOLDERS_STORAGE_KEY, JSON.stringify(caseFolders));
  }, [caseFolders]);

  useEffect(() => {
    if (desktopPilot || loadingCases || cases.length === 0) return;
    if (rescueSnapshotTimerRef.current) {
      window.clearTimeout(rescueSnapshotTimerRef.current);
    }

    rescueSnapshotTimerRef.current = window.setTimeout(() => {
      updateRescueSnapshot({ cases, folders: caseFolders, quickCaptures }).catch((error) => {
        console.warn("Could not update Rescue Snapshot", error);
      });
    }, 1200);

    return () => {
      if (rescueSnapshotTimerRef.current) {
        window.clearTimeout(rescueSnapshotTimerRef.current);
      }
    };
  }, [cases, caseFolders, quickCaptures, loadingCases, updateRescueSnapshot]);

  useEffect(() => {
    localStorage.setItem("toolstack.proveit.v1.selectedCase", JSON.stringify(selectedCaseId));
  }, [selectedCaseId]);

  useEffect(() => {
    localStorage.setItem("toolstack.proveit.v1.activeTab", activeTab);
  }, [activeTab]);

  useEffect(() => {
    if (desktopPilot && !loadingCases && !caseLoadError) {
      void savePilotManagement("navigation",{selectedCaseId,activeTab}).catch(error => showAppNotice("warning", error.message || "Could not save navigation."));
    }
  }, [selectedCaseId,activeTab,loadingCases,caseLoadError,showAppNotice]);

  const exportSelectedCaseBackup = async () => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    if (!selectedCase) return;

    try {
      const snapshot = await readBackupSnapshot({ caseId: selectedCase.id });
      if (!snapshot.cases.length) throw new Error("The selected case is no longer saved.");
      const payload = await buildFullBackupCasePayload({
        caseItem: snapshot.cases[0],
        selectedCaseId: selectedCase.id,
        activeTab,
      }, { getImageById: snapshot.getImageById });
      const safeName = selectedCase.name.toLowerCase().replace(/[^a-z0-9]/g, "-");
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadJson(payload, `proveit-full-backup-case${payload.binaryData.complete ? "" : "-partial"}-${safeName}-${dateStr}.json`, { space: 2 });
      if (!payload.binaryData.complete) {
        showAppNotice("warning", getPartialBackupMessage(payload.binaryData, "Full Case Backup"));
      }
    } catch (error) {
      console.error("Export case failed", error);
      showAppNotice("error", "Could not export this case backup.");
    }
  };

  const exportCaseReasoningExport = (caseId, mode = "compact") => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    const c = cases.find((item) => item.id === caseId);
    if (!c) return;

    const payload = buildCaseReasoningExportPayload(c, mode);

    const safeName = c.name.toLowerCase().replace(/[^a-z0-9]/g, "-");
    downloadJson(payload, `proveit-case-reasoning-export-${safeName}-${mode}.json`, { space: 2 });
  };

  const toggleDocumentBasedOnEvidence = (evidenceId) => {
    setDocumentForm((prev) => {
      const currentIds = Array.isArray(prev.basedOnEvidenceIds) ? prev.basedOnEvidenceIds : [];
      return {
        ...prev,
        basedOnEvidenceIds: currentIds.includes(evidenceId)
          ? currentIds.filter((id) => id !== evidenceId)
          : [...currentIds, evidenceId],
      };
    });
  };

  const handleCopyLinkMapExport = async (caseId) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    const c = cases.find((item) => item.id === caseId);
    if (!c) {
      showAppNotice("error", "Could not find the selected case.");
      return;
    }

    try {
      const payload = buildCaseLinkMapExportPayload(c);
      await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
      showAppNotice("success", "Link Map JSON copied.");
    } catch (error) {
      console.error("Could not copy link map export", error);
      showAppNotice("error", "Could not copy Link Map JSON.");
    }
  };

  const restoreBackupPayload = async (parsed, { source = "file", expectedPreviewBaseline = null } = {}) => {
    const currentCases = await getAllCases();
    const preflight = preflightBackupPayload(parsed, { existingCaseIds: currentCases.map((caseItem) => caseItem.id), existingCases: currentCases });
    if (!preflight.ok) throw new Error(preflight.reason);
    const binaryIntegrity = await validateBackupBinaryIntegrity(parsed, preflight);
    if (!binaryIntegrity.ok) throw new Error(binaryIntegrity.reason);
    const reportLibraryIntegrity = await validateBackupReportLibraryIntegrity(preflight.data);
    if (!reportLibraryIntegrity.ok) throw new Error(reportLibraryIntegrity.reason);
    const intelligenceLibraryIntegrity = await validateBackupIntelligenceLibraryIntegrity(preflight.data);
    if (!intelligenceLibraryIntegrity.ok) throw new Error(intelligenceLibraryIntegrity.reason);
    if (expectedPreviewBaseline && !matchesImportPreviewBaseline(expectedPreviewBaseline, {
      cases: currentCases,
      folders: readCaseFolders(),
      quickCaptures: quickCapturesRef.current,
    })) {
      throw new Error("Local cases, folders, or quick captures changed after this preview. Select the backup again to review the current result before importing.");
    }
    await createEmergencyBackupFromDb(`restoreBackupPayload:before:${source}`);
    const imported = preflight.data;
    const exportType = preflight.exportType;
    console.warn("[ProveIt persistence] restore/import attempt", {
      source,
      exportType,
      incomingCaseCount: Array.isArray(imported?.cases) ? imported.cases.length : null,
      stack: new Error().stack,
    });

    const isFullBackup = preflight.isFullBackup;
    // A current full-backup contract explicitly declares whether every
    // referenced attachment binary was captured. Do not downgrade a declared
    // complete restore into a partial import if any required binary fails.
    const requireCompleteBinaries = isFullBackup && (
      parsed?.binaryData?.complete === true || parsed?.includesBinaryData === true
    );
    const shouldImportQuickCaptures = preflight.shouldImportQuickCaptures;
    const restoreStats = { failedAttachments: [] };

    let incomingCases = imported.cases || [];
    const hasIncomingQuickCaptures = Array.isArray(imported.quickCaptures);
    let incomingQuickCaptures = hasIncomingQuickCaptures ? imported.quickCaptures : [];
    const { hasFolderData: hasIncomingFolderData, folders: incomingFolders } =
      getImportedFolderSource(parsed, imported);
    const incomingSequenceGroupMeta = parsed?.appData?.sequenceGroupMeta || imported?.appData?.sequenceGroupMeta;

    const restoreSession = createRestoreSession({ addImage, generateId, deleteImages, deferWrites: isFullBackup }, isFullBackup
      ? [...incomingCases, ...(shouldImportQuickCaptures ? incomingQuickCaptures : [])] : []);
    try {
      if (isFullBackup) {
        incomingCases = await Promise.all(incomingCases.map((caseItem) =>
          restoreFullBackupCase(caseItem, { addImage, generateId, restoreStats, restoreSession, requireCompleteBinaries })
        ));
        if (shouldImportQuickCaptures) {
          incomingQuickCaptures = await Promise.all(incomingQuickCaptures.map((capture) =>
            restoreFullBackupQuickCapture(capture, { addImage, generateId, restoreStats, restoreSession, requireCompleteBinaries })
          ));
        }
      }

      const { mergedCases, normalizedCases } = await mergeImportedCasesWithIntelligence(currentCases, incomingCases, incomingSequenceGroupMeta || {});
      // The cases and remapped full-backup binaries commit together. A stale
      // revision, image collision, or write failure aborts the entire import.
      await saveCasesAndImages(normalizedCases, isFullBackup ? restoreSession.stagedImages() : [], { operation: "restoreBackupPayload", allowIntelligenceLibraryWrite: true, expectedCases: currentCases });
      mergedCases.forEach((caseItem) => restoreSession.commit(caseItem));
      const importSuccesses = normalizedCases.map((caseItem) => caseItem.name || caseItem.id || "Untitled case");
      const importFailures = [];

      const persistedCases = (await getAllCases()).map((caseItem) => normalizeStoredCase(caseItem, { sequenceGroupMeta: getSequenceGroupMetaForCase(caseItem.id, incomingSequenceGroupMeta || {}) }));
      reconcileUnlockedCaseIds(persistedCases, currentCases);
      setCases(persistedCases);
      if (importFailures.length === 0 && hasIncomingQuickCaptures && shouldImportQuickCaptures) {
        setQuickCaptures((prev) => {
          const captureMap = new Map(prev.map(q => [q.id, q]));
          for (const q of incomingQuickCaptures) {
            captureMap.set(q.id, normalizeQuickCapture(q, { normalizeAttachments: true }));
          }
          return Array.from(captureMap.values());
        });
      }
      if (importFailures.length === 0) {
        if (hasIncomingQuickCaptures && shouldImportQuickCaptures) incomingQuickCaptures.forEach((capture) => restoreSession.commit(capture));
        if (shouldImportQuickCaptures && (hasIncomingFolderData || normalizedCases.some((caseItem) => caseItem?.folderId))) {
          const mergedFolders = mergeImportedCaseFolders(caseFolders, incomingFolders, normalizedCases);
          setCaseFolders(mergedFolders);
          try {
            localStorage.setItem(CASE_FOLDERS_STORAGE_KEY, JSON.stringify(mergedFolders));
          } catch {
            // State still updates the folder dashboard when localStorage is unavailable.
          }
        }
        setSelectedCaseId(imported.selectedCaseId ?? null);
        setActiveTab(imported.activeTab || "overview");

        if (exportType === "FULL_BACKUP_ALL") {
          if (incomingSequenceGroupMeta) {
            try {
              mergeSequenceGroupMetaStoreToStorage(incomingSequenceGroupMeta);
            } catch {
              // Import should still complete if optional sequence group metadata cannot be written.
            }
          }
          await updateRescueSnapshot({
            cases: persistedCases,
            folders: readCaseFolders(),
            quickCaptures: incomingQuickCaptures,
          });
          refreshRescueSnapshot();
        }
        if (exportType !== "FULL_BACKUP_ALL") {
          await updateRescueSnapshot({
            cases: persistedCases,
            folders: readCaseFolders(),
            quickCaptures,
          });
        }
        setEmptyDbWarning("");
        setStorageDiagnostics(await getStorageDiagnostics());
      }

      return {
        source,
        importSuccesses,
        importFailures,
        restoreStats,
      };
    } finally {
      await restoreSession.cleanup();
    }
  };

  const importData = async (event) => {
    if (desktopPilot) return;
    const file = event.target.files?.[0];
    if (!file) return;
    if (importBusy || importConfirmationRef.current) {
      event.target.value = "";
      return;
    }
    const selectionToken = importSelectionTokenRef.current + 1;
    importSelectionTokenRef.current = selectionToken;
    pendingImportFileRef.current = null;
    setImportPreview(null);
    setImportSelectedFileName(file.name || "Selected backup file");
    setExportImportExpandedSection("restore");
    setExportImportStatus({ tone: "info", message: `Validating ${file.name || "the selected backup file"} without changing local data.` });
    event.target.value = "";
    try {
      const importSizeWarning = getFileSizeWarning(file);
      if (importSizeWarning) {
        showAppNotice("warning", importSizeWarning);
      }
      const text = await file.text();
      const parsed = JSON.parse(text);
      const currentCases = await getAllCases();
      let preview = buildImportPreview(parsed, {
        cases: currentCases,
        folders: readCaseFolders(),
        quickCaptures: quickCapturesRef.current,
      });
      if (preview.ok) {
        const preflight = preflightBackupPayload(parsed, { existingCases: currentCases });
        const integrity = await validateBackupBinaryIntegrity(parsed, preflight);
        if (!integrity.ok) preview = { ...preview, ok: false, validation: integrity, warnings: [integrity.reason] };
      }
      if (selectionToken !== importSelectionTokenRef.current) return;
      const pendingPreview = {
        fileName: file.name || "Selected backup file",
        fileSize: Number.isFinite(file.size) ? file.size : null,
        summary: preview,
      };
      setImportPreview(pendingPreview);
      if (!preview.ok) {
        setExportImportStatus({ tone: "error", message: preview.validation.reason || "This file cannot be imported." });
        return;
      }
      pendingImportFileRef.current = file;
      setExportImportStatus({ tone: "success", message: "Backup validated. Review the proposed changes, then confirm import." });
    } catch (error) {
      if (selectionToken !== importSelectionTokenRef.current) return;
      const message = error.message || "Could not read or validate this file.";
      setImportPreview({
        fileName: file.name || "Selected backup file",
        fileSize: Number.isFinite(file.size) ? file.size : null,
        summary: { ok: false, validation: { ok: false, reason: message }, warnings: [message] },
      });
      setExportImportStatus({ tone: "error", message });
      showAppNotice("error", message);
    }
  };

  const confirmImportData = async () => {
    const pendingFile = pendingImportFileRef.current;
    const preview = importPreview?.summary;
    if (!pendingFile || !preview?.ok || importBusy || importConfirmationRef.current) return;

    importConfirmationRef.current = true;
    try {
      setExportImportExpandedSection("restore");
      setExportImportStatus({ tone: "info", message: `Revalidating ${importPreview.fileName} before import.` });
      const text = await pendingFile.text();
      const parsed = JSON.parse(text);
      const currentCases = await getAllCases();
      const preflight = preflightBackupPayload(parsed, { existingCaseIds: currentCases.map((caseItem) => caseItem.id), existingCases: currentCases });
      if (!preflight.ok) throw new Error(preflight.reason);
      if (!matchesImportPreviewBaseline(preview.baseline, {
        cases: currentCases,
        folders: readCaseFolders(),
        quickCaptures: quickCapturesRef.current,
      })) {
        throw new Error("Local cases, folders, or quick captures changed after this preview. Select the backup again to review the current result before importing.");
      }
      if (!(await requireRecentFullBackup())) {
        setExportImportStatus({ tone: "warning", message: "Import cancelled because a current complete Full App Backup was not confirmed." });
        return;
      }

      setImportBusy(true);
      setExportImportStatus({ tone: "info", message: `Importing ${importPreview.fileName}. Do not close this dialog.` });

      const result = await restoreBackupPayload(parsed, { source: "file", expectedPreviewBaseline: preview.baseline });

      if (result.restoreStats.failedAttachments.length > 0) {
        const message = `Import completed, but ${result.restoreStats.failedAttachments.length} attachment(s) could not be restored.`;
        showAppNotice(
          "warning",
          message
        );
        setExportImportStatus({ tone: "warning", message });
      }
      if (result.importFailures.length > 0) {
        const failedNames = result.importFailures.map((item) => item.name).slice(0, 3).join(", ");
        const remainingCount = result.importFailures.length - Math.min(result.importFailures.length, 3);
        const message = `Import partially completed. Imported ${result.importSuccesses.length} case(s); failed ${result.importFailures.length}: ${failedNames}${remainingCount > 0 ? ` +${remainingCount} more` : ""}.`;
        showAppNotice(
          "warning",
          message
        );
        setExportImportStatus({ tone: "warning", message });
      } else {
        const message = `Import completed for ${result.importSuccesses.length} case(s).`;
        showAppNotice("success", message);
        if (result.restoreStats.failedAttachments.length === 0) setExportImportStatus({ tone: "success", message });
      }
      pendingImportFileRef.current = null;
      setImportPreview(null);
      setImportSelectedFileName("");
    } catch (error) {
      console.error("Import failed", error);
      const message = error.message || "Could not import this file.";
      if (/changed after this preview/i.test(message)) {
        clearPendingImportPreview();
      }
      showAppNotice("error", message);
      setExportImportStatus({ tone: "error", message });
      alert("Could not import this file.");
    } finally {
      setImportBusy(false);
      importConfirmationRef.current = false;
    }
  };

  const downloadRescueSnapshot = () => {
    const rescue = readRescueSnapshot();
    if (!rescue.available || rescue.corrupt || !rescue.snapshot) {
      showAppNotice("error", "No readable Rescue Snapshot is available.");
      return;
    }
    downloadJson(rescue.snapshot, `proveit-rescue-structure-only-${new Date().toISOString().slice(0, 10)}.json`);
    showAppNotice("success", "Rescue Snapshot download initiated. Case structure only; attachment binaries are not included.");
  };

  const restoreRescueSnapshot = async () => {
    if (desktopPilot) return;
    await createEmergencyBackupFromDb("rescueRestore:before");
    const rescue = readRescueSnapshot();
    setRescueSnapshot(rescue);
    console.warn("[ProveIt persistence] rescue restore attempt", {
      available: rescue.available,
      corrupt: rescue.corrupt,
      caseCount: rescue.caseCount || 0,
      stack: new Error().stack,
    });

    if (rescue.corrupt || !rescue.available || !rescue.snapshot?.data) {
      showAppNotice("error", "Rescue Snapshot unavailable/corrupt");
      return;
    }

    try {
      const snapshotCases = rescue.snapshot.data.cases.map(normalizeCase);
      for (const caseItem of snapshotCases) {
        await saveCase(caseItem);
      }

      const snapshotFolders = Array.isArray(rescue.snapshot.data.folders)
        ? rescue.snapshot.data.folders.map(normalizeCaseFolder).filter(Boolean)
        : [];
      setCaseFolders(snapshotFolders);
      try {
        localStorage.setItem(CASE_FOLDERS_STORAGE_KEY, JSON.stringify(snapshotFolders));
      } catch {
        // State still updates the folder dashboard when localStorage is unavailable.
      }

      if (Array.isArray(rescue.snapshot.data.quickCaptures) && rescue.snapshot.data.quickCaptures.length > 0) {
        setQuickCaptures(rescue.snapshot.data.quickCaptures.map((capture) =>
          normalizeQuickCapture(capture, { normalizeAttachments: true })
        ));
      }

      const persistedCases = (await getAllCases()).map(normalizeCase);
      setCases(persistedCases);
      setSelectedCaseId(null);
      setActiveTab("overview");
      setEmptyDbWarning("");
      setRescueSnapshotRecoveryIgnored(false);
      setStorageDiagnostics(await getStorageDiagnostics());
      refreshRescueSnapshot();
      showAppNotice("warning", `Rescue Snapshot restored ${snapshotCases.length} case structure(s). Images and attachments require a Full App Backup.`);
    } catch (error) {
      console.error("Rescue Snapshot restore failed", error);
      showAppNotice("error", error.message || "Could not restore Rescue Snapshot.");
    }
  };

  const createDefaultCase = async () => {
    if (desktopPilot) { openCreateCaseModal(); return; }
    const newCase = {
      id: generateId(),
      name: `New Case ${cases.length + 1}`,
      category: "general",
      status: "open",
      folderId: null,
      notes: "",
      description: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      evidence: [],
      incidents: [],
      tasks: [],
      strategy: [],
      watchItems: [],
      parties: [],
    };

    try {
      await saveCase(newCase);
      setCases((prev) => [newCase, ...prev]);
      setSelectedCaseId(newCase.id);
      setActiveTab("overview");
      setShowCreate(false);
    } catch (error) {
      console.error("Failed to save case", error);
      showAppNotice("error", error.message || "Could not create this case.");
    }
  };

  const handleSaveCase = async () => {
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    if (desktopPilot) {
      try {
        const {case: saved} = await savePilotManagement("case", {
          caseId: editingCase?.id || null, baseRevision: editingCase?.revision || null,
          input: desktopLive && editingCase ? {name:form.name} : {name: form.name, category: normalizeCategory(form.category === "custom" ? form.customCategory : form.category), notes: form.notes || "", description: form.description || ""},
        });
        setCases(prev => editingCase ? prev.map(c => c.id === saved.id ? saved : c) : [saved, ...prev]);
        if (!editingCase) { setSelectedCaseId(saved.id); setActiveTab("overview"); }
        setShowCreate(false);
        setEditingCase(null);
        setForm({ name: "", category: "general", customCategory: "", notes: "", description: "" });
        showAppNotice("success", "Case saved to encrypted workspace.");
      } catch (error) { showAppNotice("error", error.message || "Could not save this case."); }
      return;
    }
    if (editingCase) {
      const updatedCase = {
        ...editingCase,
        name: form.name || "Untitled Case",
        category: normalizeCategory(form.category === "custom" ? form.customCategory : form.category),
        notes: form.notes,
        description: form.description,
        updatedAt: new Date().toISOString(),
      };

      try {
        await saveCase(updatedCase);
        setCases((prev) => prev.map((c) => (c.id === updatedCase.id ? updatedCase : c)));
        setShowCreate(false);
        setEditingCase(null);
        setForm({ name: "", category: "general", customCategory: "", notes: "", description: "" });
      } catch (error) {
        console.error("Failed to update case", error);
        showAppNotice("error", error.message || "Could not update this case.");
      }
    } else {
      const newCase = {
        id: generateId(),
        name: form.name || `New Case ${cases.length + 1}`,
        category: normalizeCategory(form.category === "custom" ? form.customCategory : form.category),
        status: "open",
        folderId: null,
        notes: form.notes,
        description: form.description,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        evidence: [],
        incidents: [],
        tasks: [],
        strategy: [],
        watchItems: [],
        parties: [],
      };

      try {
        await saveCase(newCase);
        setCases((prev) => [newCase, ...prev]);
        setSelectedCaseId(newCase.id);
        setActiveTab("overview");
        setShowCreate(false);
        setForm({ name: "", category: "general", customCategory: "", notes: "", description: "" });
      } catch (error) {
        console.error("Failed to save case", error);
        showAppNotice("error", error.message || "Could not create this case.");
      }
    }
  };

  const handleDeleteCase = async (caseId) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    if (window.confirm("Delete this case and all linked evidence?")) {
      try {
        await deleteCase(caseId);
        setCases((prev) => prev.filter((c) => c.id !== caseId));
        setUnlockedCaseIds((prev) => prev.filter((id) => id !== caseId));
        if (selectedCaseId === caseId) {
          setSelectedCaseId(null);
        }
      } catch (error) {
        console.error("Failed to delete case", error);
        showAppNotice("error", error.message || "Could not delete this case.");
      }
    }
  };

  const deleteRecord = async (recordType, recordId) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    if (!selectedCase) return;

    if (window.confirm("Delete this record permanently?")) {
      const updatedCase = deleteRecordFromCase(selectedCase, recordType, recordId);

      try {
        await saveCase(updatedCase, {
          operation: "deleteRecord",
          allowSuspiciousOverwrite: true,
        });
        setCases((prev) => prev.map((c) => (c.id === selectedCase.id ? updatedCase : c)));
      } catch (error) {
        console.error("Failed to save updated case", error);
        showAppNotice("error", error.message || "Could not delete this record.");
      }
    }
  };

  const openCase = (caseId) => {
    setLockPromptPin("");
    setLockPromptError("");
    setSelectedCaseId(caseId);
    setActiveTab("overview");
  };

  const openCreateCaseModal = () => {
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    setEditingCase(null);
    setForm({ name: "", category: "general", customCategory: "", notes: "", description: "" });
    setShowCreate(true);
  };

  const openEditCaseModal = (caseItem) => {
    if (desktopReadOnly || (desktopLive && caseItem?.privacyLock?.pin)) return;
    setEditingCase(caseItem);
    setForm({
      name: caseItem.name,
      category: ["general", "personal", "work", "housing", "legal"].includes((caseItem.category || "").toLowerCase()) ? (caseItem.category || "").toLowerCase() : "custom",
      customCategory: ["general", "personal", "work", "housing", "legal"].includes((caseItem.category || "").toLowerCase()) ? "" : caseItem.category,
      notes: caseItem.notes,
      description: caseItem.description || "",
    });
    setShowCreate(true);
  };

  const openRecordModal = (type, initialFormState = {}) => {
    if (desktopReadOnly) { showAppNotice("warning", "Read-only encrypted workspace. No changes were saved."); return; }
    if (desktopPilot && !["incidents","evidence","strategy"].includes(type)) { showAppNotice("warning", desktopLive?"This record type is not enabled for encrypted editing.":"Only generated incident, evidence and strategy editing is enabled."); return; }
    const initialLinkedEvidenceIds = Array.isArray(initialFormState.linkedEvidenceIds) ? initialFormState.linkedEvidenceIds : [];
    setRecordType(type);
    setEditingRecord(null);
    setRecordForm({ 
      ...EMPTY_RECORD_FORM, 
      date: new Date().toISOString().slice(0, 10),
      capturedAt: new Date().toISOString().slice(0, 10),
      ...(type === "strategy" ? { status: "open" } : {}),
      evidenceStatus: type === "incidents" && initialLinkedEvidenceIds.length > 0 ? "documented" : EMPTY_RECORD_FORM.evidenceStatus,
      ...initialFormState,
      linkedPartyIds: Array.isArray(initialFormState.linkedPartyIds) ? initialFormState.linkedPartyIds : [],
      assumptions: Array.isArray(initialFormState.assumptions) ? initialFormState.assumptions : [],
      risks: Array.isArray(initialFormState.risks) ? initialFormState.risks : [],
      nextSteps: Array.isArray(initialFormState.nextSteps) ? initialFormState.nextSteps : [],
    });
  };

  const exportCaseReasoningExportV3 = (caseId) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    const c = cases.find((item) => item.id === caseId);
    if (!c) return;
    const payload = buildCaseReasoningExportV3Payload(c);
    const safeName = c.name.toLowerCase().replace(/[^a-z0-9]/g, "-");
    downloadJson(payload, `proveit-case-reasoning-export-${safeName}-v3.json`, { space: 2 });
  };

  const openEditRecordModal = (type, item, options = {}) => {
    if (desktopPilot && !desktopReadOnly && !["incidents","evidence","strategy"].includes(type)) { showAppNotice("warning", desktopLive?"This record type is not enabled for encrypted editing.":"Only generated incident, evidence and strategy editing is enabled."); return; }
    const currentRecord = item?.id && Array.isArray(selectedCase?.[type])
      ? selectedCase[type].find((record) => record.id === item.id) || item
      : item;

    setRecordForm({
      ...EMPTY_RECORD_FORM,
      ...currentRecord,
      attachments: (currentRecord?.attachments?.length ? currentRecord.attachments : null) || (currentRecord?.files?.length ? currentRecord.files : null) || (type === "evidence" ? currentRecord?.availability?.digital?.files : []) || [],
      files: (currentRecord?.files?.length ? currentRecord.files : null) || (type === "evidence" ? currentRecord?.availability?.digital?.files : []) || [],
      linkedPartyIds: Array.isArray(currentRecord?.linkedPartyIds) ? currentRecord.linkedPartyIds : [],
      assumptions: Array.isArray(currentRecord?.assumptions) ? currentRecord.assumptions : [],
      risks: Array.isArray(currentRecord?.risks) ? currentRecord.risks : [],
      nextSteps: Array.isArray(currentRecord?.nextSteps) ? currentRecord.nextSteps : [],
    });
    setRecordFocusField(options.focusField || null);
    setRecordFocusHint(options.focusHint || "");
    setRecordOpenedFromIssue(!!options.fromIssue);
    setRecordOpenedFromSequenceManager(options.fromSequenceManager || null);
    setRecordType(type);
    setEditingRecord(currentRecord);
  };

  const closeRecordModal = (options = {}) => {
    if (desktopPilot) void discardPilotAttachments().catch(() => {});
    if (!options.skipSequenceManagerRestore && recordOpenedFromSequenceManager?.onCancel) {
      recordOpenedFromSequenceManager.onCancel();
    }
    setRecordType(null);
    setEditingRecord(null);
    setRecordFocusField(null);
    setRecordFocusHint("");
    setRecordOpenedFromIssue(false);
    setRecordOpenedFromSequenceManager(null);
    setRecordForm(EMPTY_RECORD_FORM);
    setParentRecordForNewChild(null);
  };

  const closeQuickCapture = () => {
    setShowQuickCapture(false);
    setCaptureForm(EMPTY_CAPTURE_FORM);
  };

const handleRecordFiles = async (event) => {
  if (desktopPilot) {
    if (!selectedCase || desktopReadOnly || !["incidents","evidence","strategy"].includes(recordType)) return;
    try {
      const staged = await stagePilotAttachments({caseId:selectedCase.id,baseRevision:selectedCase.revision,
        recordType,recordId:editingRecord?.id || null});
      if (!staged.length) return;
      setRecordForm(prev => {
        const attachments=[...(prev.attachments || []),...staged];
        return {...prev,attachments,...(recordType === "evidence" ? {
          files:attachments,evidenceType:prev.evidenceType || "documented",
          availability:{...(prev.availability || EMPTY_RECORD_FORM.availability),digital:{hasDigital:true,files:attachments}},
        } : {})};
      });
    } catch (error) { showAppNotice("error",error.message || "Could not select files."); }
    return;
  }
  const files = Array.from(event.target.files || []);
  if (!files.length) return;
  showFileSizeWarnings(files);

  const targetRecordId = editingRecord?.id || recordForm.id || generateId();

  const serializable = await Promise.all(
    files.map((file) => fileToSerializable(file, targetRecordId))
  );

  setRecordForm((prev) => {
    const updatedAttachments = [...(prev.attachments || []), ...serializable];

    const newState = {
      ...prev,
      id: prev.id || targetRecordId,
      attachments: updatedAttachments,
    };

    if (recordType === "evidence") {
      newState.availability = {
        ...(prev.availability || EMPTY_RECORD_FORM.availability),
        digital: {
          ...(prev.availability?.digital || EMPTY_RECORD_FORM.availability.digital),
          hasDigital: updatedAttachments.length > 0,
          files: updatedAttachments,
        },
      };
      if (!prev.evidenceType) {
        newState.evidenceType = "documented";
      }
    }

    return newState;
  });

  event.target.value = "";
};

  const handleCaptureFiles = async (event) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    showFileSizeWarnings(files);
    const targetCaptureId = captureForm.id || generateId();
    const serializable = await Promise.all(files.map(file => fileToSerializable(file, targetCaptureId)));
    setCaptureForm(prev => ({ 
      ...prev, 
      id: prev.id || targetCaptureId, 
      attachments: [...prev.attachments, ...serializable] 
    }));
    event.target.value = "";
  };

  const removeRecordAttachment = (attachmentId) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    setRecordForm((prev) => {
      const updatedAttachments = prev.attachments.filter((file) => file.id !== attachmentId);
      let allowLastEvidenceAttachmentRemoval = true;
      
      if (recordType === "evidence" && updatedAttachments.length === 0 && prev.availability?.digital?.hasDigital) {
        if (!window.confirm("Removing the last file. Mark digital copy as unavailable?")) {
          allowLastEvidenceAttachmentRemoval = false;
        }
      }

      return removeRecordAttachmentFromForm(prev, recordType, attachmentId, {
        allowLastEvidenceAttachmentRemoval,
        emptyAvailability: EMPTY_RECORD_FORM.availability,
      });
    });
  };

  const removeCaptureAttachment = (attachmentId) => {
    setCaptureForm((prev) => ({
      ...prev,
      attachments: prev.attachments.filter((file) => file.id !== attachmentId),
    }));
  };

  const handleUnlinkEvidenceFromIncident = async (incidentId, evidenceIdToUnlink) => {
    if (!selectedCase) return;
    const incident = selectedCase.incidents.find(i => i.id === incidentId);
    if (!incident) return;

    const updatedIncident = {
      ...incident,
      linkedEvidenceIds: (incident.linkedEvidenceIds || []).filter(id => id !== evidenceIdToUnlink),
      updatedAt: new Date().toISOString(),
      edited: true
    };

    let updatedCase = {
      ...selectedCase,
      incidents: selectedCase.incidents.map(i => i.id === incidentId ? updatedIncident : i),
      updatedAt: new Date().toISOString()
    };

    updatedCase = syncCaseLinks(updatedCase, updatedIncident, "incidents");

    try {
      await saveCase(updatedCase);
      setCases(prev => prev.map(c => c.id === selectedCase.id ? updatedCase : c));
      openEditRecordModal("incidents", updatedIncident);
    } catch (error) {
      console.error("Failed to unlink evidence", error);
      showAppNotice("error", error.message || "Could not unlink this evidence item.");
    }
  };

  const handleCreateEvidenceFromIncident = (incident) => {
    setParentRecordForNewChild(incident);
    openRecordModal("evidence", {
      linkedIncidentIds: [incident.id],
      date: new Date().toISOString().slice(0, 10),
      capturedAt: new Date().toISOString().slice(0, 10)
    });
  };

  const saveRecord = async (payload = recordForm) => {
    if (desktopReadOnly || (desktopLive && !["incidents","evidence","strategy"].includes(recordType))) { showAppNotice("warning", "This record type is not editable in this desktop release."); return; }
    if (!selectedCase || !recordType || !payload.title.trim()) return;
    
    let updatedCase;
    const shouldShowIssueFeedback = recordOpenedFromIssue;
    const sequenceManagerContext = recordOpenedFromSequenceManager;
    const normalizedPayload = {
      ...payload,
      isMilestone: !!payload.isMilestone,
    };

    const currentEditingRecord = editingRecord?.id && Array.isArray(selectedCase?.[recordType])
      ? selectedCase[recordType].find((record) => record.id === editingRecord.id) || editingRecord
      : editingRecord;
    const payloadForUpsert = currentEditingRecord
      ? { ...currentEditingRecord, ...normalizedPayload }
      : normalizedPayload;

    let newImageIds = [];
    if (!desktopLive) {
      updatedCase = upsertRecordInCase(selectedCase, recordType, payloadForUpsert, currentEditingRecord);
      const issueResult = normalizeCaseIssues(updatedCase, {
        sequenceGroupMeta: getSequenceGroupMetaForCase(updatedCase.id, readSequenceGroupMetaStore()),
      });
      if (issueResult.conflicts.length) {
        showAppNotice("error", `Issue validation failed: ${issueResult.conflicts.map((item) => item.code).join(", ")}`);
        return;
      }
      updatedCase = issueResult.caseData;
      newImageIds = getNewImageIdsForCaseUpdate(selectedCase, updatedCase);
    }

    try {
      if (desktopPilot) {
        updatedCase = await savePilotRecord({ caseId: selectedCase.id, baseRevision: selectedCase.revision,
          recordType, recordId: currentEditingRecord?.id || null, input: payloadForUpsert });
        showAppNotice("success", `Saved to encrypted workspace · case revision ${updatedCase.revision}`);
      } else {
        await saveCase(updatedCase);
      }
      setCases((prev) =>
        prev.map((c) =>
          c.id === selectedCase.id ? updatedCase : c
        )
      );
      if (shouldShowIssueFeedback) {
        setRecordIssueFeedback("Issue fix saved");
        setTimeout(() => setRecordIssueFeedback(""), 1800);
      }
      if (sequenceManagerContext?.onSaved) {
        const savedRecord = updatedCase?.[recordType]?.find((record) => record.id === payloadForUpsert.id);
        closeRecordModal({ skipSequenceManagerRestore: true });
        sequenceManagerContext.onSaved({
          recordType,
          recordId: payloadForUpsert.id,
          previousSequenceGroup: sequenceManagerContext.activeGroupName || "",
          previousSequenceGroupId: sequenceManagerContext.activeGroupId || "",
          nextSequenceGroup: savedRecord?.sequenceGroup || "",
          nextSequenceGroupId: savedRecord?.sequenceGroupId || "",
        });
        return;
      }
    } catch (error) {
      console.error("Failed to save updated case", error);
      if (!desktopPilot && newImageIds.length > 0) {
        await deleteImages(newImageIds);
      }
      showAppNotice("error", error.message || "Could not save this record.");
      return;
    }

    // If we were creating evidence from an incident, prepare to return to the incident view
    const isEvidenceFromIncident = recordType === "evidence" && parentRecordForNewChild;
    const parentToReopen = isEvidenceFromIncident ? updatedCase.incidents.find(inc => inc.id === parentRecordForNewChild.id) : null;

    if (recordType === "evidence") setActiveTab("evidence");
    if (recordType === "incidents") setActiveTab("incidents");
    if (recordType === "strategy") setActiveTab("strategy");

    closeRecordModal({ skipSequenceManagerRestore: true });

    // Re-open parent incident modal if applicable
    if (parentToReopen) {
      setTimeout(() => openEditRecordModal("incidents", parentToReopen), 50);
    }
  };

  const saveQuickCapture = async () => {
    if (desktopPilot) return;
    if (!captureForm.caseId || !captureForm.title.trim()) return;

    const selectedCaptureCase = cases.find((c) => String(c.id) === String(captureForm.caseId));
    if (!selectedCaptureCase) return;

    const newCapture = createQuickCaptureFromForm(captureForm, selectedCaptureCase);

    setQuickCaptures((prev) => [newCapture, ...prev]);
    closeQuickCapture();
  };

  const convertCapture = async (captureId, targetType) => {
    if (desktopPilot) return;
    const capture = quickCaptures.find((item) => item.id === captureId);
    if (!capture) return;

    const caseToUpdate = cases.find(c => c.id === capture.caseId);
    if (!caseToUpdate) {
      showAppNotice("error", "Could not find the case for this quick capture.");
      return;
    }
    let updatedCapture = markQuickCaptureConverted(capture, targetType);
    
    const result = convertQuickCaptureToRecord(caseToUpdate, capture, targetType);
    const updatedCase = result.case;
    updatedCapture = result.capture;

    try {
      await saveCase(updatedCase);
      setCases((prev) =>
        prev.map((c) =>
          c.id === capture.caseId ? updatedCase : c
        )
      );
      setQuickCaptures((prev) =>
        prev.map((item) =>
          item.id === captureId ? updatedCapture : item
        )
      );
    } catch (error) {
      console.error("Failed to save case after conversion", error);
      showAppNotice("error", error.message || "Could not convert this quick capture.");
    }
  };

  const archiveCapture = (captureId) => {
    if (desktopPilot) { showAppNotice("warning", "Not enabled in this desktop integration test."); return; }
    setQuickCaptures((prev) =>
      prev.map((item) => (item.id === captureId ? archiveQuickCapture(item) : item))
    );
  };

  const folderTiles = caseFolders.map((folder) => ({
    ...folder,
    count: getFolderCaseCount(folder.id),
    lastActivity: formatFolderLastActivity(folder.id),
    lastActivityTimestamp: getFolderLastActivityTimestamp(folder.id),
  })).sort((a, b) => {
    if (folderSort === "name") {
      return String(a?.name || "").localeCompare(String(b?.name || ""));
    }
    if (folderSort === "count") {
      if (b.count !== a.count) return b.count - a.count;
      return String(a?.name || "").localeCompare(String(b?.name || ""));
    }
    if (b.lastActivityTimestamp !== a.lastActivityTimestamp) {
      return b.lastActivityTimestamp - a.lastActivityTimestamp;
    }
    return String(a?.name || "").localeCompare(String(b?.name || ""));
  });

  const renderFolderTiles = () => (
    <section className="case-folder-panel rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm print:hidden">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Folders</h2>
          <p className="mt-1 text-lg font-semibold text-neutral-900">
            {activeFolderName}
          </p>
          <p className="mt-1 text-xs leading-5 text-neutral-500">
            Choose a folder to browse cases. Folders organize local cases without changing case content.
          </p>
        </div>
        {!desktopReadOnly && <button
          type="button"
          onClick={() => desktopLive ? setDesktopFolderEditor({ folder: null }) : setFolderModalOpen(true)}
          className="case-dashboard-secondary-action inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-semibold text-neutral-800 shadow-sm transition-colors hover:bg-neutral-100"
        >
          {desktopLive ? <Plus className="h-4 w-4" /> : <Settings className="h-4 w-4" />}
          {desktopLive ? "New folder" : "Manage Folders"}
        </button>}
      </div>

      {desktopPilot && <button
        type="button"
        onClick={() => toggleFolderView("all")}
        aria-pressed={activeFolderId === "all"}
        className={`case-folder-card mt-4 flex w-full max-w-xl items-center gap-2.5 rounded-xl border p-3.5 text-left transition-colors ${activeFolderId === "all" ? "case-folder-card-active" : "border-neutral-200 bg-neutral-50 hover:border-neutral-300 hover:bg-white"}`}
      >
        <FolderOpen className="h-5 w-5 shrink-0" />
        <span className="min-w-0 flex-1 text-base font-semibold">All Cases</span>
        <span className="text-xs">{cases.length} {cases.length === 1 ? "case" : "cases"}</span>
      </button>}

      <button
        type="button"
        onClick={() => toggleFolderView("unfiled")}
        className={`case-folder-card mt-4 flex w-full max-w-xl items-start gap-2.5 rounded-xl border p-3.5 text-left transition-colors ${
          activeFolderId === "unfiled"
            ? "border-lime-500 bg-lime-50 shadow-[0_0_0_1px_rgba(132,204,22,0.2)]"
            : "border-neutral-200 bg-neutral-50 hover:border-neutral-300 hover:bg-white"
        }`}
      >
        <FolderOpen className={`mt-0.5 h-5 w-5 shrink-0 ${activeFolderId === "unfiled" ? "text-lime-700" : "text-neutral-500"}`} />
        <div className="min-w-0 flex-1">
          <span className="text-base font-semibold leading-5 text-neutral-900">Inbox</span>
          <p className="mt-1 text-xs leading-5 text-neutral-500">New cases start here</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-neutral-500">
            <span className="rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[11px] font-medium text-neutral-700">
              {getFolderCaseCount("unfiled")} case{getFolderCaseCount("unfiled") === 1 ? "" : "s"}
            </span>
            <span>Last activity: {formatFolderLastActivity("unfiled")}</span>
          </div>
        </div>
      </button>

      <div className="mt-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-sm font-bold text-neutral-900">Custom folders</h3>
          <label className="flex w-full items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1 text-xs font-semibold text-neutral-600 sm:w-auto">
            Sort
            <select
              value={folderSort}
              onChange={(event) => setFolderSort(event.target.value)}
              className="min-w-0 flex-1 bg-transparent text-xs font-bold text-neutral-800 outline-none sm:w-32"
            >
              <option value="activity">Last activity</option>
              <option value="name">Name</option>
              <option value="count">Case count</option>
            </select>
          </label>
        </div>
        {caseFolders.length === 0 ? (
          <div className="mt-3 rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-600">
            {desktopLive ? "No custom folders. Use New folder to add one." : "Create folders to organize your cases. New cases remain in Inbox until assigned."}
          </div>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {folderTiles.map((folder) => {
          const isActive = activeFolderId === folder.id;
          const FolderIcon = isActive ? FolderOpen : Folder;
          return (
          <div key={folder.id} className={desktopLive ? "relative" : "contents"}>
          <div
            role="button"
            tabIndex={0}
            onClick={() => toggleFolderView(folder.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggleFolderView(folder.id);
              }
            }}
            className={`case-folder-card min-w-0 rounded-xl border p-3.5 text-left transition-colors ${desktopLive && !desktopReadOnly ? "h-full pb-12" : ""} ${folderMenuId === folder.id ? "relative z-20" : ""} ${
              isActive
                ? "case-folder-card-active"
                : "border-neutral-200 bg-neutral-50 hover:border-neutral-300 hover:bg-white"
            }`}
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <FolderIcon
                className={`mt-0.5 h-5 w-5 shrink-0 ${isActive ? "text-lime-700" : "text-neutral-500"}`}
                style={folder.color ? { color: `color-mix(in srgb, ${folder.color} 58%, var(--case-muted))` } : undefined}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-base font-semibold leading-5 text-neutral-900">{folder.name}</div>
                {folder.description ? (
                  <p className="mt-1 line-clamp-2 text-xs leading-5 text-neutral-500">{folder.description}</p>
                ) : null}
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-neutral-500">
                  <span className="rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[11px] font-medium text-neutral-700">
                    {folder.count} case{folder.count === 1 ? "" : "s"}
                  </span>
                  <span>Last activity: {folder.lastActivity}</span>
                </div>
                {!desktopLive && <div className="relative mt-2.5 flex justify-end">
                  <button
                    type="button"
                    ref={folderMenuId === folder.id ? folderMenuTriggerRef : null}
                    aria-label={`Folder actions for ${folder.name}`}
                    aria-expanded={folderMenuId === folder.id}
                    aria-controls={folderMenuId === folder.id ? `folder-actions-${folder.id}` : undefined}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (folderMenuId === folder.id) closeFolderMenu(false);
                      else {
                        setFolderMenuPlacement("below");
                        setFolderMenuId(folder.id);
                      }
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-600 hover:bg-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#86dfcd]"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                  {folderMenuId === folder.id ? (
                    <div
                      id={`folder-actions-${folder.id}`}
                      ref={folderMenuRef}
                      role="menu"
                      aria-label={`Actions for ${folder.name}`}
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => {
                        const items = [...event.currentTarget.querySelectorAll("[data-folder-menu-item]")];
                        const currentIndex = items.indexOf(document.activeElement);
                        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
                          event.preventDefault();
                          const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (currentIndex + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
                          items[nextIndex]?.focus();
                        }
                      }}
                      className={`case-folder-action-menu absolute right-0 z-[60] max-h-[calc(100vh-1rem)] w-44 overflow-y-auto rounded-lg border border-neutral-200 bg-white p-1 shadow-lg ${folderMenuPlacement === "above" ? "bottom-9" : "top-9"}`}
                    >
                      <button type="button" role="menuitem" data-folder-menu-item tabIndex={-1} onClick={() => { renameFolderFromDashboard(folder); closeFolderMenu(false); }} className="w-full rounded-md px-2.5 py-2 text-left text-xs font-medium text-neutral-700">Rename</button>
                      <label role="menuitem" data-folder-menu-item tabIndex={-1} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.currentTarget.querySelector("input")?.click(); } }} className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-xs font-medium text-neutral-700">
                        Color
                        <input type="color" aria-label={`Color for ${folder.name}`} tabIndex={-1} value={/^#[0-9a-f]{6}$/i.test(folder.color || "") ? folder.color : "#737373"} onChange={(event) => updateFolder(folder.id, { color: event.target.value })} className="h-5 w-6 rounded border border-neutral-200 bg-white p-0" />
                      </label>
                      <button type="button" role="menuitem" data-folder-menu-item tabIndex={-1} onClick={() => { closeFolderMenu(false); deleteFolder(folder.id); }} className="folder-menu-delete w-full rounded-md px-2.5 py-2 text-left text-xs font-medium">Delete</button>
                    </div>
                  ) : null}
                </div>}
              </div>
            </div>
          </div>
          {desktopLive && !desktopReadOnly && <button type="button"
            aria-label={`Rename folder ${folder.name}`}
            onClick={() => setDesktopFolderEditor({ folder })}
            className="absolute bottom-3 right-3 rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-xs font-semibold text-neutral-700 hover:bg-neutral-100">
            Rename
          </button>}
          </div>
          );
            })}
          </div>
        )}
      </div>
    </section>
  );

  const renderEmptyState = () => (
    <div className="space-y-6">
      {renderFolderTiles()}
      <div className="grid gap-6 lg:grid-cols-12">
      <section className="space-y-6 lg:col-span-8">
        <div className="rounded-3xl border border-neutral-200 bg-white p-5 shadow-sm">
          <h2 className="mb-4 text-xl font-semibold">Getting Started</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {setupSteps.map((s) => (
              <div key={s.step} className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                <div className="font-semibold">{s.title}</div>
                <p className="mt-1 text-sm text-neutral-600">{s.text}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-3xl border border-neutral-200 bg-white p-5 shadow-sm">
          <h2 className="mb-4 text-xl font-semibold">Choose Your First Case</h2>
          <p className="mb-4 text-sm text-neutral-600">Users can start from a generic template, rename it, keep it as-is, or create a completely custom case name and category.</p>
          <div className="grid gap-4 md:grid-cols-2">
            {starterCases.map((c) => (
              <div key={c.name} className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                <div className="font-semibold">{c.name}</div>
                <p className="mt-1 text-sm text-neutral-600">{c.hint}</p>
                <button onClick={() => createDefaultCase()} className="mt-3 w-full rounded-xl bg-neutral-700 py-2 text-white">
                  Start
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>

      <aside className="lg:col-span-4">
        <div className="rounded-3xl border border-neutral-200 bg-white p-5 shadow-sm">
          <h2 className="text-xl font-semibold">Empty State</h2>
          <p className="mt-2 text-sm text-neutral-600">Create your first case to begin.</p>
        </div>
      </aside>
      </div>
    </div>
  );

  const renderCaseList = () => {
    if (loadingCases) {
      return <div className="p-4 text-center text-neutral-500">Loading cases...</div>;
    }

    if (cases.length === 0) {
      return <div className="p-4 text-center text-neutral-500">No cases yet. Create your first case.</div>;
    }

    return (
      <div className="grid gap-6">
        {renderFolderTiles()}
        {!activeFolderId ? (
          <div className="rounded-2xl border border-dashed border-neutral-300 bg-neutral-50 p-5 text-sm text-neutral-600">
            Select a folder to view its cases.
          </div>
        ) : (
          <>
            <div
              className="rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm"
              style={selectedFolderHeaderStyle}
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-xl font-semibold text-neutral-900 sm:text-2xl">Cases in {activeFolderName}</h2>
                  {activeCustomFolder ? (
                    <span
                      className="inline-flex h-2.5 w-2.5 rounded-full border"
                      style={selectedFolderBadgeStyle}
                      aria-hidden="true"
                    />
                  ) : null}
                </div>
                <p className="mt-1 text-sm text-neutral-500">
                  {getFolderCaseCount(activeFolderId)} case{getFolderCaseCount(activeFolderId) === 1 ? "" : "s"} | Last activity: {formatFolderLastActivity(activeFolderId)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label
                  className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1 text-xs font-semibold text-neutral-600"
                  style={selectedFolderControlStyle}
                >
                  Sort
                  <select
                    value={caseSort}
                    onChange={(event) => setCaseSort(event.target.value)}
                    className="bg-transparent text-xs font-bold text-neutral-800 outline-none"
                  >
                    <option value="updated">Last updated</option>
                    <option value="created">Created date</option>
                    <option value="title">Title</option>
                  </select>
                </label>
                <div
                  className="rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-sm font-semibold text-neutral-500"
                  style={selectedFolderBadgeStyle}
                >
                  Showing {caseListItems.length}
                </div>
              </div>
              </div>
            </div>
            {caseListItems.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-neutral-300 bg-neutral-50 p-6 text-sm text-neutral-600">
            <div className="font-semibold text-neutral-800">No cases in {activeFolderName}.</div>
            {!desktopLive && <p className="mt-1 text-sm text-neutral-500">Move an existing case here or create a new case and assign it to this folder.</p>}
          </div>
        ) : (
          caseListItems.map((c) => {
            const isMostRecent = c.id === mostRecentlyUpdatedCaseId;
            const isFocusedCaseCard = isMostRecent || c.id === selectedCaseId;
            const caseIsLocked = isCasePinLocked(c);
            const focusText = caseIsLocked
              ? "Unlock to view this case."
              : String(c.actionSummary?.currentFocus || "").trim() || getCaseFallbackFocus(c);
            const primaryActionLabel = caseIsLocked ? "Unlock" : (c.id === selectedCaseId || isMostRecent ? "Continue" : "Open");
            const caseMetadata = getCaseListMetadata(c);
            const createdLabel = getCaseCreatedLabel(c);

            return (
              <div
                key={c.id}
                onClick={() => openCase(c.id)}
                className={`case-management-card flex flex-col gap-3 rounded-2xl border bg-white p-4 shadow-sm cursor-pointer transition-colors hover:border-neutral-300 lg:flex-row lg:items-start lg:justify-between ${
                  isMostRecent && !activeCustomFolder
                    ? "border-lime-300 bg-lime-50/30 shadow-[0_0_0_1px_rgba(163,230,53,0.35)]"
                    : "border-neutral-200"
                }`}
                style={activeCustomFolder && isFocusedCaseCard ? selectedFolderCaseHighlightStyle : undefined}
              >
                <div className="min-w-0 flex-1">
                  <div className="min-w-0 break-words text-lg font-semibold leading-snug text-neutral-900">{caseIsLocked ? "Locked Case" : c.name}</div>
                  {!caseIsLocked && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-neutral-500">
                      <span className="text-neutral-600">{c.category || "Uncategorized"}</span>
                      <span>Folder: {getCaseFolderName(c)}</span>
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {!caseIsLocked && isMostRecent && (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                          activeCustomFolder
                            ? "text-neutral-800"
                            : "border-lime-300 bg-lime-100 text-lime-700"
                        }`}
                        style={activeCustomFolder ? selectedFolderBadgeStyle : undefined}
                      >
                        Most Recent
                      </span>
                    )}
                    {caseIsLocked && (
                      <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-blue-700">
                        PIN Locked
                      </span>
                    )}
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${getCaseStatusClasses(c.status)}`}>
                      {formatCaseStatus(c.status)}
                    </span>
                  </div>
                  {!caseIsLocked && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {caseMetadata.map((item) => (
                        <span key={item} className="case-metadata-chip rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[11px] font-medium text-neutral-600">
                          {item}
                        </span>
                      ))}
                    </div>
                  )}
                  {!caseIsLocked && (
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-normal text-neutral-500">
                      <span>Last updated {formatCaseLastUpdated(c)}</span>
                      {createdLabel ? <span>Created {createdLabel}</span> : null}
                    </div>
                  )}
                  <div className="mt-2.5">
                    <div className="text-xs font-medium text-neutral-500">
                      {caseIsLocked ? "Privacy" : "Current Focus"}
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-sm leading-5 text-neutral-700">
                      {focusText}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2 self-start lg:max-w-xs lg:justify-end">
                  {(!desktopLive || (!desktopReadOnly && !c.privacyLock?.pin)) && <label
                    onClick={(e) => e.stopPropagation()}
                    className="flex min-w-[8.5rem] items-center gap-1.5 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1 text-[11px] font-bold text-neutral-600"
                  >
                    Folder
                    <select
                      value={effectiveCaseFolderId(c, caseFolders)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        e.stopPropagation();
                        moveCaseToFolder(c, e.target.value);
                      }}
                      className="min-w-0 flex-1 bg-transparent text-[11px] font-bold text-neutral-800 outline-none"
                    >
                      <option value="unfiled">Inbox</option>
                      {caseFolders.map((folder) => (
                        <option key={folder.id} value={folder.id}>{folder.name}</option>
                      ))}
                    </select>
                  </label>}
                  <button
                    onClick={(e) => { e.stopPropagation(); openCase(c.id); }}
                    className="case-primary-action rounded-xl border border-lime-500 bg-white px-4 py-2 text-sm font-semibold text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors"
                  >
                    {primaryActionLabel}
                  </button>
                  {!desktopLive && <button
                    onClick={(e) => { e.stopPropagation(); handleDeleteCase(c.id); }} 
                    className="rounded-xl border border-lime-500 bg-white px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-red-50 hover:text-red-600 hover:border-red-200 shadow-[0_2px_4px_rgba(60,60,60,0.2)] transition-colors"
                  >
                    Delete
                  </button>}
                </div>
              </div>
            );
          })
        )}
          </>
        )}
      </div>
    );
  };

  const renderReviewQueue = () => {
    if (!reviewQueue.length) {
      return (
        <div className="rounded-2xl border border-dashed border-neutral-300 bg-neutral-50 p-5 text-sm text-neutral-600">
          No quick captures waiting for review. Use Quick Capture when something happens fast, then sort it later here.
        </div>
      );
    }

    return (
      <div className="space-y-4">
        {reviewQueue.map((item) => (
          <div key={item.id} className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <div className="font-semibold">{item.title}</div>
                <div className="mt-1 text-sm text-neutral-600">{item.caseName} • {item.date}</div>
                {item.note ? <p className="mt-3 text-sm text-neutral-700">{item.note}</p> : null}
              </div>
              <span className="rounded-full border border-lime-300 bg-lime-50 px-3 py-1 text-xs font-medium text-neutral-700">
                Unreviewed
              </span>
            </div>
            <AttachmentPreview 
              attachments={item.attachments || []}
              imageCache={imageCache}
              onPreview={setPreviewFile}
            />
            <div className="mt-4 flex flex-wrap gap-2">
              <button onClick={() => convertCapture(item.id, "evidence")} className="rounded-xl border border-lime-500 bg-white px-3 py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">Save as Evidence</button>
              <button onClick={() => convertCapture(item.id, "incidents")} className="rounded-xl border border-lime-500 bg-white px-3 py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">Save as Incident</button>
              <button onClick={() => convertCapture(item.id, "strategy")} className="rounded-xl border border-lime-500 bg-white px-3 py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">Save as Strategy</button>
              <button onClick={() => archiveCapture(item.id)} className="rounded-xl border border-lime-500 bg-white px-3 py-2 text-xs font-medium text-neutral-700 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">Archive</button>
            </div>
          </div>
        ))}
      </div>
    );
  };

  const backupStatus = getBackupStatus(lastBackupMeta);
  const compactBackupStatus = desktopPilot ? { label: desktopLive ? "Encrypted workspace" : "Encrypted checkpoint in dashboard", className: "" } : getCompactBackupStatus(lastBackupMeta);
  const backupTimestampLabel = formatBackupMetaTimestamp(lastBackupMeta);
  const currentOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const isLocalhostOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|$)/i.test(currentOrigin);
  const appLockCorrupt = Boolean(appLockState.corrupt);
  const appLockEnabled = Boolean(appLockState.enabled && !appLockCorrupt);
  const appLocked = appLockEnabled && !appUnlocked;
  const appLockStatusLabel = appLockCorrupt ? "Corrupted" : appLockEnabled ? "Enabled" : "Disabled";
  const diagnosticCaseCount = storageDiagnostics?.recordCounts?.cases;
  const backupNeedsAttention = !hasRecentFullBackupMeta(lastBackupMeta);
  const onCaseListPage = !selectedCase && !selectedCaseRequiresPin;
  const rescueSnapshotCanRestore = Boolean(rescueSnapshot?.available && rescueSnapshot.caseCount > 0 && !rescueSnapshot.corrupt);
  const rescueSnapshotCorrupt = Boolean(rescueSnapshot?.corrupt);
  const showRescueSnapshotRecovery = onCaseListPage && !rescueSnapshotRecoveryIgnored && diagnosticCaseCount === 0 && rescueSnapshotCanRestore;
  const showRecoveryPanel = !desktopPilot && onCaseListPage && (showRescueSnapshotRecovery || backupNeedsAttention || diagnosticCaseCount === 0 || !!emptyDbWarning);
  const recoveryMessage = showRescueSnapshotRecovery
    ? "IndexedDB is empty, but a Rescue Snapshot exists."
    : diagnosticCaseCount === 0 || emptyDbWarning
    ? (emptyDbWarning || EMPTY_DB_WARNING_MESSAGE)
    : "Full app backup is missing or older than 24 hours. Download a fresh backup before import, restore, or larger edits.";
  const rescueSnapshotStatusLabel = rescueSnapshotCorrupt
    ? "Rescue Snapshot unavailable/corrupt"
    : rescueSnapshotCanRestore
      ? `Available: ${rescueSnapshot.caseCount} case${rescueSnapshot.caseCount === 1 ? "" : "s"}, ${rescueSnapshot.folderCount || 0} folder${(rescueSnapshot.folderCount || 0) === 1 ? "" : "s"}, ${rescueSnapshot.imageCount || 0} image${(rescueSnapshot.imageCount || 0) === 1 ? "" : "s"}`
      : "No Rescue Snapshot available";
  const rescueSnapshotTimestampLabel = rescueSnapshot?.timestamp
    ? new Date(rescueSnapshot.timestamp).toLocaleString()
    : "";
  const documentModalFooter = documentDiscardPromptOpen ? (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" role="alert">
      <p className="text-sm text-amber-100">Discard unsaved changes? This document has not been saved.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setDocumentDiscardPromptOpen(false)} className="proveit-record-secondary-action">Keep editing</button>
        <button type="button" onClick={closeDocumentModal} className="proveit-record-danger-action">Discard changes</button>
      </div>
    </div>
  ) : (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" onClick={saveDocumentEntry} disabled={documentBusy} className="proveit-record-primary-action">{documentBusy ? "Working…" : documentModalMode === "record" ? "Save record" : "Save document"}</button>
      <button type="button" onClick={requestCloseDocumentModal} disabled={documentBusy} className="proveit-record-secondary-action">Cancel</button>
    </div>
  );
  const ledgerModalFooter = ledgerDiscardPromptOpen ? (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" role="alert">
      <p className="text-sm text-amber-100">Discard unsaved changes? This ledger entry has not been saved.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setLedgerDiscardPromptOpen(false)} className="proveit-record-secondary-action">Keep editing</button>
        <button type="button" onClick={closeLedgerModal} className="proveit-record-danger-action">Discard changes</button>
      </div>
    </div>
  ) : (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" onClick={saveLedgerEntry} className="proveit-record-primary-action">Save entry</button>
      <button type="button" onClick={requestCloseLedgerModal} className="proveit-record-secondary-action">Cancel</button>
    </div>
  );

  if (appLockCorrupt) {
    return (
      <div className="proveit-app-lock-screen flex min-h-screen items-center justify-center p-4">
        <div className="proveit-app-lock-panel proveit-app-lock-corrupt-panel w-full max-w-md rounded-2xl border p-6 shadow-xl">
          <div className="text-[10px] font-bold uppercase tracking-wider text-red-700">App Lock Warning</div>
          <h1 className="mt-2 text-2xl font-semibold">App lock settings are corrupted</h1>
          <p className="mt-3 text-sm leading-6 text-neutral-700">
            ProveIt cannot verify the saved App Lock settings. Resetting App Lock does not delete cases, folders, images, or backups.
          </p>
          <p className="mt-3 text-sm leading-6 text-neutral-700">
            App Lock is a privacy screen. It does not encrypt stored data.
          </p>
          <button
            type="button"
            onClick={resetCorruptAppLock}
            className="mt-5 w-full rounded-lg border border-red-600 bg-red-600 px-3 py-2 text-sm font-bold text-white hover:bg-red-700"
          >
            Reset App Lock Settings
          </button>
        </div>
      </div>
    );
  }

  if (appLocked) {
    return (
      <div className="proveit-app-lock-screen flex min-h-screen items-center justify-center p-4">
        <div className="proveit-app-lock-panel w-full max-w-md rounded-2xl border p-6 shadow-xl">
          <div className="flex items-center gap-3">
            <div className="proveit-app-lock-mark inline-flex h-10 w-10 items-center justify-center rounded-xl border">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <div className="proveit-pin-eyebrow">App Lock</div>
              <h1 className="text-xl font-semibold">ProveIt is locked</h1>
            </div>
          </div>
          <p className="mt-4 text-sm leading-6 text-neutral-700">
            Enter your App Lock PIN to view cases, folders, diagnostics, and backups.
          </p>
          <form onSubmit={handleUnlockApp} className="mt-5 space-y-4">
            <label className="block">
              <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">App PIN</span>
              <input
                type="password"
                inputMode="numeric"
                autoFocus
                value={appUnlockPin}
                onChange={(event) => {
                  setAppUnlockPin(sanitizeAppPinInput(event.target.value));
                  setAppUnlockError("");
                }}
                placeholder="Enter 4 to 8 digits"
                className="proveit-pin-input w-full rounded-xl border p-3"
              />
            </label>
            {appUnlockError ? (
              <div className="proveit-pin-error rounded-lg border p-3 text-sm font-medium" role="alert">
                {appUnlockError}
              </div>
            ) : null}
            <button
              type="submit"
              className="proveit-pin-primary-action w-full"
            >
              Unlock App
            </button>
          </form>
          <p className="mt-4 text-xs leading-5 text-neutral-500">
            App Lock is a privacy screen. It does not encrypt stored data.
          </p>
        </div>
      </div>
    );
  }

  const sidebarItems = desktopLive ? [
    { label: "Cases", icon: FolderOpen, onClick: () => navigateDashboard("all"), active: onCaseListPage },
  ] : [
    { label: "Home", icon: House, onClick: () => navigateDashboard(), active: onCaseListPage && (!activeFolderId || activeFolderId === "all") },
    { label: "Folders", icon: Folder, onClick: () => navigateDashboard(), active: onCaseListPage && (!activeFolderId || activeFolderId === "all") },
    { label: "Export / Import", icon: Download, onClick: () => { setExportImportOpen(true); setMobileSidebarOpen(false); } },
    { label: "Settings", icon: Settings, onClick: () => { setSettingsOpen(true); setMobileSidebarOpen(false); } },
  ].filter(item => !desktopPilot || !["Export / Import", "Settings"].includes(item.label));

  return (
    <div data-theme="dark" className={`proveit-dark-shell min-h-screen ${onCaseListPage ? "case-dashboard-shell" : ""}`}>
      <button type="button" aria-label="Open navigation" onClick={() => setMobileSidebarOpen(true)} className="proveit-mobile-menu print:hidden"><Menu className="h-5 w-5" /></button>
      {mobileSidebarOpen ? <button type="button" aria-label="Close navigation" onClick={() => setMobileSidebarOpen(false)} className="proveit-sidebar-scrim print:hidden" /> : null}
      <aside className={`proveit-sidebar print:hidden ${sidebarCollapsed ? "is-collapsed" : ""} ${mobileSidebarOpen ? "is-mobile-open" : ""}`} aria-label="Primary navigation">
        <div className="proveit-sidebar-brand">
          <div className="proveit-brand-lockup">
            <span className="proveit-brand-mark"><ProveItMark /></span>
            <div className="proveit-brand-copy">
              <span className="proveit-brand-wordmark">Prove<span>It</span></span>
              <span className="proveit-brand-caption">Case intelligence</span>
            </div>
          </div>
          <button type="button" onClick={() => setSidebarCollapsedPreference(!sidebarCollapsed)} className="proveit-sidebar-collapse" aria-label={sidebarCollapsed ? "Expand navigation" : "Collapse navigation"}>{sidebarCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}</button>
        </div>
        {!desktopReadOnly && <div className="proveit-sidebar-new-case-wrap">
          <button
            type="button"
            title={sidebarCollapsed ? "New Case" : undefined}
            aria-label="New Case"
            disabled={desktopReadOnly || (desktopPilot && (loadingCases || caseLoadError))}
            onClick={() => { openCreateCaseModal(); setMobileSidebarOpen(false); }}
            className="proveit-sidebar-new-case"
          >
            <Plus className="h-[18px] w-[18px] shrink-0" strokeWidth={2.25} />
            <span>New Case</span>
          </button>
        </div>}
        <nav className="proveit-sidebar-nav">
          {sidebarItems.map((item) => {
            const SidebarIcon = item.icon;
            return <button key={item.label} type="button" title={sidebarCollapsed ? item.label : undefined} onClick={item.onClick} className={`proveit-sidebar-link ${item.active ? "is-active" : ""}`}><SidebarIcon className="h-[18px] w-[18px] shrink-0" /><span>{item.label}</span></button>;
          })}
        </nav>
        <div className="proveit-sidebar-footer">
          {desktopLive ? (
            <button type="button" title="Lock workspace and return to backups" onClick={async () => {
              try { await returnToSecureDashboard(); } catch { showAppNotice("warning", "Could not return automatically. Close the case window to lock the workspace."); }
            }} className="proveit-sidebar-link"><Lock className="h-[18px] w-[18px] shrink-0" /><span>Workspace &amp; backups</span></button>
          ) : <button type="button" disabled={desktopPilot} title={sidebarCollapsed ? "Lock App" : undefined} onClick={appLockEnabled ? lockApp : () => { setSettingsOpen(true); setMobileSidebarOpen(false); }} className="proveit-sidebar-link"><Lock className="h-[18px] w-[18px] shrink-0" /><span>Lock App</span></button>}
          <p><span className="proveit-sidebar-status-dot" /> <span>Local and offline</span></p>
        </div>
      </aside>
      <main className="proveit-main">
      {desktopPilot && <section className="mb-4 rounded-lg border border-amber-500 bg-amber-950 p-3 text-sm text-amber-100" role="note">
        {desktopLive ? <><strong>Encrypted workspace.</strong> Edit incidents, evidence, documents, parties, Strategy records and manual Ledger entries. Reviewed GPT updates support incidents and evidence. Tracking records, additional editing and removal of originals are not yet enabled.</> : desktopReadOnly ? <><strong>Encrypted workspace — read only.</strong> Browse your migrated cases and verified raster images. Existing records, originals and relationships cannot be changed. Full document preview, downloads, editing and capture are not enabled. Navigation and layout are session-only. Closing this window locks the workspace.</> : <><strong>Encrypted desktop integration test — generated data only.</strong> Create or edit generated cases, folders, incidents, evidence, documents, parties, strategy and ledger entries with names or titles beginning “Generated” or “Test”. Select generated sample files for attachments. Arbitrary files, deletions, other writes and browser backups are disabled. Navigation is saved; layout preferences are session-only. Close this window to lock or back up using the secure dashboard.</>}
      </section>}
      {appNotice ? (
        <div
          className="proveit-app-notification fixed right-3 top-3 z-[120] w-[calc(100%-1.5rem)] max-w-md sm:right-4 sm:top-4 sm:w-full"
          role={appNoticeTone === "error" ? "alert" : "status"}
          aria-atomic="true"
        >
          <div
            className={`proveit-app-notification-panel proveit-app-notification-${appNoticeTone}`}
          >
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1 break-words text-sm font-medium leading-6">{appNotice.message}</div>
              <button
                type="button"
                onClick={() => setAppNotice(null)}
                className="proveit-app-notification-dismiss"
                aria-label="Dismiss notification"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {riskyActionGuardOpen ? (
        <DialogShell
          title="Full App Backup Recommended"
          description={RISKY_ACTION_BACKUP_MESSAGE}
          width="compact"
          layer="priority"
          onRequestClose={() => closeRiskyActionGuard(false)}
          dismissOnBackdrop={false}
          initialFocusRef={riskyActionBackupButtonRef}
          className="proveit-backup-recommendation-dialog"
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <button
                ref={riskyActionBackupButtonRef}
                type="button"
                onClick={handleRiskyActionDownloadBackup}
                className="proveit-backup-recommendation-primary-action"
              >
                Download Full Backup
              </button>
              <button
                type="button"
                onClick={() => closeRiskyActionGuard(true)}
                className="proveit-backup-recommendation-warning-action"
              >
                Continue Anyway
              </button>
              <button
                type="button"
                onClick={() => closeRiskyActionGuard(false)}
                className="proveit-backup-recommendation-secondary-action"
              >
                Cancel
              </button>
            </div>
          }
        >
          <p className="proveit-backup-recommendation-copy text-sm leading-6">
            A current full backup gives you a recoverable copy before this operation continues.
          </p>
        </DialogShell>
      ) : null}
      {!desktopPilot && exportImportOpen ? (
        <DialogShell
          title="Export & Import"
          description="Back up, export, or import local browser data."
          width="wide"
          layer="utility"
          onRequestClose={requestExportImportClose}
          dismissOnBackdrop={false}
          initialFocusRef={exportImportBackupButtonRef}
          className="proveit-utility-dialog proveit-export-import-dialog"
        >
          <div className="proveit-export-import-sections">
            <section className="proveit-export-import-section rounded-xl border border-neutral-200 bg-white">
              <button type="button" className="proveit-export-import-section-trigger" aria-expanded={exportImportExpandedSection === "backup"} aria-controls="export-import-section-backup" onClick={() => toggleExportImportSection("backup")}>
                <span className="proveit-export-import-section-heading"><Download className="h-4 w-4" aria-hidden="true" /><span><span className="proveit-export-import-section-title">Backup &amp; Export</span><span className="proveit-export-import-section-description">Create recoverable backups or analysis-only exports.</span></span></span>
                <span className="proveit-export-import-section-trailing"><span className={`proveit-settings-status ${backupStatus.className}`}>{backupStatus.label}</span><ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${exportImportExpandedSection === "backup" ? "rotate-90" : ""}`} aria-hidden="true" /></span>
              </button>
              <div id="export-import-section-backup" hidden={exportImportExpandedSection !== "backup"} className="proveit-export-import-section-content">
                <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-600">
                  <div>Last Full App Backup: <span className="font-semibold text-neutral-800">{backupTimestampLabel}</span></div>
                  {lastBackupMeta?.exportType === "FULL_BACKUP_ALL" ? <><div className="mt-1">Cases: {lastBackupMeta.caseCount ?? 0} | Quick captures: {lastBackupMeta.quickCaptureCount ?? 0} | Folders: {lastBackupMeta.folderCount ?? 0}</div><div className={`mt-1 font-semibold ${lastBackupMeta.complete === false ? "text-red-700" : "text-neutral-700"}`}>Attachment binaries: {lastBackupMeta.binaryData?.included ?? 0} included / {lastBackupMeta.binaryData?.expected ?? 0} expected; {lastBackupMeta.binaryData?.missing ?? 0} missing{lastBackupMeta.binaryData?.failed ? ` (${lastBackupMeta.binaryData.failed} retrieval or validation failure${lastBackupMeta.binaryData.failed === 1 ? "" : "s"})` : ""}. {lastBackupMeta.empty ? "Empty — no case data was backed up." : lastBackupMeta.complete === true ? "All referenced binaries included; saved file not independently verified." : lastBackupMeta.complete === false ? "Partial — not a complete recoverable backup." : "Completeness was not verified."}</div></> : null}
                </div>
                <p className="mt-3 text-xs leading-5 text-neutral-500">A complete Full App Backup is importable and includes all cases, quick captures, folders, and referenced attachment binaries.</p>
                <div className="mt-4 grid gap-2 sm:grid-cols-2"><button type="button" ref={exportImportBackupButtonRef} onClick={handleFullBackup} disabled={importBusy} className="proveit-modal-action proveit-modal-action-primary inline-flex w-full items-center justify-center gap-2"><Download className="h-4 w-4" />Full App Backup</button>{selectedCase ? <button type="button" onClick={exportSelectedCaseBackup} disabled={selectedCaseRequiresPin || importBusy} className="proveit-modal-action proveit-modal-action-secondary inline-flex w-full items-center justify-center gap-2"><Download className="h-4 w-4" />Selected Case Backup</button> : null}</div>
                <div className="proveit-export-import-analysis mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3"><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="text-sm font-bold text-neutral-900">Analysis exports</h3><p className="mt-1 text-xs leading-5 text-neutral-500">For AI or analytical review only. These files are non-importable and do not preserve attachment payloads.</p></div><span className="proveit-settings-status border-amber-200 bg-amber-50 text-amber-800">Not a backup</span></div><div className="mt-3 flex flex-col gap-2 sm:flex-row"><button type="button" onClick={() => selectedCase && exportCaseReasoningExport(selectedCase.id)} disabled={!selectedCase || selectedCaseRequiresPin || importBusy} className="proveit-modal-action proveit-modal-action-secondary inline-flex w-full items-center justify-center gap-2 sm:w-auto"><FileJson className="h-4 w-4" />Reasoning Export</button><button type="button" onClick={() => selectedCase && exportCaseReasoningExportV3(selectedCase.id)} disabled={!selectedCase || selectedCaseRequiresPin || importBusy} className="proveit-modal-action proveit-modal-action-primary inline-flex w-full items-center justify-center gap-2 sm:w-auto"><FileJson className="h-4 w-4" />Reasoning Export v3 — Structured Strategy and To Watch</button></div></div>
              </div>
            </section>

            <section className="proveit-export-import-section rounded-xl border border-neutral-200 bg-white">
              <button type="button" className="proveit-export-import-section-trigger" aria-expanded={exportImportExpandedSection === "restore"} aria-controls="export-import-section-restore" onClick={() => toggleExportImportSection("restore")}>
                <span className="proveit-export-import-section-heading"><Upload className="h-4 w-4" aria-hidden="true" /><span><span className="proveit-export-import-section-title">Restore or Merge a Backup</span><span className="proveit-export-import-section-description">Import an existing backup into local browser storage.</span></span></span>
                <ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${exportImportExpandedSection === "restore" ? "rotate-90" : ""}`} aria-hidden="true" />
              </button>
              <div id="export-import-section-restore" hidden={exportImportExpandedSection !== "restore"} className="proveit-export-import-section-content">
                <div className="proveit-export-import-warning rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-800">Import changes local browser data. A current complete Full App Backup is required first. Cases and records merge by ID: omitted fields and local-only records are kept, while supplied fields—including explicit empty values—replace current values. Imports do not compare timestamps or resolve conflicts.</div>
                <p className="mt-3 text-xs leading-5 text-neutral-500">Choose a backup to validate it first. No local data changes until you explicitly confirm import.</p>
                <input ref={importFileInputRef} type="file" disabled={desktopPilot} accept="application/json,.json" className="sr-only" onChange={importData} />
                <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center"><button type="button" onClick={() => importFileInputRef.current?.click()} disabled={importBusy || importConfirmationRef.current} aria-describedby="export-import-file-status" className="proveit-modal-action proveit-modal-action-primary inline-flex w-full items-center justify-center gap-2 sm:w-auto"><Upload className="h-4 w-4" />{importBusy ? "Importing Backup JSON…" : "Choose Backup JSON"}</button>{importSelectedFileName ? <p className="text-xs text-neutral-500">Selected file: <span className="font-semibold text-neutral-800">{importSelectedFileName}</span></p> : null}</div>
                <p id="export-import-file-status" className={`proveit-export-import-status is-${exportImportStatus.tone}`} role="status" aria-live="polite">{exportImportStatus.message || "No backup file selected."}</p>
                {importPreview ? <div className="proveit-import-preview" aria-live="polite">
                  <div className="proveit-import-preview-heading"><div><h3>Review selected backup</h3><p>Only summary information is shown here. Case contents are not displayed.</p></div><span className={`proveit-settings-status ${importPreview.summary.ok ? "border-teal-700 bg-teal-950 text-teal-100" : "border-red-700 bg-red-950 text-red-100"}`}>{importPreview.summary.ok ? "Validated" : "Not importable"}</span></div>
                  <dl className="proveit-import-preview-facts"><div><dt>File</dt><dd>{importPreview.fileName}</dd></div><div><dt>Size</dt><dd>{formatImportFileSize(importPreview.fileSize)}</dd></div><div><dt>Format</dt><dd>{importPreview.summary.format?.label || "Unsupported or invalid backup"}</dd></div></dl>
                  {!importPreview.summary.ok ? <div className="proveit-import-preview-error" role="alert">{importPreview.summary.validation?.reason || "This file cannot be imported."}</div> : <>
                    <div className="proveit-import-preview-grid"><div><span>Incoming cases</span><strong>{importPreview.summary.cases.incomingCount}</strong></div><div><span>New cases</span><strong>{importPreview.summary.cases.newCount}</strong></div><div><span>Matching cases</span><strong>{importPreview.summary.cases.matchingCount}</strong></div><div><span>Untouched cases</span><strong>{importPreview.summary.cases.untouchedCount}</strong></div><div><span>Existing cases that may change</span><strong>{importPreview.summary.cases.changedExistingCount}</strong></div></div>
                    <div className="proveit-import-preview-detail"><h4>Incoming records</h4><div className="proveit-import-preview-records">{Object.entries(importPreview.summary.records).filter(([, counts]) => counts.additions || counts.matching).map(([type, counts]) => <div key={type}><span>{type}</span><strong>+{counts.additions} new · {counts.matching} matching</strong></div>)}</div></div>
                    <div className="proveit-import-preview-detail"><h4>Attachments and supporting data</h4><p>{importPreview.summary.attachments.referenceCount} attachment reference{importPreview.summary.attachments.referenceCount === 1 ? "" : "s"}; {importPreview.summary.attachments.embeddedPayloadReferenceCount} embedded binary payload{importPreview.summary.attachments.embeddedPayloadReferenceCount === 1 ? "" : "s"}.</p><p>{importPreview.summary.attachments.declared ? `Declared binaries: ${importPreview.summary.attachments.declared.included ?? "unknown"} included / ${importPreview.summary.attachments.declared.expected ?? "unknown"} expected; ${importPreview.summary.attachments.declared.missing ?? "unknown"} missing.` : "Attachment completeness was not declared."} Declared completeness does not guarantee restoration success.</p><p>Folders supplied: {importPreview.summary.folders.suppliedCount}. Quick captures supplied: {importPreview.summary.quickCaptures.suppliedCount}{importPreview.summary.quickCaptures.willImport ? "." : " (not imported by a selected-case backup)."}</p></div>
                    {importPreview.summary.warnings.length > 0 ? <ul className="proveit-import-preview-warnings">{importPreview.summary.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}
                    <div className="proveit-import-preview-actions"><button type="button" onClick={confirmImportData} disabled={importBusy || importConfirmationRef.current} className="proveit-modal-action proveit-modal-action-primary">Confirm Import</button><button type="button" onClick={() => clearPendingImportPreview({ status: { tone: "info", message: "Import review cancelled. No local data changed." } })} disabled={importBusy || importConfirmationRef.current} className="proveit-modal-action proveit-modal-action-secondary">Cancel</button></div>
                  </>}
                </div> : null}
              </div>
            </section>

            <section className="proveit-export-import-section rounded-xl border border-neutral-200 bg-white">
              <button type="button" className="proveit-export-import-section-trigger" aria-expanded={exportImportExpandedSection === "recovery"} aria-controls="export-import-section-recovery" onClick={() => toggleExportImportSection("recovery")}>
                <span className="proveit-export-import-section-heading"><Upload className="h-4 w-4" aria-hidden="true" /><span><span className="proveit-export-import-section-title">Limited Recovery</span><span className="proveit-export-import-section-description">Restore a Rescue Snapshot when a full backup is unavailable.</span></span></span>
                <span className="proveit-export-import-section-trailing"><span className={`proveit-settings-status ${rescueSnapshotCorrupt ? "border-red-200 bg-red-50 text-red-700" : rescueSnapshotCanRestore ? "border-lime-200 bg-lime-50 text-lime-700" : "border-neutral-200 bg-neutral-50 text-neutral-600"}`}>{rescueSnapshotCorrupt ? "Unavailable" : rescueSnapshotCanRestore ? "Available" : "None"}</span><ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${exportImportExpandedSection === "recovery" ? "rotate-90" : ""}`} aria-hidden="true" /></span>
              </button>
              <div id="export-import-section-recovery" hidden={exportImportExpandedSection !== "recovery"} className="proveit-export-import-section-content">
                <div className="proveit-export-import-warning rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-800">Rescue Snapshot restores case structure only. Images and attachments are not restored; use a Full App Backup whenever possible.</div>
                <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-xs leading-5 text-neutral-600"><div>{rescueSnapshotStatusLabel}</div>{rescueSnapshotTimestampLabel ? <div>Snapshot timestamp: <span className="font-semibold text-neutral-800">{rescueSnapshotTimestampLabel}</span></div> : null}</div>
                {rescueSnapshotCanRestore ? <button type="button" onClick={restoreRescueSnapshot} disabled={importBusy} className="proveit-modal-action proveit-modal-action-secondary mt-4 inline-flex w-full items-center justify-center gap-2 sm:w-auto"><Upload className="h-4 w-4" />Restore Case Structure from Rescue Snapshot</button> : null}
              </div>
            </section>
          </div>
        </DialogShell>
      ) : null}
      {!desktopPilot && settingsOpen ? (
        <DialogShell
          title="Settings"
          description="Manage privacy, data tools, diagnostics, and app details."
          width="wide"
          layer="utility"
          onRequestClose={() => setSettingsOpen(false)}
          dismissOnBackdrop={false}
          initialFocusRef={settingsLockButtonRef}
          className="proveit-utility-dialog proveit-settings-dialog"
        >
          <div className="proveit-settings-sections">
              <section className="proveit-settings-section rounded-xl border border-neutral-200 bg-white">
                <button
                  type="button"
                  className="proveit-settings-section-trigger"
                  aria-expanded={settingsExpandedSection === "security"}
                  aria-controls="settings-section-security"
                  onClick={() => toggleSettingsSection("security")}
                >
                  <span className="proveit-settings-section-heading">
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    <span>
                      <span className="proveit-settings-section-title">Security</span>
                      <span className="proveit-settings-section-description">App Lock, session privacy and recovery.</span>
                    </span>
                  </span>
                  <span className="proveit-settings-section-trailing">
                    <span className={`proveit-settings-status ${
                      appLockCorrupt
                        ? "border-red-200 bg-red-50 text-red-700"
                        : appLockEnabled
                          ? "border-lime-200 bg-lime-50 text-lime-700"
                          : "border-neutral-200 bg-neutral-50 text-neutral-600"
                    }`}>
                      App Lock: {appLockStatusLabel}
                    </span>
                    <ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${settingsExpandedSection === "security" ? "rotate-90" : ""}`} aria-hidden="true" />
                  </span>
                </button>
                <div id="settings-section-security" hidden={settingsExpandedSection !== "security"} className="proveit-settings-section-content">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-neutral-900">App Lock</h3>
                    <p className="mt-1 text-xs leading-5 text-neutral-500">
                      App Lock is a privacy screen. It does not encrypt stored browser data.
                    </p>
                    <p className="mt-1 text-xs leading-5 text-neutral-500">
                      Full backups remain plaintext unless exported with encryption in a future version.
                    </p>
                  </div>
                </div>

                {appLockEnabled ? (
                  <button
                    type="button"
                    ref={settingsLockButtonRef}
                    onClick={lockApp}
                    className="proveit-modal-action proveit-modal-action-secondary mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-semibold text-neutral-800 shadow-sm hover:bg-neutral-100 sm:w-auto"
                  >
                    <Lock className="h-4 w-4" />
                    Lock App
                  </button>
                ) : null}

                {appLockEnabled ? (
                  <div className="mt-4 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
                    <label className={`flex items-start gap-2 text-sm font-semibold ${
                      appLockSessionUnlockEligible ? "text-neutral-800" : "text-neutral-400"
                    }`}>
                      <input
                        type="checkbox"
                        checked={appLockSessionUnlocked}
                        disabled={!appLockSessionUnlockEligible}
                        onChange={(event) => handleAppLockSessionUnlockToggle(event.target.checked)}
                        className="mt-1"
                      />
                      <span>
                        Keep unlocked during this browser session
                        {isLocalhostOrigin ? (
                          <span className="ml-2 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-amber-800">
                            Development convenience
                          </span>
                        ) : null}
                      </span>
                    </label>
                    <p className="mt-2 text-xs leading-5 text-neutral-600">
                      This is for development/convenience only. Closing the browser or pressing Lock App will lock ProveIt again.
                    </p>
                    {!appLockSessionUnlockEligible ? (
                      <p className="mt-1 text-xs leading-5 text-amber-800">
                        Unlock with your PIN first to use this option. It reduces privacy during the current browser session.
                      </p>
                    ) : (
                      <p className="mt-1 text-xs leading-5 text-amber-800">
                        When enabled, refresh keeps ProveIt unlocked in this tab/session. This reduces privacy during the current browser session.
                      </p>
                    )}
                  </div>
                ) : null}

                {!appLockCorrupt ? (
                  <div className="mt-4 rounded-lg border border-neutral-200 bg-white p-3">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <div className="text-sm font-bold text-neutral-900">Auto-Lock</div>
                        <p className="mt-1 text-xs leading-5 text-neutral-600">
                          Auto-Lock protects ProveIt when you step away. It is a privacy screen, not encryption.
                        </p>
                      </div>
                      <label className="flex w-full items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1 text-xs font-semibold text-neutral-600 sm:w-auto">
                        <span className="shrink-0">After</span>
                        <select
                          value={normalizeAppAutoLockMinutes(appLockState.config?.autoLockMinutes) || "off"}
                          disabled={!appLockEnabled}
                          onChange={(event) => handleAutoLockChange(event.target.value)}
                          className="min-w-0 flex-1 bg-transparent text-xs font-bold text-neutral-800 outline-none disabled:text-neutral-400 sm:w-28"
                        >
                          <option value="off">Off</option>
                          <option value="15">15 minutes</option>
                          <option value="30">30 minutes</option>
                          <option value="60">60 minutes</option>
                        </select>
                      </label>
                    </div>
                    {!appLockEnabled ? (
                      <p className="mt-2 text-xs text-neutral-500">Enable App Lock to use Auto-Lock.</p>
                    ) : null}
                  </div>
                ) : null}

                {appLockCorrupt ? (
                  <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-5 text-red-800">
                    App Lock settings are corrupted. Resetting App Lock does not delete cases or attachments.
                    <button
                      type="button"
                      onClick={resetCorruptAppLock}
                      className="proveit-modal-action proveit-modal-action-danger mt-3 block rounded-md border border-red-600 bg-white px-3 py-2 text-xs font-bold text-red-800 hover:bg-red-100"
                    >
                      Reset App Lock Settings
                    </button>
                  </div>
                ) : (
                  <div className="mt-4 space-y-3">
                    {appLockEnabled ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setAppLockMode("change");
                            resetAppLockForm();
                          }}
                          aria-pressed={appLockMode === "change"}
                          className={`proveit-modal-action proveit-modal-action-secondary proveit-modal-mode-action rounded-md border px-3 py-2 text-xs font-bold ${
                            appLockMode === "change"
                              ? "border-lime-600 bg-lime-50 text-neutral-900"
                              : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                          }`}
                        >
                          Change PIN
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAppLockMode("disable");
                            resetAppLockForm();
                          }}
                          aria-pressed={appLockMode === "disable"}
                          className={`proveit-modal-action proveit-modal-action-danger proveit-modal-mode-action rounded-md border px-3 py-2 text-xs font-bold ${
                            appLockMode === "disable"
                              ? "border-red-500 bg-red-50 text-red-800"
                              : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                          }`}
                        >
                          Disable App Lock
                        </button>
                      </div>
                    ) : (
                      <div className="text-xs font-medium text-neutral-600">Set a 4 to 8 digit PIN to enable App Lock.</div>
                    )}

                    {(appLockEnabled && appLockMode === "disable") ? (
                      <div className="grid gap-3">
                        <label>
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-neutral-500">Current PIN</span>
                          <input
                            type="password"
                            inputMode="numeric"
                            value={appLockForm.currentPin}
                            onChange={(event) => {
                              setAppLockForm((prev) => ({ ...prev, currentPin: sanitizeAppPinInput(event.target.value) }));
                              setAppLockFormError("");
                            }}
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-lime-500"
                          />
                        </label>
                        <label className="flex items-start gap-2 text-xs font-medium leading-5 text-neutral-700">
                          <input
                            type="checkbox"
                            checked={appLockForm.confirmDisable}
                            onChange={(event) => setAppLockForm((prev) => ({ ...prev, confirmDisable: event.target.checked }))}
                            className="mt-1"
                          />
                          <span>Disable the app-wide privacy screen. This does not change per-case PIN locks.</span>
                        </label>
                      </div>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-3">
                        {appLockEnabled ? (
                          <label>
                            <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-neutral-500">Current PIN</span>
                            <input
                              type="password"
                              inputMode="numeric"
                              value={appLockForm.currentPin}
                              onChange={(event) => {
                                setAppLockForm((prev) => ({ ...prev, currentPin: sanitizeAppPinInput(event.target.value) }));
                                setAppLockFormError("");
                              }}
                              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-lime-500"
                            />
                          </label>
                        ) : null}
                        <label>
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-neutral-500">PIN</span>
                          <input
                            type="password"
                            inputMode="numeric"
                            value={appLockForm.newPin}
                            onChange={(event) => {
                              setAppLockForm((prev) => ({ ...prev, newPin: sanitizeAppPinInput(event.target.value) }));
                              setAppLockFormError("");
                            }}
                            placeholder="4 to 8 digits"
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-lime-500"
                          />
                        </label>
                        <label>
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-neutral-500">Confirm PIN</span>
                          <input
                            type="password"
                            inputMode="numeric"
                            value={appLockForm.confirmPin}
                            onChange={(event) => {
                              setAppLockForm((prev) => ({ ...prev, confirmPin: sanitizeAppPinInput(event.target.value) }));
                              setAppLockFormError("");
                            }}
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none focus:border-lime-500"
                          />
                        </label>
                      </div>
                    )}

                    {appLockFormError ? (
                      <div className="proveit-settings-error rounded-lg border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-800" role="alert">
                        {appLockFormError}
                      </div>
                    ) : null}

                    <button
                      type="button"
                      onClick={handleSaveAppLock}
                      disabled={appLockSaving}
                      className={`proveit-modal-action ${appLockEnabled && appLockMode === "disable" ? "proveit-modal-action-danger" : "proveit-modal-action-primary"} inline-flex w-full items-center justify-center gap-2 rounded-lg border border-lime-500 bg-white px-3 py-2 text-sm font-semibold text-neutral-900 shadow-sm hover:bg-lime-400/20 disabled:cursor-not-allowed disabled:bg-neutral-100 disabled:text-neutral-400 sm:w-auto`}
                    >
                      <Lock className="h-4 w-4" />
                      {appLockEnabled ? (appLockMode === "disable" ? "Disable App Lock" : "Change PIN") : "Enable App Lock"}
                    </button>
                  </div>
                )}
                </div>
              </section>

              <section className="proveit-settings-section rounded-xl border border-neutral-200 bg-white">
                <button
                  type="button"
                  className="proveit-settings-section-trigger"
                  aria-expanded={settingsExpandedSection === "data"}
                  aria-controls="settings-section-data"
                  onClick={() => toggleSettingsSection("data")}
                >
                  <span className="proveit-settings-section-heading">
                    <Download className="h-4 w-4" aria-hidden="true" />
                    <span>
                      <span className="proveit-settings-section-title">Data &amp; Backups</span>
                      <span className="proveit-settings-section-description">Backup health and the existing transfer workflow.</span>
                    </span>
                  </span>
                  <span className="proveit-settings-section-trailing">
                    <span className={`proveit-settings-status ${lastBackupMeta?.complete === false ? "border-red-200 bg-red-50 text-red-700" : "border-neutral-200 bg-neutral-50 text-neutral-600"}`}>
                      {lastBackupMeta?.empty ? "Backup empty" : lastBackupMeta?.complete === true ? "Backup complete" : lastBackupMeta?.complete === false ? "Backup partial" : "Backup status unknown"}
                    </span>
                    <ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${settingsExpandedSection === "data" ? "rotate-90" : ""}`} aria-hidden="true" />
                  </span>
                </button>
                <div id="settings-section-data" hidden={settingsExpandedSection !== "data"} className="proveit-settings-section-content">
                <h3 className="text-sm font-bold text-neutral-900">Backup health</h3>
                <p className="mt-1 text-xs leading-5 text-neutral-500">
                  Only a Full App Backup marked complete includes every referenced attachment binary.
                </p>
                <div className="mt-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-600">
                  <div>Last backup: <span className="font-semibold text-neutral-800">{backupTimestampLabel}</span></div>
                  {lastBackupMeta?.exportType === "FULL_BACKUP_ALL" ? (
                    <>
                      <div className="mt-1">
                        Cases: {lastBackupMeta.caseCount ?? 0} | Quick captures: {lastBackupMeta.quickCaptureCount ?? 0} | Folders: {lastBackupMeta.folderCount ?? 0}
                      </div>
                      <div className={`mt-1 font-semibold ${lastBackupMeta.complete === false ? "text-red-700" : "text-neutral-700"}`}>
                        Attachment binaries: {lastBackupMeta.binaryData?.included ?? 0} included / {lastBackupMeta.binaryData?.expected ?? 0} expected; {lastBackupMeta.binaryData?.missing ?? 0} missing. {lastBackupMeta.empty ? "Empty — no case data was backed up." : lastBackupMeta.complete === true ? "All referenced binaries included; saved file not independently verified." : lastBackupMeta.complete === false ? "Partial — not a complete recoverable backup." : "Completeness was not verified."}
                      </div>
                    </>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    setExportImportOpen(true);
                  }}
                  className="proveit-modal-action proveit-modal-action-secondary mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-semibold text-neutral-800 shadow-sm hover:bg-neutral-100 sm:w-auto"
                >
                  <Download className="h-4 w-4" />
                  Open Export / Import
                </button>
                </div>
              </section>

              <section className="proveit-settings-section rounded-xl border border-neutral-200 bg-white">
                <button
                  type="button"
                  className="proveit-settings-section-trigger"
                  aria-expanded={settingsExpandedSection === "advanced"}
                  aria-controls="settings-section-advanced"
                  onClick={() => toggleSettingsSection("advanced")}
                >
                  <span className="proveit-settings-section-heading">
                    <Settings className="h-4 w-4" aria-hidden="true" />
                    <span>
                      <span className="proveit-settings-section-title">Advanced</span>
                      <span className="proveit-settings-section-description">Read-only storage diagnostics and recovery checks.</span>
                    </span>
                  </span>
                  <span className="proveit-settings-section-trailing">
                    <span className="proveit-settings-status border-neutral-200 bg-neutral-50 text-neutral-600">Read-only</span>
                    <ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${settingsExpandedSection === "advanced" ? "rotate-90" : ""}`} aria-hidden="true" />
                  </span>
                </button>
                <div id="settings-section-advanced" hidden={settingsExpandedSection !== "advanced"} className="proveit-settings-section-content">
                <h3 className="text-sm font-bold text-neutral-900">Storage Diagnostics</h3>
                <p className="mt-1 text-xs leading-5 text-neutral-500">
                  Open the existing read-only diagnostics panel for IndexedDB and localStorage status.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(false);
                    if (!storageDiagnosticsOpen) handleStorageDiagnostics();
                  }}
                  className="proveit-modal-action proveit-modal-action-secondary mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm font-semibold text-neutral-800 shadow-sm hover:bg-neutral-100 sm:w-auto"
                >
                  <Activity className="h-4 w-4" />
                  Open Storage Diagnostics
                </button>
                </div>
              </section>

              <section className="proveit-settings-section rounded-xl border border-neutral-200 bg-neutral-50">
                <button
                  type="button"
                  className="proveit-settings-section-trigger"
                  aria-expanded={settingsExpandedSection === "about"}
                  aria-controls="settings-section-about"
                  onClick={() => toggleSettingsSection("about")}
                >
                  <span className="proveit-settings-section-heading">
                    <Activity className="h-4 w-4" aria-hidden="true" />
                    <span>
                      <span className="proveit-settings-section-title">About</span>
                      <span className="proveit-settings-section-description">This browser profile and local-first application information.</span>
                    </span>
                  </span>
                  <span className="proveit-settings-section-trailing">
                    <span className="proveit-settings-status border-neutral-200 bg-neutral-50 text-neutral-600">Local-first</span>
                    <ChevronRight className={`h-4 w-4 transition-transform motion-reduce:transition-none ${settingsExpandedSection === "about" ? "rotate-90" : ""}`} aria-hidden="true" />
                  </span>
                </button>
                <div id="settings-section-about" hidden={settingsExpandedSection !== "about"} className="proveit-settings-section-content">
                <h3 className="text-sm font-bold text-neutral-900">Browser profile</h3>
                <p className="mt-1 text-xs leading-5 text-neutral-600">
                  ProveIt is local-first. Data is stored in this browser profile for the current origin.
                </p>
                <div className="mt-3 break-all rounded-lg border border-neutral-200 bg-white p-3 text-xs text-neutral-600">
                  Current origin: <span className="font-mono text-neutral-800">{currentOrigin || "Unknown"}</span>
                </div>
                </div>
              </section>
          </div>
        </DialogShell>
      ) : null}
      {desktopFolderEditor && desktopLive && !desktopReadOnly && <DesktopFolderNameDialog
        folder={desktopFolderEditor.folder} onSave={saveDesktopFolderName} onDismiss={() => setDesktopFolderEditor(null)} />}
      {folderModalOpen && !desktopLive ? (
        <DialogShell
          title="Manage Folders"
          description="Create folders and organize cases without changing case contents."
          width="wide"
          layer="utility"
          onRequestClose={() => setFolderModalOpen(false)}
          dismissOnBackdrop={false}
          initialFocusRef={folderNameInputRef}
          className="proveit-folder-manager-dialog"
        >
            <div className="space-y-4">
              <section className="rounded-xl border border-neutral-200 bg-neutral-50 p-4">
                <h3 className="text-sm font-bold text-neutral-900">Create Folder</h3>
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <input
                    ref={folderNameInputRef}
                    type="text"
                    value={folderNameInput}
                    onChange={(event) => setFolderNameInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") createFolder();
                    }}
                    placeholder="Folder name"
                    className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition-colors focus:border-lime-500"
                  />
                  <button
                    type="button"
                    onClick={createFolder}
                    className="w-full rounded-lg border border-lime-500 bg-white px-3 py-2 text-sm font-bold text-neutral-900 shadow-sm transition-colors hover:bg-lime-400/20 sm:w-auto"
                  >
                    Create
                  </button>
                </div>
              </section>

              <section className="space-y-3">
                <h3 className="text-sm font-bold text-neutral-900">Folders</h3>
                {caseFolders.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-600">
                    No custom folders yet.
                  </div>
                ) : (
                  caseFolders.map((folder) => (
                    <div key={folder.id} className="rounded-xl border border-neutral-200 bg-white p-4">
                      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_9rem_auto] md:items-end">
                        <label className="min-w-0">
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-neutral-500">Name</span>
                          <input
                            type="text"
                            key={desktopPilot ? folder.name : undefined}
                            value={desktopPilot ? undefined : folder.name}
                            defaultValue={desktopPilot ? folder.name : undefined}
                            onBlur={desktopPilot ? event => { if (event.target.value !== folder.name) updateFolder(folder.id, { name: event.target.value }); } : undefined}
                            onChange={desktopPilot ? undefined : event => updateFolder(folder.id, { name: event.target.value })}
                            className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition-colors focus:border-lime-500"
                          />
                        </label>
                        {!desktopLive && <><label>
                          <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-neutral-500">Color</span>
                          <input
                            type="color"
                            value={/^#[0-9a-f]{6}$/i.test(folder.color || "") ? folder.color : "#737373"}
                            onChange={(event) => updateFolder(folder.id, { color: event.target.value })}
                            className="h-10 w-full rounded-lg border border-neutral-300 bg-white px-2 py-1"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => deleteFolder(folder.id)}
                          className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-red-200 bg-white px-3 py-2 text-sm font-bold text-red-700 shadow-sm transition-colors hover:bg-red-50 md:w-auto"
                        >
                          <Trash2 className="h-4 w-4" />
                          Delete
                        </button></>}
                      </div>
                      {!desktopLive && <label className="mt-3 block">
                        <span className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-neutral-500">Description</span>
                        <textarea
                          key={desktopPilot ? folder.description : undefined}
                          value={desktopPilot ? undefined : folder.description || ""}
                          defaultValue={desktopPilot ? folder.description || "" : undefined}
                          onBlur={desktopPilot ? event => { if (event.target.value !== (folder.description || "")) updateFolder(folder.id, { description: event.target.value }); } : undefined}
                          onChange={desktopPilot ? undefined : event => updateFolder(folder.id, { description: event.target.value })}
                          rows={2}
                          placeholder="Optional short description"
                          className="w-full resize-y rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-800 outline-none transition-colors focus:border-lime-500"
                        />
                      </label>}
                      <div className="mt-2 text-xs text-neutral-500">
                        {getFolderCaseCount(folder.id)} case{getFolderCaseCount(folder.id) === 1 ? "" : "s"} assigned
                      </div>
                    </div>
                  ))
                )}
              </section>
            </div>
        </DialogShell>
      ) : null}
      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        <header className="front-page-header proveit-app-header relative mb-4 rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm sm:p-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="proveit-header-brand">
              <span className="proveit-header-mark"><ProveItMark /></span>
              <div className="min-w-0">
                <h1 className="proveit-header-wordmark">Prove<span>It</span></h1>
                <p className="proveit-header-caption">Professional Case Management</p>
              </div>
            </div>

            <div className="flex flex-col gap-2 lg:items-end print:hidden">
              <div className="flex max-w-full flex-wrap gap-2 sm:justify-end">
                <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider ${compactBackupStatus.className}`}>
                  {compactBackupStatus.label}
                </span>
                {lastBackupMeta?.exportType === "FULL_BACKUP_ALL" ? (
                  <span className="inline-flex max-w-full items-center rounded-full border border-neutral-200 bg-white px-2.5 py-1 text-[10px] font-semibold text-neutral-500">
                    <span className="truncate">Last: {backupTimestampLabel}</span>
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-[10px] text-neutral-400">{desktopLive ? "Encrypted desktop • Offline" : desktopReadOnly ? "Encrypted desktop • Read only • Offline" : desktopPilot ? "Encrypted desktop • Synthetic test • Offline" : "Secure • Browser Only • Offline First"}</p>

            </div>
          </div>
        </header>

        {onCaseListPage ? (
          <section className={`dashboard-summary mb-6 grid grid-cols-2 gap-2 rounded-xl border border-neutral-200 bg-white p-2.5 shadow-sm print:hidden ${desktopLive ? "" : "sm:grid-cols-3"}`} aria-label="Dashboard summary">
            <div className="dashboard-metric rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2">
              <div className="text-lg font-semibold text-neutral-900">{cases.length}</div>
              <div className="text-xs text-neutral-500">Total cases</div>
            </div>
            <div className="dashboard-metric rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2">
              <div className="text-lg font-semibold text-neutral-900">{caseFolders.length}</div>
              <div className="text-xs text-neutral-500">Custom folders</div>
            </div>
            {!desktopLive && <div className="dashboard-metric col-span-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 sm:col-span-1">
              <div className="text-lg font-semibold text-neutral-900">{reviewQueue.length}</div>
              <div className="text-xs text-neutral-500">Waiting for review</div>
            </div>}
          </section>
        ) : null}

        {showRecoveryPanel ? (
          <div className={`mb-6 rounded-2xl border p-4 text-sm font-semibold leading-6 print:hidden ${
            showRescueSnapshotRecovery || diagnosticCaseCount === 0 || emptyDbWarning
              ? "border-red-200 bg-red-50 text-red-800"
              : "border-amber-200 bg-amber-50 text-amber-900"
          }`}>
            <div>{recoveryMessage}</div>
            {showRescueSnapshotRecovery ? (
              <div className="mt-1 text-xs font-medium text-red-700">
                Rescue Snapshot restores case structure only. Images/attachments require a Full App Backup.
              </div>
            ) : null}
            {showRescueSnapshotRecovery ? (
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={downloadRescueSnapshot} className="rounded-md border border-red-700 bg-white px-3 py-2 text-xs font-bold text-red-800 hover:bg-red-100">Download Rescue Snapshot</button>
                <button
                  type="button"
                  onClick={restoreRescueSnapshot}
                  className="rounded-md border border-red-700 bg-white px-3 py-2 text-xs font-bold text-red-800 hover:bg-red-100"
                >
                  Restore Case Structure from Rescue Snapshot
                </button>
                <button
                  type="button"
                  onClick={() => setExportImportOpen(true)}
                  className="rounded-md border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-800 hover:bg-red-100"
                >
                  Import Backup File
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEmptyDbWarning("");
                    setRescueSnapshotRecoveryIgnored(true);
                  }}
                  className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-800 hover:bg-red-100"
                >
                  Ignore
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {!desktopPilot && storageDiagnosticsOpen ? (
          <section className="proveit-storage-diagnostics mb-6 rounded-2xl border p-4 text-sm shadow-sm print:hidden" aria-labelledby="storage-diagnostics-heading">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-teal-300" aria-hidden="true" />
                  <h2 id="storage-diagnostics-heading" className="text-sm font-bold">Storage Diagnostics</h2>
                </div>
                <p className="mt-1 text-xs leading-5">Read-only browser storage snapshot. This does not modify case data or browser storage.</p>
              </div>
              <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleStorageDiagnostics}
                className="proveit-storage-diagnostics-refresh"
                aria-label="Refresh Storage Diagnostics"
              >
                Refresh
              </button>
                <button type="button" onClick={copyStorageDiagnostics} disabled={storageDiagnosticsLoading} className="proveit-storage-diagnostics-refresh">Copy Diagnostics</button>
              </div>
            </div>
            {storageDiagnosticsLoading ? (
              <div className="proveit-storage-diagnostics-status mt-4" role="status">Reading storage...</div>
            ) : storageDiagnosticsError ? (
              <div className="proveit-storage-diagnostics-error mt-4" role="alert">
                {storageDiagnosticsError}
              </div>
            ) : storageDiagnostics ? (
              <div className="mt-4 space-y-4">
                <div className="grid gap-3 lg:grid-cols-3">
                  <section className="proveit-storage-diagnostics-card" aria-labelledby="storage-diagnostics-indexeddb-heading">
                    <h3 id="storage-diagnostics-indexeddb-heading">IndexedDB storage</h3>
                    <dl className="proveit-storage-diagnostics-metrics">
                      <div><dt>Cases</dt><dd>{storageDiagnostics.recordCounts?.cases ?? "Unavailable"}</dd></div>
                      <div><dt>Evidence metadata</dt><dd>{storageDiagnostics.recordCounts?.evidence ?? "Unavailable"}</dd></div>
                      <div><dt>Attachment binaries</dt><dd>{storageDiagnostics.recordCounts?.images ?? "Unavailable"}</dd></div>
                    </dl>
                    <p className="proveit-storage-diagnostics-note">Database: {storageDiagnostics.dbName || "Unavailable"} · Version {storageDiagnostics.dbVersion ?? "Unavailable"}</p>
                    <p className="proveit-storage-diagnostics-note">Origin: {storageDiagnostics.origin || "Unavailable"}</p>
                    <p className="proveit-storage-diagnostics-note">Browser persistence: {storageDiagnostics.browserStorage?.persistent === true ? "Granted" : storageDiagnostics.browserStorage?.persistent === false ? "Not granted" : "Unknown"}</p>
                    {storageDiagnostics.databaseLifecycle?.upgrade?.oldVersion === 0 && storageDiagnostics.databaseLifecycle.upgrade.rescueSnapshotPresent ? <p className="proveit-storage-diagnostics-integrity is-incomplete">A new database was created while a Rescue Snapshot already existed.</p> : null}

                  </section>

                  <section className="proveit-storage-diagnostics-card" aria-labelledby="storage-diagnostics-local-heading">
                    <h3 id="storage-diagnostics-local-heading">Local recovery data</h3>
                    <dl className="proveit-storage-diagnostics-metrics">
                      <div><dt>Quick captures</dt><dd>{storageDiagnostics.localStorage?.quickCaptureCount ?? "Unavailable"}</dd></div>
                      <div><dt>Folders</dt><dd>{storageDiagnostics.localStorage?.folderCount ?? "Unavailable"}</dd></div>
                      <div><dt>Rescue Snapshot</dt><dd>{storageDiagnostics.localStorage?.rescueSnapshotExists ? "Available" : "Not recorded"}</dd></div>
                    </dl>
                    {storageDiagnostics.localStorage?.rescueSnapshotExists ? <p className="proveit-storage-diagnostics-note">Snapshot: {storageDiagnostics.localStorage.rescueSnapshotCaseCount ?? 0} case(s), {storageDiagnostics.localStorage.rescueSnapshotFolderCount ?? 0} folder(s), {storageDiagnostics.localStorage.rescueSnapshotImageCount ?? 0} image(s).</p> : <p className="proveit-storage-diagnostics-note">A Rescue Snapshot is not a substitute for a complete Full App Backup.</p>}
                  </section>

                  <section className="proveit-storage-diagnostics-card" aria-labelledby="storage-diagnostics-backup-heading">
                    <h3 id="storage-diagnostics-backup-heading">Full App Backup</h3>
                    <p className="proveit-storage-diagnostics-backup-status">{compactBackupStatus.label}</p>
                    <p className="proveit-storage-diagnostics-note">Last recorded: {backupTimestampLabel}</p>
                    {lastBackupMeta?.exportType === "FULL_BACKUP_ALL" ? <p className={`proveit-storage-diagnostics-integrity ${lastBackupMeta.complete === false ? "is-incomplete" : ""}`}>Attachment binaries: {lastBackupMeta.binaryData?.included ?? 0} included / {lastBackupMeta.binaryData?.expected ?? 0} expected; {lastBackupMeta.binaryData?.missing ?? 0} missing. {lastBackupMeta.empty ? "Empty — no case data was backed up." : lastBackupMeta.complete === true ? "All referenced binaries included; saved file not independently verified." : lastBackupMeta.complete === false ? "Partial — not a complete recoverable backup." : "Completeness was not verified."}</p> : <p className="proveit-storage-diagnostics-integrity is-incomplete">No complete Full App Backup details are recorded.</p>}
                  </section>
                </div>

                <div className="flex flex-wrap gap-2">
                {storageDiagnostics.localStorage?.rescueSnapshotExists ? <button type="button" onClick={downloadRescueSnapshot} className="proveit-storage-diagnostics-refresh">Download Rescue Snapshot</button> : null}
                  {storageDiagnostics.browserStorage?.canRequestPersistence && storageDiagnostics.browserStorage.persistent !== true ? <button type="button" onClick={requestStoragePersistence} className="proveit-storage-diagnostics-refresh">Request Persistent Storage</button> : null}
                </div>
                <StorageRecoveryPanel inventory={attachmentInventory} inventoryError={attachmentInventoryError} unlockedCaseIds={unlockedCaseIds} currentCaseAccess={cases.map(item => ({ id: item.id, locked: isCasePinLocked(item) }))} />
                <details className="proveit-storage-diagnostics-technical">
                  <summary>Technical storage snapshot</summary>
                  <pre>{JSON.stringify(storageDiagnostics, null, 2)}</pre>
                </details>
              </div>
            ) : null}
          </section>
        ) : null}

        {loadingCases ? (
          <div className="p-8 text-center text-neutral-500">Loading cases...</div>
        ) : desktopPilot && caseLoadError ? (
          <div role="alert" className="rounded-xl border border-red-500 bg-red-950 p-4 text-red-100">
            <p>Saved cases could not be displayed. No case data was changed. Do not create replacement cases.</p>
            <p className="mt-2 select-text break-all font-mono text-sm">Diagnostic: {caseLoadError}</p>
          </div>
        ) : cases.length === 0 ? (
          desktopLive ? <p role="status">No cases in this workspace. Check the selected workspace on the secure dashboard.</p> : renderEmptyState()
        ) : selectedCaseRequiresPin ? (
          <div className="proveit-case-unlock-panel mx-auto max-w-xl rounded-3xl border p-6 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="proveit-pin-eyebrow">Privacy Lock</div>
                <h2 className="mt-1 text-2xl font-semibold text-neutral-900">{selectedCase.name}</h2>
                <p className="mt-2 text-sm text-neutral-600">
                  This case is PIN locked. Enter the case PIN to continue.
                </p>
                <p className="mt-2 text-xs leading-5 text-neutral-500">
                  This is an access-control screen; it does not encrypt this case, its attachments, or backups.
                </p>
              </div>
              <button
                onClick={closeLockPrompt}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
              >
                Close
              </button>
            </div>

            <form onSubmit={handleUnlockSelectedCase} className="mt-6 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">Case PIN</label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoFocus
                  value={lockPromptPin}
                  onChange={(e) => {
                    setLockPromptPin(sanitizePinInput(e.target.value));
                    setLockPromptError("");
                  }}
                  placeholder="Enter 4 to 6 digits"
                  className="proveit-pin-input w-full rounded-xl border p-3"
                />
                <p className="mt-2 text-xs text-neutral-500">Numeric only. Press Enter to submit.</p>
              </div>

              {lockPromptError ? (
                <div className="proveit-pin-error rounded-xl border px-3 py-2 text-sm" role="alert">
                  {lockPromptError}
                </div>
              ) : null}

              <div className="proveit-pin-warning rounded-2xl border p-4 text-sm">
                <div className="font-semibold">Forgot PIN?</div>
                <p className="mt-1">
                  V1 has no in-app recovery and no reset shortcut. If the PIN is forgotten, recovery may not be possible.
                </p>
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  className="proveit-pin-primary-action flex-1"
                >
                  Unlock Case
                </button>
                <button
                  type="button"
                  onClick={closeLockPrompt}
                  className="proveit-pin-secondary-action flex-1"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        ) : selectedCase ? (
          <CaseDetail
            selectedCase={selectedCase}
            caseFolderName={getCaseFolderName(selectedCase)}
            reviewQueue={reviewQueue}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            tabs={tabs}
            imageCache={imageCache}
            attachmentImages={attachmentDiagnosticImages}
            attachmentDiagnosticCases={cases}
            setSelectedCaseId={setSelectedCaseId}
            openRecordModal={openRecordModal}
            renderCaseList={renderCaseList}
            openEditRecordModal={openEditRecordModal}
            openSequenceManagerRecordEdit={(recordType, record, options = {}) => {
              if (recordType === "documents") {
                const fullDocument = selectedCase?.documents?.find((doc) => doc.id === record.id) || record;
                openDocumentModal(fullDocument, fullDocument.id || record.id, "document", { fromSequenceManager: options });
                return;
              }
              openEditRecordModal(recordType, record, { ...options, fromSequenceManager: options });
            }}
            openEditCaseModal={openEditCaseModal}
            onUpdateCase={handleUpdateCase}
            deleteRecord={deleteRecord}
            exportSelectedCase={exportSelectedCaseBackup}
            onExportSnapshot={exportCaseReasoningExport}
            onCopyLinkMapExport={handleCopyLinkMapExport}
            onExportFullBackup={handleFullBackup}
            onOpenGptDeltaModal={desktopLive && !selectedCaseLocked ? openGptDeltaModal : desktopPilot ? undefined : openGptDeltaModal}
            onOpenPinManager={openPinManager}
            isPinLocked={selectedCaseLocked}
            isCaseCurrentlyLocked={selectedCaseRequiresPin}
            issueFixFeedback={recordIssueFeedback}
            onViewRecord={setViewingRecord}
            onPreviewFile={setPreviewFile}
            openLedgerModal={openLedgerModal}
            deleteLedgerEntry={deleteLedgerEntry}
            duplicateLedgerEntry={duplicateLedgerEntry}
            saveParty={saveParty}
            deleteParty={deleteParty}
            openDocumentModal={openDocumentModal}
            deleteDocumentEntry={deleteDocumentEntry}
            saveTrackingRecordTable={saveTrackingRecordTable}
            reviewQueueSection={SHOW_REVIEW_QUEUE ? (
              <div className="rounded-3xl border border-neutral-200 bg-white p-5 shadow-sm">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-semibold">Review Queue</h2>
                    <p className="mt-1 text-sm text-neutral-600">Quick captures waiting to be classified.</p>
                  </div>
                  <span className="rounded-full border border-neutral-300 bg-neutral-50 px-3 py-1 text-xs font-medium text-neutral-700">
                    {reviewQueue.length} Open
                  </span>
                </div>
                {renderReviewQueue()}
              </div>
            ) : null}
          />
        ) : (
          renderCaseList()
        )}

        {showGptDeltaModal && desktopLive && selectedCase && !selectedCaseLocked && (
          <DesktopGptDeltaModal key={selectedCase.id} caseItem={selectedCase}
            onCancel={resetGptDeltaModal}
            onApplied={({case:updatedCase,changeCount}) => {
              setCases(prev=>prev.map(item=>item.id===updatedCase.id?updatedCase:item));
              resetGptDeltaModal();
              showAppNotice("success", `Saved GPT update · ${changeCount} affected records · case revision ${updatedCase.revision}`);
            }}
          />
        )}
        {showGptDeltaModal && !desktopPilot && (
          <GptDeltaModal
            applying={gptDeltaApplying}
            backupPromptOpen={gptDeltaBackupPromptOpen}
            error={gptDeltaError}
            onApply={handleApplyGptDelta}
            onCancel={resetGptDeltaModal}
            onCancelBackupPrompt={handleCancelGptDeltaBackupPrompt}
            onChangeText={handleGptDeltaTextChange}
            onCreateBackupThenApply={handleCreateBackupThenApplyGptDelta}
            onApplyWithoutBackup={handleApplyGptDeltaWithoutBackup}
            onValidate={handleValidateGptDelta}
            preview={gptDeltaPreview}
            text={gptDeltaText}
            validatedCase={gptDeltaValidatedCase}
          />
        )}
        {pinManagerState.open && pinManagerCase && (
          <DialogShell
            title={pinManagerState.mode === "set" ? "Set case PIN" : pinManagerState.mode === "change" ? "Change case PIN" : "Remove case PIN"}
            description={pinManagerCase.name}
            width="compact"
            onRequestClose={closePinManager}
            dismissOnBackdrop={false}
            initialFocusRef={pinManagerInputRef}
            className="proveit-case-pin-dialog"
            footer={
              <div className="flex flex-wrap justify-end gap-2">
                <button type="submit" form="case-pin-manager-form" className="proveit-pin-primary-action">
                  {pinManagerState.mode === "set" ? "Enable PIN" : pinManagerState.mode === "change" ? "Save New PIN" : "Remove PIN"}
                </button>
                <button type="button" onClick={closePinManager} className="proveit-pin-secondary-action">Cancel</button>
              </div>
            }
          >
            <div className="space-y-5">
              <div className="proveit-pin-eyebrow">Privacy Lock</div>

              {isCasePinLocked(pinManagerCase) && (
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPinManagerState((prev) => ({ ...prev, mode: "change" }));
                      resetPinModalState();
                    }}
                    aria-pressed={pinManagerState.mode === "change"}
                    className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                      pinManagerState.mode === "change"
                        ? "border-lime-500 bg-lime-50 text-lime-700"
                        : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                    }`}
                  >
                    Change PIN
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPinManagerState((prev) => ({ ...prev, mode: "remove" }));
                      resetPinModalState();
                    }}
                    aria-pressed={pinManagerState.mode === "remove"}
                    className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                      pinManagerState.mode === "remove"
                        ? "border-red-300 bg-red-50 text-red-700"
                        : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                    }`}
                  >
                    Remove PIN
                  </button>
                </div>
              )}

              <form
                id="case-pin-manager-form"
                className="space-y-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  handleSavePinFlow();
                }}
              >
                {pinManagerState.mode === "set" && (
                  <>
                    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                      <div className="font-semibold">Before you enable this lock</div>
                      <ul className="mt-2 list-disc space-y-1 pl-5">
                        <li>This is a privacy lock, not encryption. It does not encrypt this case, its attachments, or backups.</li>
                        <li>If the PIN is forgotten, recovery may not be possible.</li>
                        <li>Export a backup before enabling the lock.</li>
                      </ul>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">New PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        autoFocus
                        ref={pinManagerInputRef}
                        aria-label="New PIN"
                        value={pinForm.newPin}
                        onChange={(e) => {
                          setPinForm((prev) => ({ ...prev, newPin: sanitizePinInput(e.target.value) }));
                          setPinModalError("");
                        }}
                        placeholder="4 to 6 digits"
                        className="w-full rounded-xl border border-neutral-300 p-3 outline-none transition-colors focus:border-lime-500"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">Confirm PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        aria-label="Confirm PIN"
                        value={pinForm.confirmPin}
                        onChange={(e) => {
                          setPinForm((prev) => ({ ...prev, confirmPin: sanitizePinInput(e.target.value) }));
                          setPinModalError("");
                        }}
                        placeholder="Re-enter PIN"
                        className="w-full rounded-xl border border-neutral-300 p-3 outline-none transition-colors focus:border-lime-500"
                      />
                    </div>
                  </>
                )}

                {pinManagerState.mode === "change" && (
                  <>
                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">Current PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        autoFocus
                        ref={pinManagerInputRef}
                        aria-label="Current PIN"
                        value={pinForm.currentPin}
                        onChange={(e) => {
                          setPinForm((prev) => ({ ...prev, currentPin: sanitizePinInput(e.target.value) }));
                          setPinModalError("");
                        }}
                        placeholder="Current PIN"
                        className="w-full rounded-xl border border-neutral-300 p-3 outline-none transition-colors focus:border-lime-500"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">New PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        aria-label="New PIN"
                        value={pinForm.newPin}
                        onChange={(e) => {
                          setPinForm((prev) => ({ ...prev, newPin: sanitizePinInput(e.target.value) }));
                          setPinModalError("");
                        }}
                        placeholder="4 to 6 digits"
                        className="w-full rounded-xl border border-neutral-300 p-3 outline-none transition-colors focus:border-lime-500"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">Confirm New PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        aria-label="Confirm new PIN"
                        value={pinForm.confirmPin}
                        onChange={(e) => {
                          setPinForm((prev) => ({ ...prev, confirmPin: sanitizePinInput(e.target.value) }));
                          setPinModalError("");
                        }}
                        placeholder="Re-enter new PIN"
                        className="w-full rounded-xl border border-neutral-300 p-3 outline-none transition-colors focus:border-lime-500"
                      />
                    </div>
                  </>
                )}

                {pinManagerState.mode === "remove" && (
                  <>
                    <div className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-700">
                      Removing the PIN will stop prompting before this case opens on this device.
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-neutral-500">Current PIN</label>
                      <input
                        type="password"
                        inputMode="numeric"
                        autoFocus
                        ref={pinManagerInputRef}
                        aria-label="Current PIN"
                        value={pinForm.currentPin}
                        onChange={(e) => {
                          setPinForm((prev) => ({ ...prev, currentPin: sanitizePinInput(e.target.value) }));
                          setPinModalError("");
                        }}
                        placeholder="Current PIN"
                        className="w-full rounded-xl border border-neutral-300 p-3 outline-none transition-colors focus:border-lime-500"
                      />
                    </div>

                    <label className="flex items-start gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-sm text-neutral-700">
                      <input
                        type="checkbox"
                        checked={pinForm.confirmRemoval}
                        onChange={(e) => {
                          setPinForm((prev) => ({ ...prev, confirmRemoval: e.target.checked }));
                          setPinModalError("");
                        }}
                        className="mt-1"
                      />
                      <span>I confirm that I want to remove the PIN from this case.</span>
                    </label>
                  </>
                )}

                {pinModalError ? (
                  <div className="proveit-pin-error rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                    {pinModalError}
                  </div>
                ) : null}

                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                  <div className="font-semibold">Forgot PIN behavior in V1</div>
                  <p className="mt-1">
                    There is no in-app recovery and no insecure reset shortcut. If the PIN is forgotten, recovery may not be possible.
                  </p>
                </div>

              </form>
            </div>
          </DialogShell>
        )}

        {showCreate && (
          <CaseEditorDialog
            key={editingCase ? `edit:${editingCase.id}` : "new"}
            editingCase={editingCase}
            renameOnly={desktopLive && !!editingCase}
            form={form}
            setForm={setForm}
            onSave={handleSaveCase}
            onDismiss={() => setShowCreate(false)}
          />
        )}

        {recordType && selectedCase && (
          <RecordModal
            key={`${selectedCase.id}:${recordType}:${recordForm.id || "new"}`}
            recordType={recordType}
            selectedCase={selectedCase}
            caseParties={selectedCase.parties || []}
            recordForm={recordForm}
            setRecordForm={setRecordForm}
            handleRecordFiles={handleRecordFiles}
            removeRecordAttachment={removeRecordAttachment}
            saveRecord={saveRecord}
            closeRecordModal={closeRecordModal}
            focusField={recordFocusField}
            focusHint={recordFocusHint}
            onPreviewFile={setPreviewFile}
            openEditRecordModal={openEditRecordModal}
            openDocumentModal={openDocumentModal}
            onCreateEvidenceFromIncident={handleCreateEvidenceFromIncident}
            onUnlinkEvidenceFromIncident={handleUnlinkEvidenceFromIncident}
          />
        )}

        {!desktopPilot && SHOW_REVIEW_QUEUE && showQuickCapture && (
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4">
            <div className="w-full max-w-lg rounded-3xl bg-white p-6 shadow-xl">
              <h2 className="mb-4 text-xl font-semibold">Quick Capture</h2>
              <p className="mb-4 text-sm text-neutral-600">Capture something fast now. Review and classify it later from the Review Queue.</p>
              <select value={captureForm.caseId} onChange={(e) => setCaptureForm({ ...captureForm, caseId: e.target.value })} className="mb-3 w-full rounded-xl border border-neutral-300 p-3">
                <option value="">Select Case</option>
                {cases.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <input placeholder="Title" value={captureForm.title} onChange={(e) => setCaptureForm({ ...captureForm, title: e.target.value })} className="mb-3 w-full rounded-xl border border-neutral-300 p-3" />
              <input type="date" value={captureForm.date} onChange={(e) => setCaptureForm({ ...captureForm, date: e.target.value })} className="mb-3 w-full rounded-xl border border-neutral-300 p-3" />
              <textarea placeholder="Quick note" value={captureForm.note} onChange={(e) => setCaptureForm({ ...captureForm, note: e.target.value })} className="mb-3 w-full rounded-xl border border-neutral-300 p-3" rows={4} />

              <label className="mb-3 block cursor-pointer rounded-2xl border border-dashed border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-600">
                Add phone photos, screenshots, PDFs, or documents
                <input type="file" disabled={desktopPilot} multiple className="hidden" onChange={handleCaptureFiles} accept="image/*,application/pdf,.pdf,.doc,.docx,.txt,.eml,message/rfc822" />
              </label>

              {captureForm.attachments.length > 0 && (
                <div className="mb-4 space-y-2">
                  {captureForm.attachments.map((file) => (
                    <div key={file.id} className="flex items-center justify-between rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm">
                      <span className="truncate pr-3">{file.name}</span>
                      <button onClick={() => removeCaptureAttachment(file.id)} className="rounded-lg border border-lime-500 bg-white px-2 py-1 text-xs text-neutral-700 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">Remove</button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex gap-2">
                <button onClick={saveQuickCapture} className="flex-1 rounded-xl border border-lime-500 bg-white py-2 font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">Save to Review Queue</button>
                <button onClick={closeQuickCapture} className="flex-1 rounded-xl border border-lime-500 bg-white py-2 font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">Cancel</button>
              </div>
            </div>
          </div>
        )}

        {ledgerModalOpen && (
          <DialogShell
            key={`${selectedCaseId}:${editingLedgerId || "new"}`}
            title={editingLedgerId ? "Edit Ledger Entry" : "Add Ledger Entry"}
            description={editingLedgerId ? "Update money, payment, or claim details." : "Record money due, paid, withheld, or claimed."}
            width="standard"
            onRequestClose={requestCloseLedgerModal}
            dismissOnBackdrop={false}
            initialFocusRef={ledgerLabelInputRef}
            footer={ledgerModalFooter}
            className="proveit-ledger-editor-dialog"
          >

              <div className="space-y-4">
                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Label</label>
                  <input
                    type="text"
                    ref={ledgerLabelInputRef}
                    value={ledgerForm.label}
                    onChange={(e) => setLedgerForm({ ...ledgerForm, label: e.target.value })}
                    placeholder="e.g. Monthly Rent Payment"
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                  />
                </div>

                <details className="rounded-xl border border-neutral-200 bg-neutral-50 p-3">
                  <summary className="cursor-pointer text-sm font-semibold text-neutral-700">More details</summary>
                  <div className="mt-3 space-y-4">
                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Group</label>
                  <select
                    value={ledgerForm.groupMode}
                    onChange={(e) => {
                      const mode = e.target.value;
                      let newBatchLabel = ledgerForm.batchLabel;
                      if (mode === "none") newBatchLabel = "";
                      else if (mode !== "__new__") newBatchLabel = mode;
                      
                      setLedgerForm({ 
                        ...ledgerForm, 
                        groupMode: mode,
                        batchLabel: newBatchLabel
                      });
                    }}
                    className="w-full rounded-xl border border-neutral-300 p-3 bg-white focus:border-lime-500 outline-none"
                  >
                    <option value="none">No Group</option>
                    {Array.from(new Set((selectedCase?.ledger || [])
                      .map(item => item.batchLabel)
                      .filter(label => label && label.trim() !== "")))
                      .map(group => (
                        <option key={group} value={group}>{group}</option>
                      ))
                    }
                    <option value="__new__">Create New Group</option>
                  </select>
                </div>

                {ledgerForm.groupMode === "__new__" && (
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">New Group Name</label>
                    <input
                      type="text"
                      value={ledgerForm.batchLabel}
                      onChange={(e) => setLedgerForm({ ...ledgerForm, batchLabel: e.target.value })}
                      placeholder="e.g. Q1 Expenses"
                      className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                    />
                  </div>
                )}
                  </div>
                </details>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Type</label>
                    <select
                      value={ledgerForm.category}
                      onChange={(e) => setLedgerForm({ ...ledgerForm, category: e.target.value })}
                      className="w-full rounded-xl border border-neutral-300 p-3 bg-white"
                    >
                      <option value="rent">Rent</option>
                      <option value="installment">Installment</option>
                      <option value="deposit">Deposit</option>
                      <option value="furniture">Furniture</option>
                      <option value="repair">Repair</option>
                      <option value="utility">Utility</option>
                      <option value="legal">Legal</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Period</label>
                    <input
                      type="text"
                      value={ledgerForm.period}
                      onChange={(e) => setLedgerForm({ ...ledgerForm, period: e.target.value })}
                      placeholder="e.g. Jan 2024"
                      className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Expected Amount</label>
                    <input
                      type="number"
                      value={ledgerForm.expectedAmount}
                      onChange={(e) => setLedgerForm({ ...ledgerForm, expectedAmount: e.target.value })}
                      placeholder="0.00"
                      className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Paid Amount</label>
                    <input
                      type="number"
                      value={ledgerForm.paidAmount}
                      onChange={(e) => setLedgerForm({ ...ledgerForm, paidAmount: e.target.value })}
                      placeholder="0.00"
                      className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Payment Date</label>
                  <input
                    type="date"
                    value={ledgerForm.paymentDate}
                    onChange={(e) => setLedgerForm({ ...ledgerForm, paymentDate: e.target.value })}
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Status</label>
                    <select
                      value={ledgerForm.status}
                      onChange={(e) => setLedgerForm({ ...ledgerForm, status: e.target.value })}
                      className="w-full rounded-xl border border-neutral-300 p-3 bg-white"
                    >
                      <option value="planned">Planned</option>
                      <option value="paid">Paid</option>
                      <option value="part-paid">Part Paid</option>
                      <option value="unpaid">Unpaid</option>
                      <option value="disputed">Disputed</option>
                      <option value="refunded">Refunded</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Proof Status</label>
                    <select
                      value={ledgerForm.proofStatus}
                      onChange={(e) => setLedgerForm({ ...ledgerForm, proofStatus: e.target.value })}
                      className="w-full rounded-xl border border-neutral-300 p-3 bg-white"
                    >
                      <option value="missing">Missing</option>
                      <option value="partial">Partial</option>
                      <option value="confirmed">Confirmed</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Notes</label>
                  <textarea
                    value={ledgerForm.notes}
                    onChange={(e) => setLedgerForm({ ...ledgerForm, notes: e.target.value })}
                    placeholder="Additional details..."
                    rows={3}
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                  />
                </div>

                <div className="pt-2">
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-2">Linked Records</label>
                  <div className="max-h-40 overflow-y-auto space-y-2 pr-1 border border-neutral-200 rounded-xl p-2 bg-neutral-50/50">
                    {[
                      ...(selectedCase?.evidence || []).map(r => ({ ...r, _type: 'evidence', _label: 'Evidence' })),
                      ...(selectedCase?.incidents || []).map(r => ({ ...r, _type: 'incidents', _label: 'Incident' })),
                      ...(selectedCase?.documents || []).map(r => ({ ...r, _type: 'documents', _label: 'Document' })),
                      ...(selectedCase?.strategy || []).map(r => ({ ...r, _type: 'strategy', _label: 'Strategy' })),
                    ].map(rec => (
                      <label key={rec.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-white border border-transparent hover:border-neutral-200 transition-all cursor-pointer">
                        <input 
                          type="checkbox"
                          checked={(ledgerForm.linkedRecordIds || []).includes(rec.id)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setLedgerForm(prev => ({
                              ...prev,
                              linkedRecordIds: checked 
                                ? [...(prev.linkedRecordIds || []), rec.id]
                                : (prev.linkedRecordIds || []).filter(id => id !== rec.id)
                            }));
                          }}
                          className="h-4 w-4 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-neutral-800 truncate">{rec.title}</span>
                            <span className="text-[9px] font-bold uppercase text-neutral-400 bg-neutral-100 px-1 rounded">{rec._label}</span>
                          </div>
                          {(rec.eventDate || rec.date) && (
                            <div className="text-[10px] text-neutral-500">{rec.eventDate || rec.date}</div>
                          )}
                        </div>
                      </label>
                    ))}
                    {(!selectedCase?.evidence?.length && !selectedCase?.incidents?.length && !selectedCase?.documents?.length && !selectedCase?.strategy?.length) && (
                      <p className="text-[10px] text-neutral-400 italic text-center py-2">No records available to link.</p>
                    )}
                  </div>
                </div>
                <LinkedPartiesSelector
                  parties={selectedCase?.parties || []}
                  linkedPartyIds={ledgerForm.linkedPartyIds}
                  onChange={(linkedPartyIds) => setLedgerForm((prev) => ({ ...prev, linkedPartyIds }))}
                />
              </div>
          </DialogShell>
        )}

        {documentModalOpen && (
          <DialogShell
            key={`${selectedCaseId}:${documentModalMode}:${editingDocumentId || "new"}`}
            title={documentModalMode === "record" ? editingDocumentId ? "Edit Case Record" : "Add Case Record" : editingDocumentId ? "Edit Document" : "Add Document"}
            description={documentModalMode === "record" ? "Create or update a table-based tracking record. Structured values remain compatible with existing Case Records." : editingDocumentId ? "Update the original source or correspondence." : "Store the original letter, email, file, or correspondence."}
            width="wide"
            onRequestClose={requestCloseDocumentModal}
            dismissOnBackdrop={false}
            initialFocusRef={documentTitleInputRef}
            footer={documentModalFooter}
            className="proveit-document-editor-dialog"
          >
            <fieldset disabled={documentBusy} className="min-w-0">
              {documentModalMode === "record" ? (
              <div className="space-y-4">
                <section className="rounded-2xl border border-neutral-200 bg-neutral-50/60 p-4">
                  <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-neutral-500">Record Basics</h3>
                  <div className="space-y-4">
                    <div>
                      <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Title</label>
                      <input
                        type="text"
                        ref={documentTitleInputRef}
                        value={documentForm.title}
                        onChange={(e) => setDocumentForm({ ...documentForm, title: e.target.value })}
                        placeholder="Record title"
                        className="w-full rounded-xl border border-neutral-300 bg-white p-3 focus:border-lime-500 outline-none"
                      />
                    </div>

                    {renderDocumentSequenceGroupField()}

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Record Type</label>
                        <select
                          value={getRecordFormType(documentForm)}
                          onChange={(e) => updateRecordDocumentForm({ recordType: e.target.value })}
                          className="w-full rounded-xl border border-neutral-300 bg-white p-3"
                        >
                          {RECORD_TYPE_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>{option.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Status</label>
                        <input
                          type="text"
                          value={getRecordStatusText(documentForm)}
                          onChange={(e) => updateRecordDocumentForm({ status: e.target.value })}
                          placeholder="e.g. open, review, complete"
                          className="w-full rounded-xl border border-neutral-300 bg-white p-3 focus:border-lime-500 outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Purpose / What This Tracks</label>
                      <input
                        type="text"
                        value={getRecordFormPurpose(documentForm)}
                        onChange={(e) => updateRecordDocumentForm({ purpose: e.target.value })}
                        placeholder="e.g. Rent payments, work hours, compliance checks"
                        className="w-full rounded-xl border border-neutral-300 bg-white p-3 focus:border-lime-500 outline-none"
                      />
                    </div>

                    <div>
                      <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Date / Period</label>
                      <input
                        type="text"
                        value={getRecordPeriodText(documentForm)}
                        onChange={(e) => updateRecordDocumentForm({ period: e.target.value })}
                        placeholder="e.g. Jan-Mar 2026, 2026-01-01 to 2026-03-31"
                        className="w-full rounded-xl border border-neutral-300 bg-white p-3 focus:border-lime-500 outline-none"
                      />
                    </div>
                  </div>
                </section>

                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Notes / Interpretation</label>
                  <textarea
                    value={getRecordSummaryText(documentForm)}
                    onChange={(e) => updateRecordDocumentForm({ summary: e.target.value })}
                    placeholder="Optional notes about what this record means..."
                    rows={3}
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                  />
                </div>

                <section className="rounded-2xl border border-neutral-200 bg-white p-4">
                  <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-neutral-500">Links</h3>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Based on Evidence</label>
                  <p className="mb-3 text-xs text-neutral-500">Select evidence items used to calculate or create this tracking record.</p>
                  <div className="max-h-44 overflow-y-auto space-y-2 rounded-xl border border-neutral-200 bg-neutral-50/50 p-2 pr-1">
                    {(selectedCase?.evidence || []).map((evidenceItem) => (
                      <label key={evidenceItem.id} className="flex cursor-pointer items-center gap-3 rounded-lg border border-transparent p-2 transition-all hover:border-neutral-200 hover:bg-white">
                        <input
                          type="checkbox"
                          checked={(documentForm.basedOnEvidenceIds || []).includes(evidenceItem.id)}
                          onChange={() => toggleDocumentBasedOnEvidence(evidenceItem.id)}
                          className="h-4 w-4 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-neutral-800">{evidenceItem.title || "Untitled Evidence"}</span>
                            <span className="rounded bg-neutral-100 px-1 text-[9px] font-bold uppercase text-neutral-400">Evidence</span>
                          </div>
                          {(evidenceItem.eventDate || evidenceItem.date || evidenceItem.capturedAt) && (
                            <div className="text-[10px] text-neutral-500">{evidenceItem.eventDate || evidenceItem.date || evidenceItem.capturedAt}</div>
                          )}
                        </div>
                      </label>
                    ))}
                    {!(selectedCase?.evidence || []).length && (
                      <p className="py-2 text-center text-[10px] italic text-neutral-400">No evidence available.</p>
                    )}
                  </div>
                  <LinkedPartiesSelector
                    parties={selectedCase?.parties || []}
                    linkedPartyIds={documentForm.linkedPartyIds}
                    onChange={(linkedPartyIds) => setDocumentForm((prev) => ({ ...prev, linkedPartyIds }))}
                  />
                </section>

                <section className="rounded-2xl border border-neutral-200 bg-neutral-50/60 p-4">
                  <button
                    type="button"
                    onClick={() => setRecordAdvancedOpen((value) => !value)}
                    className="flex w-full items-center justify-between gap-3 text-left text-xs font-bold uppercase tracking-wider text-neutral-500"
                    aria-expanded={recordAdvancedOpen}
                  >
                    <span>Advanced / Metadata</span>
                    <span className="text-[10px] text-neutral-400">{recordAdvancedOpen ? "Hide" : "Show"}</span>
                  </button>
                  {recordAdvancedOpen && (
                    <div className="mt-4 space-y-3">
                      {editingDocumentId && (
                        <div>
                          <label className="mb-1 block text-xs font-bold uppercase text-neutral-400">Raw Tracking Table</label>
                          <p className="mb-2 text-xs text-neutral-500">Edit table text directly only when maintaining an existing custom or legacy record.</p>
                          <textarea
                            value={getRecordTableText(documentForm)}
                            onChange={(e) => updateRecordDocumentForm({ tableText: e.target.value })}
                            placeholder="Paste or write the tracking table rows here..."
                            rows={12}
                            className="w-full rounded-xl border border-neutral-300 bg-white p-3 font-mono text-sm outline-none focus:border-lime-500"
                          />
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-neutral-500">Use the generated table for normal entry. The legacy GPT formatting prompt remains optional.</p>
                        <div className="flex items-center gap-2">
                          {recordPromptCopied && <span className="text-[10px] font-bold uppercase tracking-wider text-lime-700">Copied</span>}
                          <button
                            type="button"
                            onClick={copyRecordGptPrompt}
                            className="rounded-lg border border-neutral-300 bg-white px-2 py-1 text-[10px] font-bold text-neutral-600 shadow-sm hover:bg-neutral-50 transition-colors"
                          >
                            Copy Legacy GPT Formatting Prompt
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-neutral-500">
                        Raw tracking-record text is kept for compatibility with existing records and exports.
                      </p>
                      <textarea
                        value={documentForm.textContent}
                        onChange={(e) => setDocumentForm((prev) => ({ ...prev, textContent: e.target.value }))}
                        rows={10}
                        className="w-full rounded-xl border border-neutral-300 bg-white p-3 font-mono text-sm outline-none focus:border-lime-500"
                      />
                    </div>
                  )}
                </section>
              </div>
              ) : (
              <div className="space-y-4">
                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Title</label>
                  <input
                    type="text"
                    ref={documentTitleInputRef}
                    value={documentForm.title}
                    onChange={(e) => setDocumentForm({ ...documentForm, title: e.target.value })}
                    placeholder="Document Title"
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                  />
                </div>

                {renderDocumentSequenceGroupField()}

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Category</label>
                    <select
                      value={documentForm.category}
                      onChange={(e) => setDocumentForm({ ...documentForm, category: e.target.value })}
                      className="w-full rounded-xl border border-neutral-300 p-3 bg-white"
                    >
                      <option value="legal">Legal</option>
                      <option value="medical">Medical</option>
                      <option value="financial">Financial</option>
                      <option value="correspondence">Correspondence</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Document Date</label>
                    <input
                      type="date"
                      value={documentForm.documentDate}
                      onChange={(e) => setDocumentForm({ ...documentForm, documentDate: e.target.value })}
                      className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Source</label>
                  <input
                    type="text"
                    value={documentForm.source}
                    onChange={(e) => setDocumentForm({ ...documentForm, source: e.target.value })}
                    placeholder="e.g. Email from HR, Mail from Landlord"
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Summary</label>
                  <textarea
                    value={documentForm.summary}
                    onChange={(e) => setDocumentForm({ ...documentForm, summary: e.target.value })}
                    placeholder="Briefly describe what this document is about..."
                    rows={2}
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                    <label className="block text-xs font-bold uppercase text-neutral-400">Text Content</label>
                    <div className="flex items-center gap-2">
                      {documentPromptCopied && (
                        <span className="text-[10px] font-bold uppercase tracking-wider text-lime-700">Copied</span>
                      )}
                      <button
                        type="button"
                        onClick={copyDocumentGptPrompt}
                        className="rounded-lg border border-neutral-300 bg-white px-2 py-1 text-[10px] font-bold text-neutral-600 shadow-sm hover:bg-neutral-50 transition-colors"
                      >
                        Copy GPT Prompt
                      </button>
                    </div>
                  </div>
                  <textarea
                    value={documentForm.textContent}
                    onChange={(e) => setDocumentForm({ ...documentForm, textContent: e.target.value })}
                    placeholder="Full text content or OCR result..."
                    rows={8}
                    className="w-full rounded-xl border border-neutral-300 p-3 focus:border-lime-500 outline-none font-mono text-sm"
                  />
                </div>

                <div className="pt-2">
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-1">Attachments</label>
                  <p className="text-[10px] text-neutral-500 mb-3">Upload supporting files for this document.</p>
                  
                  <input
                    type="file"
                    disabled={desktopPilot}
                    id="document-attachments-input"
                    multiple
                    onChange={handleDocumentFiles}
                    className="hidden"
                  />
                  
                  <button
                    type="button"
                    onClick={() => desktopPilot ? handleDocumentFiles() : document.getElementById('document-attachments-input').click()}
                    className="mb-3 rounded-xl border border-lime-500 bg-white px-4 py-2 text-xs font-bold text-neutral-800 shadow-sm hover:bg-lime-50 transition-all active:scale-95"
                  >
                    {desktopLive ? "Attach Document" : desktopPilot ? "Select test files" : "Attach Document"}
                  </button>

                  {documentForm.attachments?.length > 0 ? (
                    <div className="space-y-2">
                      {documentForm.attachments.map((att) => (
                        <div key={att.id} className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm">
                          <div className="flex-1 min-w-0 text-left">
                            <div className="truncate font-medium text-neutral-800">{att.name}</div>
                            <div className="text-[9px] font-bold uppercase text-neutral-400">{att.type || att.mimeType || "file"}</div>
                          </div>
                          <button
                            type="button"
                            disabled={desktopPilot}
                            onClick={() => removeDocumentAttachment(att.id)}
                            className="shrink-0 rounded-lg border border-neutral-300 bg-white px-2 py-1 text-[10px] font-bold text-red-600 shadow-sm hover:bg-red-50 transition-colors"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[10px] text-neutral-400 italic">No attachments added yet.</p>
                  )}
                </div>

                <div className="pt-2">
                  <label className="text-xs font-bold uppercase text-neutral-400 block mb-2">Linked Records</label>
                  <div className="max-h-40 overflow-y-auto space-y-2 pr-1 border border-neutral-200 rounded-xl p-2 bg-neutral-50/50">
                    {[
                      ...(selectedCase?.evidence || []).map(r => ({ ...r, _type: 'evidence', _label: 'Evidence' })),
                      ...(selectedCase?.incidents || []).map(r => ({ ...r, _type: 'incidents', _label: 'Incident' })),
                      ...(selectedCase?.strategy || []).map(r => ({ ...r, _type: 'strategy', _label: 'Strategy' })),
                    ].map(rec => (
                      <label key={rec.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-white border border-transparent hover:border-neutral-200 transition-all cursor-pointer">
                        <input 
                          type="checkbox"
                          checked={(documentForm.linkedRecordIds || []).includes(rec.id)}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setDocumentForm(prev => ({
                              ...prev,
                              linkedRecordIds: checked 
                                ? [...(prev.linkedRecordIds || []), rec.id]
                                : (prev.linkedRecordIds || []).filter(id => id !== rec.id)
                            }));
                          }}
                          className="h-4 w-4 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
                        />
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-neutral-800 truncate">{rec.title}</span>
                            <span className="text-[9px] font-bold uppercase text-neutral-400 bg-neutral-100 px-1 rounded">{rec._label}</span>
                          </div>
                          {(rec.eventDate || rec.date) && (
                            <div className="text-[10px] text-neutral-500">{rec.eventDate || rec.date}</div>
                          )}
                        </div>
                      </label>
                    ))}
                    {(!selectedCase?.evidence?.length && !selectedCase?.incidents?.length && !selectedCase?.strategy?.length) && (
                      <p className="text-[10px] text-neutral-400 italic text-center py-2">No records available to link.</p>
                    )}
                  </div>
                </div>
                <LinkedPartiesSelector
                  parties={selectedCase?.parties || []}
                  linkedPartyIds={documentForm.linkedPartyIds}
                  onChange={(linkedPartyIds) => setDocumentForm((prev) => ({ ...prev, linkedPartyIds }))}
                />
              </div>
              )}
            </fieldset>
          </DialogShell>
        )}

        {viewingRecord && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setViewingRecord(null)}>
            <div className="w-full max-w-lg rounded-3xl bg-white shadow-xl flex flex-col max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
              <div className="p-6 border-b border-neutral-100 flex justify-between items-start">
                <div>
                  <h2 className="text-xl font-semibold">Evidence Details</h2>
                  <div className="mt-1 flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-neutral-400">
                    <span>ID: {viewingRecord.id?.substring(0, 8)}</span>
                    <span className="px-2 py-0.5 rounded border border-neutral-200 bg-neutral-50 text-neutral-600">
                      {viewingRecord.status?.replace('_', ' ')}
                    </span>
                  </div>
                </div>
                <button onClick={() => setViewingRecord(null)} className="p-2 hover:bg-neutral-100 rounded-full transition-colors">✕</button>
              </div>
              
              <div className="p-6 overflow-y-auto flex-1 space-y-6">
                <div className="space-y-1">
                  <h3 className="text-lg font-bold text-neutral-900">{viewingRecord.title}</h3>
                  <p className="text-sm text-neutral-500">{viewingRecord.date}</p>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Importance</span>
                    <div className="text-sm font-semibold capitalize">{viewingRecord.importance}</div>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Relevance</span>
                    <div className="text-sm font-semibold capitalize">{viewingRecord.relevance}</div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Evidence Type</span>
                    <div className="text-sm font-semibold">{EVIDENCE_TYPE_LABELS[viewingRecord.evidenceType] || EVIDENCE_TYPE_LABELS.observed}</div>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Source Type</span>
                    <div className="text-sm capitalize">{viewingRecord.sourceType}</div>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Captured At</span>
                    <div className="text-sm">{viewingRecord.capturedAt || viewingRecord.date}</div>
                  </div>
                </div>

                {viewingRecord.description && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Description</span>
                    <p className="text-sm text-neutral-700 whitespace-pre-wrap">{viewingRecord.description}</p>
                  </div>
                )}

                {viewingRecord.notes && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Internal Notes</span>
                    <p className="text-sm text-neutral-500 bg-neutral-50 p-3 rounded-xl border border-neutral-100 italic">{viewingRecord.notes}</p>
                  </div>
                )}

                <PartyLinksRow linkedPartyIds={viewingRecord.linkedPartyIds} parties={selectedCase?.parties || []} />

                {relatedTrackingRecordsForViewing.length > 0 && (
                  <div className="space-y-3 pt-4 border-t border-neutral-100">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Used by Tracking Records</span>
                    <div className="space-y-2">
                      {relatedTrackingRecordsForViewing.map((record) => (
                        <div key={record.id} className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold text-neutral-800">{record.title || "Untitled Tracking Record"}</div>
                            <div className="text-[10px] font-bold uppercase text-neutral-400">Tracking Record</div>
                          </div>
                          <button
                            onClick={() => {
                              setViewingRecord(null);
                              window.setTimeout(() => {
                                openDocumentModal(record, record.id, "record");
                              }, 50);
                            }}
                            className="rounded-lg border border-lime-500 bg-white px-2 py-1 text-[10px] font-bold text-neutral-700 shadow-sm hover:bg-lime-50 transition-colors"
                          >
                            Open
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {viewingRecord.tags?.length > 0 && (
                  <div className="space-y-1">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400">Tags</span>
                    <div className="flex flex-wrap gap-1 mt-1">
                      {viewingRecord.tags.map(tag => (
                        <span key={tag} className="px-2 py-0.5 rounded-full bg-neutral-100 text-[10px] font-medium text-neutral-600 border border-neutral-200">{tag}</span>
                      ))}
                    </div>
                  </div>
                )}

                <AttachmentPreview 
                  attachments={viewingRecord.attachments || []}
                  imageCache={imageCache}
                  onPreview={setPreviewFile}
                />
              </div>

              <div className="p-6 border-t border-neutral-100">
                <button onClick={() => setViewingRecord(null)} className="w-full rounded-xl bg-neutral-900 py-2 font-medium text-white shadow-sm hover:bg-neutral-800 transition-colors">Close</button>
              </div>
            </div>
          </div>
        )}

        {previewFile && (
          <FilePreviewModal
            file={previewFile}
            imageCache={imageCache}
            onClose={() => setPreviewFile(null)}
          />
        )}
      </div>
      </main>
    </div>
    );
}
