import { desktopPilot, desktopLive, desktopReadOnly } from "../platform/runtime.js";
import { useState, useEffect, useMemo, useRef } from "react";
import { EVIDENCE_ROLES, EVIDENCE_TYPES, INCIDENT_LINK_TYPES } from "../domain/caseDomain.js";
import { prepareRecordFormForSave, suggestEvidenceMetadataForForm } from "../domain/recordFormDomain.js";
import { getCaseIssueSelectionOptions, getIssueDisplayLabel, resolveCaseIssue } from "../domain/issueDomain.js";
import LinkedPartiesSelector from "./caseDetail/LinkedPartiesSelector";
import StrategyEditorSection from "./StrategyEditorSection";
import DialogShell from "./shared/DialogShell";

const INCIDENT_EVIDENCE_STATUS_OPTIONS = [
  { value: "documented", label: "Documented" },
  { value: "witnessed", label: "Witnessed" },
  { value: "contextual", label: "Contextual" },
  { value: "unverified", label: "Unverified" },
  { value: "needs_evidence", label: "Needs Evidence" },
];

const EVIDENCE_TYPE_LABELS = {
  documented: "Documented (file, screenshot, log)",
  witnessed: "Witness Statement",
  observed: "Observation (personal)",
  verbal: "Verbal / Meeting",
  derived: "Derived / Calculated",
};

const EVIDENCE_ROLE_LABELS = {
  ANCHOR_EVIDENCE: "Anchor Evidence",
  SUPPORTING_EVIDENCE: "Supporting Evidence",
  TIMELINE_EVIDENCE: "Timeline Evidence",
  MEDICAL_EVIDENCE: "Medical Evidence",
  COMMUNICATION_EVIDENCE: "Communication Evidence",
  OPERATIONAL_EVIDENCE: "Operational Evidence",
  CORROBORATING_EVIDENCE: "Corroborating Evidence",
  OTHER: "Other",
};

const EVIDENCE_SUGGESTION_FIELDS = [
  "evidenceRole",
  "functionSummary",
  "sequenceGroup",
  "relevance",
  "importance",
];

const EVIDENCE_TEMPLATE_OPTIONS = [
  "Photo",
  "WhatsApp / Email",
  "Medical",
  "Schedule / Roster",
  "Logbook / Record",
  "Receipt / Payment",
  "General document",
];

const EVIDENCE_TEMPLATE_CONFIG = {
  Photo: {
    sourceType: "digital",
    evidenceRole: "CORROBORATING_EVIDENCE",
    descriptionHelp: "Describe what is visible, when it was captured, and why the image matters.",
    descriptionPlaceholder: "Example: Photo taken on 12 March showing the damaged bathroom ceiling after the leak. Captured the same evening after I reported it.",
    functionSummaryHelp: "Explain what the image helps confirm or visually support.",
    functionSummaryPlaceholder: "Example: Helps visually confirm the extent of the ceiling damage immediately after the leak.",
  },
  "WhatsApp / Email": {
    sourceType: "digital",
    evidenceRole: "COMMUNICATION_EVIDENCE",
    descriptionHelp: "Summarize the message, who sent it, when it was sent, and the key point.",
    descriptionPlaceholder: "Example: Screenshot of WhatsApp messages from the manager on 18 April confirming the shift change and acknowledging my complaint.",
    functionSummaryHelp: "Explain what the message helps prove, such as notice, acknowledgement, or a request.",
    functionSummaryPlaceholder: "Example: Helps prove the employer received notice of the issue and acknowledged it in writing.",
  },
  Medical: {
    sourceType: "other",
    evidenceRole: "MEDICAL_EVIDENCE",
    descriptionHelp: "Describe the medical document or record, who issued it, and the relevant finding or treatment.",
    descriptionPlaceholder: "Example: GP note dated 6 May confirming lower-back pain, prescribed rest, and referral for physiotherapy.",
    functionSummaryHelp: "Explain what the medical item helps establish about injury, symptoms, treatment, or timing.",
    functionSummaryPlaceholder: "Example: Helps prove the injury symptoms were documented by a clinician within two days of the incident.",
  },
  "Schedule / Roster": {
    sourceType: "digital",
    evidenceRole: "OPERATIONAL_EVIDENCE",
    descriptionHelp: "Describe the schedule or roster, the dates covered, and the relevant shift or staffing detail.",
    descriptionPlaceholder: "Example: Weekly rota for 22 to 28 April showing I was assigned the overnight shift on 24 April.",
    functionSummaryHelp: "Explain what the schedule helps prove about attendance, assignments, or timing.",
    functionSummaryPlaceholder: "Example: Helps prove I was scheduled to work the overnight shift on the date of the incident.",
  },
  "Logbook / Record": {
    sourceType: "other",
    evidenceRole: "TIMELINE_EVIDENCE",
    descriptionHelp: "Describe the log or record, the period it covers, and the key entry that matters.",
    descriptionPlaceholder: "Example: Maintenance log covering 1 to 15 June with repeated entries showing unresolved leak complaints.",
    functionSummaryHelp: "Explain what the record helps establish across the timeline or sequence of events.",
    functionSummaryPlaceholder: "Example: Helps prove the issue was ongoing and repeatedly logged before any repair action was taken.",
  },
  "Receipt / Payment": {
    sourceType: "digital",
    evidenceRole: "ANCHOR_EVIDENCE",
    descriptionHelp: "Describe the receipt or payment record, the date, amount, and what it was for.",
    descriptionPlaceholder: "Example: Bank transfer receipt dated 2 February showing payment of EUR 850 for rent to the landlord's account.",
    functionSummaryHelp: "Explain what the payment record helps prove about amount, timing, or transaction completion.",
    functionSummaryPlaceholder: "Example: Helps prove the rent payment was made in full on 2 February.",
  },
  "General document": {
    sourceType: "other",
    evidenceRole: "SUPPORTING_EVIDENCE",
    descriptionHelp: "Describe the document, who issued it, its date, and the important part.",
    descriptionPlaceholder: "Example: Formal letter from the landlord dated 10 March setting out repair delays and proposed next steps.",
    functionSummaryHelp: "Explain what the document helps support or clarify in the case.",
    functionSummaryPlaceholder: "Example: Helps support the timeline by showing the landlord responded after repeated follow-up.",
  },
};

const AUTO_SUGGEST_DESCRIPTION_THRESHOLD = 20;
const SHOW_METADATA_SUGGESTIONS = false;
const CREATE_NEW_SEQUENCE_GROUP_OPTION = "__create_new_sequence_group__";
const SEQUENCE_GROUP_RECORD_TYPES = ["evidence", "incidents", "strategy"];
const STRUCTURED_EVIDENCE_FIELDS = [
  "isMilestone",
  "importance",
  "relevance",
  "status",
  "evidenceRole",
  "sequenceGroup",
  "functionSummary",
  "linkedIncidentIds",
  "reviewNotes",
  "sourceType",
  "capturedAt",
];

function isTrackingRecordDocument(doc) {
  return typeof doc?.textContent === "string" && doc.textContent.includes("[TRACK RECORD]");
}

function getTrackingRecordTypeLabel(doc) {
  const match = safeText(doc?.textContent).match(/^\s*type:\s*(.+)$/im);
  const value = match?.[1]?.trim().toLowerCase() || "";
  if (value === "payment_tracker" || value === "financial") return "Financial";
  if (value === "work_time") return "Work Time";
  if (value === "compliance") return "Compliance";
  if (value === "custom") return "Custom";
  return "Record";
}

function safeText(value) {
  return typeof value === "string" ? value : "";
}

function getTrackingRecordSummary(doc) {
  return safeText(doc?.summary) || safeText(doc?.source) || safeText(doc?.textContent).slice(0, 160);
}

function buildStrategyLinkableItems(selectedCase, currentRecordId) {
  const documents = Array.isArray(selectedCase?.documents) ? selectedCase.documents : [];
  const trackingRecords = documents.filter(isTrackingRecordDocument);
  const trackingRecordIds = new Set(trackingRecords.map((record) => record.id));
  const regularDocuments = documents.filter((record) => !trackingRecordIds.has(record.id));

  return [
    ...(Array.isArray(selectedCase?.incidents) ? selectedCase.incidents : []).map((record) => ({
      ...record,
      _linkType: "incidents",
      _linkLabel: "Incident",
    })),
    ...(Array.isArray(selectedCase?.evidence) ? selectedCase.evidence : []).map((record) => ({
      ...record,
      _linkType: "evidence",
      _linkLabel: "Evidence",
    })),
    ...regularDocuments.map((record) => ({
      ...record,
      _linkType: "documents",
      _linkLabel: "Document",
    })),
    ...trackingRecords.map((record) => ({
      ...record,
      _linkType: "tracking",
      _linkLabel: getTrackingRecordTypeLabel(record),
    })),
  ].filter((record) => record.id && record.id !== currentRecordId);
}

function getEvidenceAttachmentCount(recordForm) {
  const attachments = [
    ...(Array.isArray(recordForm?.attachments) ? recordForm.attachments : []),
    ...(Array.isArray(recordForm?.availability?.digital?.files) ? recordForm.availability.digital.files : []),
  ];
  const seen = new Set();

  for (const attachment of attachments) {
    const key = attachment?.id || attachment?.name || attachment?.storage?.imageId;
    seen.add(key || attachment);
  }

  return seen.size;
}

function hasMeaningfulEvidenceMetadataValue(field, value) {
  if (field === "evidenceRole") return Boolean(value && value !== "OTHER");
  if (field === "relevance") return Boolean(value && value !== "medium");
  if (field === "importance") return Boolean(value && value !== "unreviewed");
  return typeof value === "string" && value.trim().length > 0;
}

function applySafeAutoEvidenceSuggestions(recordForm, selectedCase, userEditedFields) {
  const suggestedForm = suggestEvidenceMetadataForForm(recordForm, selectedCase);

  return EVIDENCE_SUGGESTION_FIELDS.reduce((nextForm, field) => {
    if (userEditedFields[field] || hasMeaningfulEvidenceMetadataValue(field, recordForm[field])) {
      return nextForm;
    }

    return { ...nextForm, [field]: suggestedForm[field] };
  }, recordForm);
}

function hasStructuredEvidenceValue(recordForm, field) {
  if (field === "isMilestone") return !!recordForm?.isMilestone;
  if (field === "evidenceRole") return Boolean(recordForm?.evidenceRole && recordForm.evidenceRole !== "OTHER");
  if (field === "relevance") return Boolean(recordForm?.relevance && recordForm.relevance !== "medium");
  if (field === "importance") return Boolean(recordForm?.importance && recordForm.importance !== "unreviewed");
  if (field === "status") return Boolean(recordForm?.status && recordForm.status !== "needs_review");
  if (field === "linkedIncidentIds") return Array.isArray(recordForm?.linkedIncidentIds) && recordForm.linkedIncidentIds.length > 0;
  if (field === "capturedAt") return Boolean(recordForm?.capturedAt && recordForm.capturedAt !== recordForm?.date);
  return typeof recordForm?.[field] === "string" && recordForm[field].trim().length > 0;
}

function hasStructuredEvidenceContent(recordForm) {
  return STRUCTURED_EVIDENCE_FIELDS.some((field) => hasStructuredEvidenceValue(recordForm, field));
}

function getMeaningfulSuggestedEvidenceFields(recordForm, suggestedForm) {
  return EVIDENCE_SUGGESTION_FIELDS.filter((field) => {
    const currentValue = recordForm?.[field];
    const suggestedValue = suggestedForm?.[field];

    if (field === "evidenceRole") {
      return suggestedValue && suggestedValue !== "OTHER" && suggestedValue !== currentValue;
    }

    if (field === "relevance") {
      return suggestedValue && suggestedValue !== "medium" && suggestedValue !== currentValue;
    }

    if (field === "importance") {
      return suggestedValue && suggestedValue !== "unreviewed" && suggestedValue !== currentValue;
    }

    return typeof suggestedValue === "string" && suggestedValue.trim().length > 0 && suggestedValue !== currentValue;
  });
}

export default function RecordModal({
  recordType,
  selectedCase,
  caseParties = [],
  recordForm,
  setRecordForm,
  handleRecordFiles,
  removeRecordAttachment,
  saveRecord,
  closeRecordModal,
  focusField,
  focusHint,
  onPreviewFile,
  openEditRecordModal,
  openDocumentModal,
  onCreateEvidenceFromIncident,
}) {
  const [isLinking, setIsLinking] = useState(false);
  const [tempSelection, setTempSelection] = useState([]);
  const [selectedLinkedRecordId, setSelectedLinkedRecordId] = useState("");
  const [hasAutoSuggested, setHasAutoSuggested] = useState(false);
  const [showAutoSuggestedIndicator, setShowAutoSuggestedIndicator] = useState(false);
  const [showAdvancedEvidenceDetails, setShowAdvancedEvidenceDetails] = useState(false);
  const [showAdvancedIncidentDetails, setShowAdvancedIncidentDetails] = useState(false);
  const [userEditedSuggestionFields, setUserEditedSuggestionFields] = useState({});
  const [sequenceGroupMode, setSequenceGroupMode] = useState("");
  const [selectedEvidenceTemplate, setSelectedEvidenceTemplate] = useState("");
  const titleInputRef = useRef(null);
  const initialFormFingerprintRef = useRef(JSON.stringify(recordForm));
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);
  const dateInputRef = useRef(null);
  const descriptionTextareaRef = useRef(null);
  const initialAutoSuggestInputsRef = useRef({
    attachmentCount: getEvidenceAttachmentCount(recordForm),
    descriptionLength: (recordForm.description || "").trim().length,
  });
  const incidentLinkRefs = Array.isArray(recordForm.linkedIncidentRefs) ? recordForm.linkedIncidentRefs : [];
  const incidentOptions = (selectedCase.incidents || []).filter((incident) => incident.id !== recordForm.id);
  const linkedEvidenceIncidentIds = Array.isArray(recordForm.linkedIncidentIds) ? recordForm.linkedIncidentIds : [];
  const linkedIncidentRecordIds = Array.isArray(recordForm.linkedRecordIds) ? recordForm.linkedRecordIds : [];
  const supportsSequenceGroup = SEQUENCE_GROUP_RECORD_TYPES.includes(recordType);
  const trackingRecords = (selectedCase.documents || []).filter(isTrackingRecordDocument);
  const linkedTrackingRecords = linkedIncidentRecordIds
    .map((recordId) => trackingRecords.find((record) => record.id === recordId))
    .filter(Boolean);
  const availableTrackingRecords = trackingRecords.filter((record) => !linkedIncidentRecordIds.includes(record.id));
  const strategyLinkableItems = useMemo(
    () => buildStrategyLinkableItems(selectedCase, recordForm.id),
    [selectedCase, recordForm.id]
  );
  const evidenceAttachmentCount = getEvidenceAttachmentCount(recordForm);
  const evidenceTypeValue = recordForm.evidenceType || (evidenceAttachmentCount > 0 ? "documented" : "observed");
  const evidenceSuggestion = SHOW_METADATA_SUGGESTIONS && recordType === "evidence"
    ? suggestEvidenceMetadataForForm(recordForm, selectedCase)
    : null;
  const meaningfulSuggestionFields = evidenceSuggestion
    ? getMeaningfulSuggestedEvidenceFields(recordForm, evidenceSuggestion)
    : [];
  const canApplyEvidenceSuggestion = meaningfulSuggestionFields.length > 0;
  const hasStructuredEvidenceDetails = recordType === "evidence" && hasStructuredEvidenceContent(recordForm);
  const hasStructuredIncidentDetails = recordType === "incidents" && (
    !!recordForm.isMilestone ||
    (recordForm.status && recordForm.status !== "open") ||
    (recordForm.evidenceStatus && recordForm.evidenceStatus !== "needs_evidence") ||
    safeText(recordForm.sequenceGroup).trim() ||
    (Array.isArray(recordForm.linkedEvidenceIds) && recordForm.linkedEvidenceIds.length > 0) ||
    (Array.isArray(recordForm.linkedIncidentRefs) && recordForm.linkedIncidentRefs.length > 0) ||
    (Array.isArray(recordForm.linkedRecordIds) && recordForm.linkedRecordIds.length > 0)
  );
  const existingSequenceGroups = useMemo(() => {
    if (!supportsSequenceGroup) return [];

        const normalizedCurrentValue = safeText(recordForm.sequenceGroup).trim().toLowerCase();
        const activeSequenceRecords = [
          ...(Array.isArray(selectedCase?.evidence) ? selectedCase.evidence : []),
          ...(Array.isArray(selectedCase?.incidents) ? selectedCase.incidents : []),
          ...(Array.isArray(selectedCase?.documents) ? selectedCase.documents : []),
          ...(Array.isArray(selectedCase?.strategy) ? selectedCase.strategy : []),
        ];
        const sorted = activeSequenceRecords
          .filter((item) => item?.id !== recordForm.id)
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
  }, [recordForm.id, recordForm.sequenceGroup, selectedCase, supportsSequenceGroup]);
  const strategyIssueOptions = useMemo(() => {
    if (recordType !== "strategy") return [];
    return getCaseIssueSelectionOptions(selectedCase);
  }, [recordType, selectedCase]);
  const resolvedStrategyIssue = useMemo(() => (
    recordType === "strategy"
      ? resolveCaseIssue(selectedCase, {
        issueId: recordForm.sequenceGroupId,
        issueName: recordForm.sequenceGroup,
      })
      : null
  ), [recordForm.sequenceGroup, recordForm.sequenceGroupId, recordType, selectedCase]);
  const activeEvidenceTemplate = recordType === "evidence" && selectedEvidenceTemplate
    ? EVIDENCE_TEMPLATE_CONFIG[selectedEvidenceTemplate]
    : null;
  const evidenceQualityHints = recordType === "evidence"
    ? [
        !safeText(recordForm.functionSummary).trim()
          ? "Function Summary is empty — this makes it harder to understand what the evidence proves."
          : null,
        !(Array.isArray(recordForm.linkedIncidentIds) && recordForm.linkedIncidentIds.length > 0)
          ? "No linked incident selected — consider linking this evidence to the incident it supports."
          : null,
        safeText(recordForm.description).trim().length < 20
          ? "Description is very short — add what the item is, where it came from, and what it shows."
          : null,
        selectedEvidenceTemplate &&
        (!recordForm.evidenceRole || recordForm.evidenceRole === "OTHER") &&
        activeEvidenceTemplate?.evidenceRole &&
        activeEvidenceTemplate.evidenceRole !== "OTHER"
          ? `Evidence Role is still set to Other — the ${selectedEvidenceTemplate} template usually fits a stronger classification.`
          : null,
      ].filter(Boolean)
    : [];

  const toggleEvidenceLink = (id) => {
    setTempSelection(prev => 
      prev.includes(id) ? prev.filter(i => i !== id) : [...prev, id]
    );
  };

  const handleConfirmLinks = () => {
    const targetField = "linkedEvidenceIds";
    const nextLinkedEvidenceIds = Array.from(new Set([...(recordForm[targetField] || []), ...tempSelection]));
    setRecordForm({
      ...recordForm,
      [targetField]: nextLinkedEvidenceIds,
      evidenceStatus: recordType === "incidents" && nextLinkedEvidenceIds.length > 0 && (!recordForm.evidenceStatus || recordForm.evidenceStatus === "needs_evidence")
        ? "documented"
        : recordForm.evidenceStatus,
    });
    setIsLinking(false);
    setTempSelection([]);
  };

  const getIncidentOptionsForLinkRow = (rowIndex) => {
    const selectedIncidentIds = new Set(
      incidentLinkRefs
        .filter((_, index) => index !== rowIndex)
        .map((ref) => ref.incidentId)
    );

    return incidentOptions.filter((incident) => !selectedIncidentIds.has(incident.id));
  };

  const addIncidentLinkRef = () => {
    const selectedIncidentIds = new Set(incidentLinkRefs.map((ref) => ref.incidentId));
    const nextIncident = incidentOptions.find((incident) => !selectedIncidentIds.has(incident.id));

    if (!nextIncident) return;

    setRecordForm({
      ...recordForm,
      linkedIncidentRefs: [
        ...incidentLinkRefs,
        { incidentId: nextIncident.id, type: "RELATED_TO" },
      ],
    });
  };

  const updateIncidentLinkRef = (index, patch) => {
    const nextRefs = incidentLinkRefs.map((ref, refIndex) => {
      if (refIndex !== index) return ref;
      return { ...ref, ...patch };
    });

    const seenIncidentIds = new Set();
    setRecordForm({
      ...recordForm,
      linkedIncidentRefs: nextRefs.filter((ref) => {
        if (!ref.incidentId || seenIncidentIds.has(ref.incidentId)) return false;
        seenIncidentIds.add(ref.incidentId);
        return true;
      }),
    });
  };

  const removeIncidentLinkRef = (index) => {
    setRecordForm({
      ...recordForm,
      linkedIncidentRefs: incidentLinkRefs.filter((_, refIndex) => refIndex !== index),
    });
  };

  const toggleLinkedEvidenceIncident = (incidentId) => {
    setRecordForm({
      ...recordForm,
      linkedIncidentIds: linkedEvidenceIncidentIds.includes(incidentId)
        ? linkedEvidenceIncidentIds.filter((id) => id !== incidentId)
        : [...linkedEvidenceIncidentIds, incidentId],
    });
  };

  const unlinkEvidenceFromIncidentForm = (evidenceId) => {
    const nextLinkedEvidenceIds = (recordForm.linkedEvidenceIds || []).filter((id) => String(id) !== String(evidenceId));
    setRecordForm({
      ...recordForm,
      linkedEvidenceIds: nextLinkedEvidenceIds,
      evidenceStatus: recordType === "incidents" && nextLinkedEvidenceIds.length === 0
        ? "needs_evidence"
        : recordForm.evidenceStatus,
    });
  };

  const linkSelectedRecordToIncident = () => {
    if (!selectedLinkedRecordId) return;
    setRecordForm({
      ...recordForm,
      linkedRecordIds: Array.from(new Set([...linkedIncidentRecordIds, selectedLinkedRecordId])),
    });
    setSelectedLinkedRecordId("");
  };

  const unlinkRecordFromIncidentForm = (recordId) => {
    setRecordForm({
      ...recordForm,
      linkedRecordIds: linkedIncidentRecordIds.filter((id) => id !== recordId),
    });
  };

  const toggleStrategyLinkedRecord = (recordId) => {
    setRecordForm({
      ...recordForm,
      linkedRecordIds: linkedIncidentRecordIds.includes(recordId)
        ? linkedIncidentRecordIds.filter((id) => id !== recordId)
        : [...linkedIncidentRecordIds, recordId],
    });
  };

  const handleSuggestEvidenceMetadata = () => {
    if (!evidenceSuggestion) return;
    setRecordForm(evidenceSuggestion);
  };

  const updateSuggestedMetadataField = (field, value) => {
    setUserEditedSuggestionFields((prev) => ({ ...prev, [field]: true }));
    setRecordForm({ ...recordForm, [field]: value });
  };

  const handleEvidenceTemplateChange = (templateName) => {
    setSelectedEvidenceTemplate(templateName);
    if (!templateName) return;

    const template = EVIDENCE_TEMPLATE_CONFIG[templateName];
    if (!template) return;

    setRecordForm((currentForm) => {
      const nextForm = { ...currentForm };

      if (!currentForm.sourceType || currentForm.sourceType === "other") {
        nextForm.sourceType = template.sourceType;
      }

      if (!currentForm.evidenceRole || currentForm.evidenceRole === "OTHER") {
        nextForm.evidenceRole = template.evidenceRole;
      }

      return nextForm;
    });
  };

  const updateEvidenceLocation = (index, patch) => {
    setRecordForm((currentForm) => {
      const locations = Array.isArray(currentForm.locations) ? currentForm.locations : [];
      return {
        ...currentForm,
        locations: locations.map((location, locationIndex) => (
          locationIndex === index ? { ...location, ...patch } : location
        )),
      };
    });
  };

  const addEvidenceLocation = (type) => {
    setRecordForm((currentForm) => ({
      ...currentForm,
      locations: [
        ...(Array.isArray(currentForm.locations) ? currentForm.locations : []),
        { type, label: "", reference: "", coverage: "", notes: "", ...(type === "physical" ? { physicalState: "" } : {}) },
      ],
    }));
  };

  const removeEvidenceLocation = (index) => {
    setRecordForm((currentForm) => ({
      ...currentForm,
      locations: (Array.isArray(currentForm.locations) ? currentForm.locations : []).filter((_, locationIndex) => locationIndex !== index),
    }));
  };

  const handleSubmitRecord = () => {
    // The native Strategy handler applies only changed fields; do not normalize
    // unrelated legacy values with the browser form adapter.
    const preparedForm = desktopLive && recordType === "strategy" ? recordForm : prepareRecordFormForSave(recordForm, recordType, caseParties);
    const payload = {
      ...preparedForm,
      isMilestone: !!preparedForm.isMilestone,
    };
    saveRecord(payload);
  };

  const requestRecordClose = () => {
    if (isLinking) {
      setIsLinking(false);
    } else if (initialFormFingerprintRef.current !== JSON.stringify(recordForm)) {
      setDiscardPromptOpen(true);
    } else {
      closeRecordModal();
    }
  };

  const isEdit = !!recordForm.id;
  const typeLabelMap = {
    evidence: "Evidence",
    incidents: "Incident",
    strategy: "Strategy",
    documents: "Document",
    Document: "Document",
  };

  const typeLabel = typeLabelMap[recordType] || recordType;

  useEffect(() => {
    if (!focusField || isLinking) return;

    const fieldRefs = {
      title: titleInputRef,
      date: dateInputRef,
      description: descriptionTextareaRef,
    };
    const target = fieldRefs[focusField]?.current;

    if (target) {
      target.focus();
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [focusField, isLinking]);

  useEffect(() => {
    if (!SHOW_METADATA_SUGGESTIONS) return;
    if (recordType !== "evidence" || hasAutoSuggested) return;

    const initialInputs = initialAutoSuggestInputsRef.current;
    const descriptionLength = (recordForm.description || "").trim().length;
    const attachmentWasAdded = evidenceAttachmentCount > initialInputs.attachmentCount;
    const descriptionCrossedThreshold =
      initialInputs.descriptionLength <= AUTO_SUGGEST_DESCRIPTION_THRESHOLD &&
      descriptionLength > AUTO_SUGGEST_DESCRIPTION_THRESHOLD;

    if (!attachmentWasAdded && !descriptionCrossedThreshold) return;

    const timeout = window.setTimeout(() => {
      setHasAutoSuggested(true);
      setShowAutoSuggestedIndicator(true);
      setRecordForm((currentForm) =>
        applySafeAutoEvidenceSuggestions(currentForm, selectedCase, userEditedSuggestionFields)
      );
    }, 0);

    return () => window.clearTimeout(timeout);
  }, [
    evidenceAttachmentCount,
    hasAutoSuggested,
    recordForm.description,
    recordType,
    selectedCase,
    setRecordForm,
    userEditedSuggestionFields,
  ]);

  useEffect(() => {
    if (recordType !== "evidence") return;
    if (hasStructuredEvidenceDetails) {
      const timeout = window.setTimeout(() => setShowAdvancedEvidenceDetails(true), 0);
      return () => window.clearTimeout(timeout);
    }
  }, [hasStructuredEvidenceDetails, recordType]);

  useEffect(() => {
    if (recordType !== "incidents") return;
    if (hasStructuredIncidentDetails) {
      const timeout = window.setTimeout(() => setShowAdvancedIncidentDetails(true), 0);
      return () => window.clearTimeout(timeout);
    }
  }, [hasStructuredIncidentDetails, recordType]);

  useEffect(() => {
    if (recordType !== "evidence") return;
    if (!selectedEvidenceTemplate) return;
    if (!EVIDENCE_TEMPLATE_CONFIG[selectedEvidenceTemplate]) {
      const timeout = window.setTimeout(() => setSelectedEvidenceTemplate(""), 0);
      return () => window.clearTimeout(timeout);
    }
  }, [recordType, selectedEvidenceTemplate]);

  useEffect(() => {
    if (!supportsSequenceGroup) return;

    if (recordType === "strategy") {
      const timeout = window.setTimeout(() => {
        setSequenceGroupMode(resolvedStrategyIssue?.id || (
          safeText(recordForm.sequenceGroup).trim() || safeText(recordForm.sequenceGroupId).trim()
            ? CREATE_NEW_SEQUENCE_GROUP_OPTION
            : ""
        ));
      }, 0);
      return () => window.clearTimeout(timeout);
    }

    const currentValue = safeText(recordForm.sequenceGroup).trim();
    if (!currentValue) {
      const timeout = window.setTimeout(() => setSequenceGroupMode(""), 0);
      return () => window.clearTimeout(timeout);
    }

    if (existingSequenceGroups.includes(currentValue)) {
      const timeout = window.setTimeout(() => setSequenceGroupMode(currentValue), 0);
      return () => window.clearTimeout(timeout);
    }

    const timeout = window.setTimeout(() => setSequenceGroupMode(CREATE_NEW_SEQUENCE_GROUP_OPTION), 0);
    return () => window.clearTimeout(timeout);
  }, [existingSequenceGroups, recordForm.sequenceGroup, recordForm.sequenceGroupId, recordType, resolvedStrategyIssue, supportsSequenceGroup]);

  const renderSequenceGroupField = () => (
    <div>
      <label className="text-xs font-semibold text-neutral-600">Issue</label>
      <p className="mt-1 text-xs text-neutral-500">Assign this record to the Issue or case thread it belongs to.</p>
      <select
        value={sequenceGroupMode}
        onChange={(e) => {
          const nextValue = e.target.value;
          setSequenceGroupMode(nextValue);
          if (nextValue === "") {
            if (recordType === "strategy") {
              setRecordForm((currentForm) => ({ ...currentForm, sequenceGroupId: "", sequenceGroup: "" }));
            } else {
              updateSuggestedMetadataField("sequenceGroup", "");
            }
            return;
          }
          if (nextValue === CREATE_NEW_SEQUENCE_GROUP_OPTION) {
            if (recordType === "strategy") {
              setRecordForm((currentForm) => ({
                ...currentForm,
                sequenceGroupId: "",
                sequenceGroup: resolvedStrategyIssue ? "" : currentForm.sequenceGroup,
              }));
              return;
            }
            if (existingSequenceGroups.includes(safeText(recordForm.sequenceGroup).trim())) {
              updateSuggestedMetadataField("sequenceGroup", "");
            }
            return;
          }
          if (recordType === "strategy") {
            const issue = strategyIssueOptions.find((item) => item.id === nextValue);
            if (!issue) return;
            setUserEditedSuggestionFields((prev) => ({ ...prev, sequenceGroup: true }));
            setRecordForm((currentForm) => ({ ...currentForm, sequenceGroupId: issue.id, sequenceGroup: issue.name }));
            return;
          }
          updateSuggestedMetadataField("sequenceGroup", nextValue);
        }}
        className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
      >
        <option value="">Select an Issue or create a new one</option>
        {(recordType === "strategy" ? strategyIssueOptions : existingSequenceGroups).map((item) => (
          <option key={typeof item === "string" ? item : item.id} value={typeof item === "string" ? item : item.id}>
            {typeof item === "string" ? item : item.label}
          </option>
        ))}
        <option value={CREATE_NEW_SEQUENCE_GROUP_OPTION}>Create new Issue</option>
      </select>
      {sequenceGroupMode === CREATE_NEW_SEQUENCE_GROUP_OPTION && (
        <input
          placeholder="e.g. Heating defect, Notice and response, Payment dispute"
          value={recordForm.sequenceGroup || ""}
          onChange={(e) => {
            if (recordType === "strategy") {
              setRecordForm((currentForm) => ({ ...currentForm, sequenceGroupId: "", sequenceGroup: e.target.value }));
            } else {
              updateSuggestedMetadataField("sequenceGroup", e.target.value);
            }
          }}
          className="mt-2 w-full rounded-lg border border-neutral-300 p-2 text-sm"
        />
      )}
      {safeText(recordForm.sequenceGroup).trim() && (
        <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2">
          <span className="min-w-0 truncate text-xs text-neutral-500">
            Current Issue: {safeText(recordForm.sequenceGroup).trim()}
          </span>
          <button
            type="button"
            onClick={() => {
              setSequenceGroupMode("");
              if (recordType === "strategy") {
                setRecordForm((currentForm) => ({ ...currentForm, sequenceGroupId: "", sequenceGroup: "" }));
              } else {
                updateSuggestedMetadataField("sequenceGroup", "");
              }
            }}
            className="shrink-0 rounded-lg border border-neutral-300 bg-white px-2 py-1 text-[10px] font-bold text-neutral-700 shadow-sm hover:bg-neutral-50 transition-colors"
          >
            Clear Issue
          </button>
        </div>
      )}
    </div>
  );

  const footer = discardPromptOpen ? (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" role="alert">
      <p className="text-sm text-amber-100">Discard unsaved changes? This record has not been saved.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setDiscardPromptOpen(false)} className="proveit-record-secondary-action">Keep editing</button>
        <button type="button" onClick={closeRecordModal} className="proveit-record-danger-action">Discard changes</button>
      </div>
    </div>
  ) : (
    <>
      {recordType === "evidence" && evidenceQualityHints.length > 0 && (
        <div className="mb-3 space-y-1 text-xs text-slate-300">{evidenceQualityHints.map((hint) => <p key={hint}>• {hint}</p>)}</div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {isLinking ? (
          <>
            <button type="button" onClick={handleConfirmLinks} className="proveit-record-primary-action">Link selected ({tempSelection.length})</button>
            <button type="button" onClick={() => setIsLinking(false)} className="proveit-record-secondary-action">Back</button>
          </>
        ) : (
          <>
            <button type="button" onClick={handleSubmitRecord} className="proveit-record-primary-action">{isEdit ? "Save changes" : `Create ${typeLabel}`}</button>
            <button type="button" onClick={requestRecordClose} className="proveit-record-secondary-action">Cancel</button>
          </>
        )}
      </div>
    </>
  );

  return (
    <DialogShell
      title={isLinking ? "Link Existing Evidence" : `${isEdit ? "Edit" : "Add"} ${typeLabel}`}
      description={`Case: ${selectedCase.name}`}
      width={recordType === "strategy" ? "wide" : "standard"}
      onRequestClose={requestRecordClose}
      dismissOnBackdrop={false}
      initialFocusRef={titleInputRef}
      statusMessage={!isLinking ? focusHint : ""}
      footer={footer}
      className="proveit-record-dialog"
    >
      <div>
        <div className="mb-5">
          {!isLinking && recordType === "incidents" && <p className="mb-4 text-sm text-neutral-600">Record something that happened.</p>}
          {!isLinking && recordType === "evidence" && <p className="mb-4 text-sm text-neutral-600">Record material that supports or challenges a point.</p>}
          {!isLinking && recordType === "strategy" && <p className="mb-4 text-sm text-neutral-600">Record the considered approach, position, risks, and planned response.</p>}
        </div>
        {isLinking ? (
          <div className="space-y-3">
            <p className="text-sm text-neutral-600 mb-4">
              Select evidence items from this case to link to this incident.
            </p>
            <div className="space-y-2">
              {(() => {
                const candidates = selectedCase.evidence;

                if (candidates.length === 0) return <p className="text-sm text-neutral-500 italic py-4 text-center">No evidence available to link.</p>;

                return candidates.map(rec => {
                  if (rec.id === recordForm.id) return null;
                  const isAlreadyLinked = recordForm.linkedEvidenceIds?.includes(rec.id);
                  
                  return (
                    <label key={rec.id} className={`flex items-center justify-between gap-3 p-3 rounded-xl border transition-colors cursor-pointer ${isAlreadyLinked ? 'bg-neutral-50 border-neutral-100 opacity-60' : 'bg-white border-neutral-200 hover:border-lime-300 hover:bg-lime-50/30'}`}>
                      <div className="flex items-center gap-3 truncate">
                        <input 
                          type="checkbox"
                          checked={isAlreadyLinked || tempSelection.includes(rec.id)}
                          disabled={isAlreadyLinked}
                          onChange={() => toggleEvidenceLink(rec.id)}
                          className="h-5 w-5 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
                        />
                        <div className="truncate">
                          <span className="truncate text-sm font-medium text-neutral-800">{rec.title || "Untitled"}</span>
                          {rec._type && <span className="ml-2 text-[9px] px-1 rounded bg-neutral-100 text-neutral-400 font-bold uppercase">{rec._type}</span>}
                        </div>
                      </div>
                      <span className="text-[10px] font-bold text-neutral-400 uppercase">{rec.date || rec.eventDate}</span>
                    </label>
                  );
                });
              })()}
            </div>
          </div>
        ) : (
          <>
        {recordType === "evidence" ? (
          <div className="mb-4 space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Basic Information</h3>
              <p className="mt-1 text-sm text-neutral-600">Start with the essentials. You can add structured evidence metadata below if needed.</p>
            </div>

            {selectedEvidenceTemplate === "__disabled__" && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Evidence Template</label>
              <select
                value={selectedEvidenceTemplate}
                onChange={(e) => handleEvidenceTemplateChange(e.target.value)}
                className="w-full rounded-xl border border-neutral-300 p-3 text-sm"
              >
                <option value="">Choose a quick-start template</option>
                {EVIDENCE_TEMPLATE_OPTIONS.map((template) => (
                  <option key={template} value={template}>
                    {template}
                  </option>
                ))}
              </select>
              <p className="mt-2 text-xs text-neutral-500">Templates suggest a starting role, source type, and clearer writing prompts without locking anything in.</p>
            </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Title</label>
              <input
                ref={titleInputRef}
                placeholder="e.g. Screenshot of landlord message"
                value={recordForm.title}
                onChange={(e) => setRecordForm({ ...recordForm, title: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Attachment / Upload</label>
              {desktopPilot ? <div className="rounded-2xl border border-dashed border-neutral-300 p-4 text-sm">
                <button type="button" disabled={desktopReadOnly} onClick={handleRecordFiles} className="proveit-record-secondary-action">{desktopLive?"Select original files":"Select generated test files"}</button>
                <p className="mt-2 text-xs text-neutral-500">{desktopLive?"Files are stored intact in the encrypted workspace when you save. Cancel discards unsaved files.":"Choose only the supplied samples. Files are committed together with this record when you save; cancel to discard unsaved files."}</p>
              </div> : <label className="block cursor-pointer rounded-2xl border border-dashed border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-600">
                Upload files that support this evidence item: images, PDFs, emails, or documents.
                <input
                  type="file"
                  disabled={desktopPilot}
                  multiple
                  className="hidden"
                  onChange={handleRecordFiles}
                  accept="image/*,application/pdf,.pdf,.doc,.docx,.txt,.eml,message/rfc822"
                />
              </label>}
              {recordForm.attachments?.length > 0 && (
                <div className="mt-3 space-y-2">
                  {recordForm.attachments.map((file) => (
                    <div key={file.id} className="flex items-center justify-between gap-3 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1 truncate text-neutral-800">{file.name || file.fileName || "Untitled file"}</span>
                      <div className="flex shrink-0 gap-2">
                        {!desktopPilot && onPreviewFile && (
                          <button
                            type="button"
                            onClick={() => onPreviewFile(file)}
                            className="rounded-lg border border-lime-500 bg-white px-2 py-1 text-[10px] font-bold text-neutral-700 shadow-sm hover:bg-lime-50 transition-colors"
                          >
                            Preview
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={desktopPilot}
                          onClick={() => removeRecordAttachment(file.id)}
                          className="rounded-lg border border-red-300 bg-white px-2 py-1 text-[10px] font-bold text-red-700 shadow-sm hover:bg-red-50 transition-colors"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Evidence Type</label>
              <p className="mb-2 text-xs text-neutral-500">Classify what kind of evidence this is (file, witness, observation, etc.).</p>
              <select
                value={evidenceTypeValue}
                onChange={(e) => setRecordForm({ ...recordForm, evidenceType: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3 text-sm"
              >
                {EVIDENCE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {EVIDENCE_TYPE_LABELS[type] || type}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Date</label>
              <input
                ref={dateInputRef}
                type="date"
                value={recordForm.date}
                onChange={(e) => setRecordForm({ ...recordForm, date: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Description</label>
              <p className="mb-2 text-xs text-neutral-500">
                {activeEvidenceTemplate?.descriptionHelp || "Describe what this item is, where it came from, and what it shows in plain language."}
              </p>
              <textarea
                ref={descriptionTextareaRef}
                placeholder={activeEvidenceTemplate?.descriptionPlaceholder || "Example: Photo taken on 12 March showing the damaged bathroom ceiling after the leak. Captured the same evening after I reported it."}
                value={recordForm.description}
                onChange={(e) => setRecordForm({ ...recordForm, description: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3"
                rows={4}
              />
            </div>

            <div className="space-y-2">
              <div>
                <label className="text-xs font-semibold text-neutral-600">Linked Incidents</label>
                <p className="mt-1 text-xs text-neutral-500">Connect this evidence to the incident records it supports.</p>
              </div>
              {(selectedCase.incidents || []).length > 0 ? (
                <div className="max-h-40 space-y-2 overflow-y-auto rounded-lg border border-neutral-200 bg-neutral-50 p-2">
                  {(selectedCase.incidents || []).map((incident) => (
                    <label key={incident.id} className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-neutral-100 bg-white px-3 py-2 text-sm hover:border-lime-300 hover:bg-lime-50/40">
                      <span className="min-w-0 flex-1 truncate text-neutral-800">{incident.title || "Untitled incident"}</span>
                      {(incident.eventDate || incident.date) && (
                        <span className="shrink-0 text-[10px] font-bold uppercase text-neutral-400">{incident.eventDate || incident.date}</span>
                      )}
                      <input
                        type="checkbox"
                        checked={linkedEvidenceIncidentIds.includes(incident.id)}
                        onChange={() => toggleLinkedEvidenceIncident(incident.id)}
                        className="h-4 w-4 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
                      />
                    </label>
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-500 italic">
                  No incidents available to link yet.
                </p>
              )}
            </div>
          </div>
        ) : recordType === "incidents" ? (
          <div className="mb-4 space-y-4 rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm">
            <div>
              <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Basic Information</h3>
              <p className="mt-1 text-sm text-neutral-600">Capture the event first. Add linking and relationship details below if needed.</p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Title</label>
              <p className="mb-2 text-xs text-neutral-500">Use a short event name that is easy to scan later.</p>
              <input
                ref={titleInputRef}
                placeholder="Example: Leak reported to landlord"
                value={recordForm.title}
                onChange={(e) => setRecordForm({ ...recordForm, title: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Date</label>
              <input
                ref={dateInputRef}
                type="date"
                value={recordForm.date}
                onChange={(e) => setRecordForm({ ...recordForm, date: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Description</label>
              <p className="mb-2 text-xs text-neutral-500">
                Explain what happened, who was involved, and why this incident matters to the case.
              </p>
              <textarea
                ref={descriptionTextareaRef}
                placeholder="Example: On 12 March I called the landlord about the bathroom leak. He said he would send someone, but no repair was arranged that week."
                value={recordForm.description}
                onChange={(e) => setRecordForm({ ...recordForm, description: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3"
                rows={4}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-neutral-600">Notes</label>
              <p className="mb-2 text-xs text-neutral-500">
                Add extra context, uncertainty, follow-up, or limitations here, not the main incident description.
              </p>
              <textarea
                placeholder="Example: Time is approximate because I only noted it later that evening."
                value={recordForm.notes}
                onChange={(e) => setRecordForm({ ...recordForm, notes: e.target.value })}
                className="w-full rounded-xl border border-neutral-300 p-3"
                rows={3}
              />
            </div>
          </div>
        ) : recordType === "strategy" ? (
          <StrategyEditorSection
            recordForm={recordForm}
            setRecordForm={setRecordForm}
            caseParties={caseParties}
            caseGoals={selectedCase.goals || []}
            titleInputRef={titleInputRef}
            dateInputRef={dateInputRef}
            descriptionTextareaRef={descriptionTextareaRef}
            sequenceGroupField={desktopLive ? <p className="text-xs text-neutral-500">Issue: {resolvedStrategyIssue ? getIssueDisplayLabel(resolvedStrategyIssue) : recordForm.sequenceGroup || "None"} (read only)</p> : renderSequenceGroupField()}
          />
        ) : (
          <>
            <input
              ref={titleInputRef}
              placeholder="Title"
              value={recordForm.title}
              onChange={(e) => setRecordForm({ ...recordForm, title: e.target.value })}
              className="mb-3 w-full rounded-xl border border-neutral-300 p-3"
            />
            <input
              ref={dateInputRef}
              type="date"
              value={recordForm.date}
              onChange={(e) => setRecordForm({ ...recordForm, date: e.target.value })}
              className="mb-3 w-full rounded-xl border border-neutral-300 p-3"
            />
            <textarea
              ref={descriptionTextareaRef}
              placeholder="Description"
              value={recordForm.description}
              onChange={(e) => setRecordForm({ ...recordForm, description: e.target.value })}
              className="mb-3 w-full rounded-xl border border-neutral-300 p-3"
              rows={4}
            />
          </>
        )}
        {recordType !== "evidence" && recordType !== "incidents" && recordType !== "strategy" && (
          <textarea
            placeholder="Notes"
            value={recordForm.notes}
            onChange={(e) => setRecordForm({ ...recordForm, notes: e.target.value })}
            className="mb-3 w-full rounded-xl border border-neutral-300 p-3"
            rows={3}
          />
        )}

        {recordType === "evidence" && (
          <div className="mb-4 space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
            {SHOW_METADATA_SUGGESTIONS && (
            <div className="rounded-2xl border border-lime-100 bg-lime-50/60 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-lime-800">Suggest Metadata</h3>
                  <p className="mt-1 text-sm text-lime-900">
                    Get help filling in the structured fields based on the title, description, attachments, and linked incidents.
                  </p>
                </div>
                <button
                  onClick={handleSuggestEvidenceMetadata}
                  disabled={!canApplyEvidenceSuggestion}
                  className="shrink-0 rounded-lg border border-lime-500 bg-white px-3 py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 disabled:shadow-none transition-colors"
                >
                  {canApplyEvidenceSuggestion ? "Apply Suggestion" : "No Suggestion Yet"}
                </button>
              </div>
              <div className="mt-3 rounded-xl border border-white/80 bg-white/80 p-3 text-xs text-neutral-700">
                {canApplyEvidenceSuggestion ? (
                  <>
                    <p className="font-medium text-neutral-900">Ready to apply:</p>
                    <p className="mt-1">
                      {meaningfulSuggestionFields.map((field) => {
                        if (field === "evidenceRole") return "evidence role";
                        if (field === "functionSummary") return "function summary";
                        if (field === "sequenceGroup") return "Issue";
                        return field;
                      }).join(", ")}.
                    </p>
                  </>
                ) : (
                  <p>
                    Add a clearer description, upload a file, or link an incident to get stronger metadata suggestions.
                  </p>
                )}
                {showAutoSuggestedIndicator && (
                  <p className="mt-2 font-medium text-lime-700">Metadata was auto-suggested from the information entered so far.</p>
                )}
              </div>
            </div>
            )}

            <div className="rounded-2xl border border-neutral-200 bg-white">
              <button
                type="button"
                onClick={() => setShowAdvancedEvidenceDetails((prev) => !prev)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Structured Metadata</h3>
                  <p className="mt-1 text-sm text-neutral-600">
                    Optional fields that help classify, link, and explain how this evidence supports the case.
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-neutral-500">
                  {showAdvancedEvidenceDetails ? "Open" : "Collapsed"}
                </span>
              </button>

              {showAdvancedEvidenceDetails && (
                <div className="space-y-4 border-t border-neutral-200 px-4 py-4">
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-semibold text-neutral-600">Importance</label>
                <select 
                  value={recordForm.importance} 
                  onChange={(e) => updateSuggestedMetadataField("importance", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-xs"
                >
                  <option value="unreviewed">Unreviewed</option>
                  <option value="critical">Critical</option>
                  <option value="strong">Strong</option>
                  <option value="supporting">Supporting</option>
                  <option value="weak">Weak</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-neutral-600">Relevance</label>
                <select 
                  value={recordForm.relevance} 
                  onChange={(e) => updateSuggestedMetadataField("relevance", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-xs"
                >
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-neutral-600">Status</label>
                <select 
                  value={recordForm.status} 
                  onChange={(e) => setRecordForm({...recordForm, status: e.target.value})}
                  className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-xs"
                >
                  <option value="needs_review">Needs Review</option>
                  <option value="verified">Verified</option>
                  <option value="incomplete">Incomplete</option>
                </select>
              </div>
            </div>

            <label className="flex items-start gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
              <input
                type="checkbox"
                checked={!!recordForm.isMilestone}
                onChange={(e) => setRecordForm({ ...recordForm, isMilestone: e.target.checked })}
                className="mt-0.5 h-4 w-4 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
              />
              <div>
                <div className="text-sm font-medium text-neutral-900">Milestone</div>
                <div className="mt-1 text-xs text-neutral-500">
                  Marks this evidence as a major anchor point in the case.
                </div>
              </div>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="text-xs font-semibold text-neutral-600">Evidence Role</label>
                <p className="mt-1 text-xs text-neutral-500">Classify what kind of evidence this is so the case stays organized and easier to review.</p>
                <select
                  value={recordForm.evidenceRole || "OTHER"}
                  onChange={(e) => updateSuggestedMetadataField("evidenceRole", e.target.value)}
                  className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
                >
                  {EVIDENCE_ROLES.map((role) => (
                    <option key={role} value={role}>
                      {EVIDENCE_ROLE_LABELS[role] || role}
                    </option>
                  ))}
                </select>
              </div>
              {renderSequenceGroupField()}
            </div>

            <div>
              <label className="text-xs font-semibold text-neutral-600">Function Summary</label>
              <p className="mt-1 text-xs text-neutral-500">{activeEvidenceTemplate?.functionSummaryHelp || "Say what this evidence helps prove, confirm, or support."}</p>
              <textarea
                placeholder={activeEvidenceTemplate?.functionSummaryPlaceholder || "Example: Helps prove the landlord was notified about the leak on 12 March and acknowledged the issue."}
                value={recordForm.functionSummary || ""}
                onChange={(e) => updateSuggestedMetadataField("functionSummary", e.target.value)}
                className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
                rows={2}
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-neutral-600">Review Note</label>
              <p className="mt-1 text-xs text-neutral-500">For internal quality checks or follow-up notes about this evidence item, not the main description.</p>
              <textarea 
                placeholder="Internal assessment notes..."
                value={recordForm.reviewNotes}
                onChange={(e) => setRecordForm({...recordForm, reviewNotes: e.target.value})}
                className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
                rows={2}
              />
            </div>
                </div>
              )}
            </div>
          </div>
        )}

        {recordType === "evidence" && showAdvancedEvidenceDetails && (
          <div className="mb-4 space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
            <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Evidence Availability</h3>
            
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-xs font-semibold text-neutral-600">Source Type</label>
                <select 
                  value={recordForm.sourceType} 
                  onChange={(e) => setRecordForm({...recordForm, sourceType: e.target.value})}
                  className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
                >
                  <option value="physical">Physical</option>
                  <option value="digital">Digital</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-semibold text-neutral-600">Captured At</label>
                <input 
                  type="date" 
                  value={recordForm.capturedAt} 
                  onChange={(e) => setRecordForm({...recordForm, capturedAt: e.target.value})}
                  className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
                />
              </div>
            </div>

            <div className="space-y-3 border-t border-neutral-200 pt-3">
              <div className="flex items-center gap-2">
                <input 
                  type="checkbox" 
                  id="hasOriginal"
                  checked={recordForm.availability?.physical?.hasOriginal}
                  onChange={(e) => setRecordForm({
                    ...recordForm, 
                    availability: {
                      ...(recordForm.availability || {}), 
                      physical: { ...(recordForm.availability?.physical || {}), hasOriginal: e.target.checked }
                    }
                  })}
                />
                <label htmlFor="hasOriginal" className="text-sm font-medium">Physical original available</label>
              </div>
              {recordForm.availability?.physical?.hasOriginal && (
                <div className="ml-6 space-y-2">
                  <input 
                    placeholder="Physical Location (Cabinet A, Box 2...)" 
                    value={recordForm.availability.physical.location}
                    onChange={(e) => setRecordForm({
                      ...recordForm,
                      availability: { 
                        ...(recordForm.availability || {}), 
                        physical: { ...(recordForm.availability?.physical || {}), location: e.target.value }
                      }
                    })}
                    className="w-full rounded-lg border border-neutral-300 p-2 text-sm"
                  />
                  <textarea 
                    placeholder="Physical notes..." 
                    value={recordForm.availability.physical.notes}
                    onChange={(e) => setRecordForm({
                      ...recordForm,
                      availability: { 
                        ...(recordForm.availability || {}), 
                        physical: { ...(recordForm.availability?.physical || {}), notes: e.target.value }
                      }
                    })}
                    className="w-full rounded-lg border border-neutral-300 p-2 text-sm"
                    rows={1}
                  />
                </div>
              )}
            </div>

            <div className="rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-700">
              <span className="font-medium text-neutral-900">Digital copy:</span>{" "}
              {(recordForm.attachments || []).length > 0 ? "Yes" : "No"}
            </div>
          </div>
        )}

        {recordType === "evidence" && (
          <section className="mb-4 space-y-3 rounded-2xl border border-neutral-200 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Evidence Locations</h3>
                <p className="mt-1 text-sm text-neutral-600">Reference where supporting material can be retrieved. These references are advisory; ProveIt does not open or verify them.</p>
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => addEvidenceLocation("external_digital")} className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50">Add External</button>
                <button type="button" onClick={() => addEvidenceLocation("physical")} className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-neutral-50">Add Physical</button>
              </div>
            </div>
            {(Array.isArray(recordForm.locations) ? recordForm.locations : []).map((location, index) => (
              <div key={`${location.type || "location"}-${index}`} className="space-y-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-neutral-600">{location.type === "physical" ? "Physical" : "External digital"}</span>
                  <button type="button" onClick={() => removeEvidenceLocation(index)} className="text-xs font-semibold text-red-700 hover:text-red-800">Remove</button>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-semibold text-neutral-600">Label</label>
                    <input value={location.label || ""} onChange={(e) => updateEvidenceLocation(index, { label: e.target.value })} className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm" placeholder={location.type === "physical" ? "Blue Binder — Financial Records" : "Bank statement folder"} />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-neutral-600">{location.type === "physical" ? "Physical location / reference" : "File or folder reference"}</label>
                    <input value={location.reference || ""} onChange={(e) => updateEvidenceLocation(index, { reference: e.target.value })} className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm" placeholder={location.type === "physical" ? "Box 3 — Shelf 2" : "C:\\Evidence\\Bank Statements"} />
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-semibold text-neutral-600">Coverage</label>
                    <input value={location.coverage || ""} onChange={(e) => updateEvidenceLocation(index, { coverage: e.target.value })} className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm" placeholder="Jan 2024 – Sep 2026" />
                  </div>
                  {location.type === "physical" && (
                    <div>
                      <label className="text-xs font-semibold text-neutral-600">Material</label>
                      <select value={location.physicalState || ""} onChange={(e) => updateEvidenceLocation(index, { physicalState: e.target.value })} className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm">
                        <option value="">Not specified</option>
                        <option value="original">Original</option>
                        <option value="copy">Copy</option>
                      </select>
                    </div>
                  )}
                </div>
                <div>
                  <label className="text-xs font-semibold text-neutral-600">Notes</label>
                  <textarea value={location.notes || ""} onChange={(e) => updateEvidenceLocation(index, { notes: e.target.value })} className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm" rows={2} />
                </div>
              </div>
            ))}
          </section>
        )}

        {recordType === "incidents" ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-neutral-200 bg-white">
              <button
                type="button"
                onClick={() => setShowAdvancedIncidentDetails((prev) => !prev)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Structured Metadata</h3>
                  <p className="mt-1 text-sm text-neutral-600">
                    Optional fields and links that help connect this incident to the wider case timeline.
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-neutral-500">
                  {showAdvancedIncidentDetails ? "Open" : "Collapsed"}
                </span>
              </button>

              {showAdvancedIncidentDetails && (
                <div className="space-y-4 border-t border-neutral-200 px-4 py-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="text-xs font-semibold text-neutral-600">Status</label>
                      <p className="mt-1 text-xs text-neutral-500">Track whether this incident is still active or has been archived.</p>
                      <select
                        value={recordForm.status}
                        onChange={(e) => setRecordForm({ ...recordForm, status: e.target.value })}
                        className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
                      >
                        <option value="open">Open</option>
                        <option value="archived">Archived</option>
                      </select>
                    </div>
                    <label className="flex items-start gap-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3">
                      <input
                        type="checkbox"
                        checked={!!recordForm.isMilestone}
                        onChange={(e) => setRecordForm({ ...recordForm, isMilestone: e.target.checked })}
                        className="mt-0.5 h-4 w-4 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
                      />
                      <div>
                        <div className="text-sm font-medium text-neutral-900">Milestone</div>
                        <div className="mt-1 text-xs text-neutral-500">
                          Marks this incident as a major turning point in the case.
                        </div>
                      </div>
                    </label>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-neutral-600">Evidence Status</label>
                    <p className="mt-1 text-xs text-neutral-500">Use this to classify how strong the incident support is when direct evidence is missing or partial.</p>
                    <select
                      value={recordForm.evidenceStatus || "needs_evidence"}
                      onChange={(e) => setRecordForm({ ...recordForm, evidenceStatus: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-neutral-300 p-2 text-sm"
                    >
                      {INCIDENT_EVIDENCE_STATUS_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                    {renderSequenceGroupField()}
                  </div>

                  <div className="space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <h4 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Incident Relationships</h4>
                        <p className="mt-1 text-sm text-neutral-600">Connect this incident to upstream causes, downstream outcomes, or related events.</p>
                      </div>
                      <button
                        onClick={addIncidentLinkRef}
                        disabled={incidentLinkRefs.length >= incidentOptions.length}
                        className="rounded-xl border border-lime-500 bg-white px-3 py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 disabled:shadow-none transition-colors"
                      >
                        + Add Link
                      </button>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="rounded-xl border border-neutral-200 bg-white p-3">
                        <div className="text-xs font-semibold text-neutral-700">Caused by</div>
                        <p className="mt-1 text-xs text-neutral-500">Upstream incidents that led into this one.</p>
                      </div>
                      <div className="rounded-xl border border-neutral-200 bg-white p-3">
                        <div className="text-xs font-semibold text-neutral-700">Outcomes</div>
                        <p className="mt-1 text-xs text-neutral-500">Incidents that followed from this one.</p>
                      </div>
                      <div className="rounded-xl border border-neutral-200 bg-white p-3">
                        <div className="text-xs font-semibold text-neutral-700">Related</div>
                        <p className="mt-1 text-xs text-neutral-500">Connected incidents without claiming causation.</p>
                      </div>
                    </div>

                    {incidentLinkRefs.length > 0 ? (
                      <div className="space-y-2">
                        {incidentLinkRefs.map((ref, index) => {
                          const options = getIncidentOptionsForLinkRow(index);
                          return (
                            <div key={`${ref.incidentId || "incident"}-${index}`} className="grid gap-2 rounded-xl border border-neutral-200 bg-white p-3 sm:grid-cols-[1fr_auto_auto]">
                              <select
                                value={ref.incidentId || ""}
                                onChange={(e) => updateIncidentLinkRef(index, { incidentId: e.target.value })}
                                className="w-full rounded-lg border border-neutral-300 p-2 text-sm"
                              >
                                {options.map((incident) => (
                                  <option key={incident.id} value={incident.id}>
                                    {incident.title || "Untitled incident"}
                                  </option>
                                ))}
                              </select>
                              <select
                                value={ref.type || "RELATED_TO"}
                                onChange={(e) => updateIncidentLinkRef(index, { type: e.target.value })}
                                className="rounded-lg border border-neutral-300 p-2 text-sm"
                              >
                                {INCIDENT_LINK_TYPES.map((type) => (
                                  <option key={type} value={type}>
                                    {type === "CAUSES" ? "This led to selected incident" : "Related"}
                                  </option>
                                ))}
                              </select>
                              <button
                                onClick={() => removeIncidentLinkRef(index)}
                                className="rounded-lg border border-red-300 bg-white px-3 py-2 text-xs font-bold text-red-700 shadow-sm hover:bg-red-50 transition-colors"
                              >
                                Remove
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-neutral-500 italic">No incident relationships linked yet.</p>
                    )}
                  </div>

                  <div className="space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                    <div>
                      <h4 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Linked Evidence</h4>
                      <p className="mt-1 text-sm text-neutral-600">Attach supporting evidence items that document or corroborate this incident.</p>
                    </div>
                    {recordForm.linkedEvidenceIds && recordForm.linkedEvidenceIds.length > 0 ? (
                      <div className="space-y-2">
                        {recordForm.linkedEvidenceIds.map((evidenceId) => {
                          const evidenceItem = selectedCase.evidence.find(e => e.id === evidenceId);
                          if (!evidenceItem) return null;
                          return (
                            <div key={evidenceId} className="rounded-xl border border-neutral-200 bg-white p-3">
                              <div className="mb-1 flex items-center justify-between gap-2">
                                <span className="truncate font-semibold text-neutral-800">{evidenceItem.title || "Untitled Evidence"}</span>
                                <div className="flex flex-wrap gap-1">
                                  <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                                    evidenceItem.importance === 'critical' ? 'bg-red-50 border-red-200 text-red-700' :
                                    evidenceItem.importance === 'strong' ? 'bg-amber-50 border-amber-200 text-amber-700' :
                                    'bg-neutral-100 border-neutral-200 text-neutral-500'
                                  }`}>
                                    {evidenceItem.importance?.toUpperCase()}
                                  </span>
                                  <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                                    evidenceItem.status === 'verified' ? 'bg-lime-50 border-lime-200 text-lime-700' :
                                    evidenceItem.status === 'incomplete' ? 'bg-red-50 border-red-200 text-red-700' :
                                    'bg-neutral-100 border-neutral-200 text-neutral-500'
                                  }`}>
                                    {evidenceItem.status?.replace('_', ' ').toUpperCase()}
                                  </span>
                                </div>
                              </div>
                              <div className="flex items-center justify-between text-xs text-neutral-500">
                                <span>
                                  {evidenceItem.attachments?.[0]?.mimeType?.startsWith('image/') && 'Image'}
                                  {evidenceItem.attachments?.[0]?.mimeType === 'application/pdf' && 'PDF'}
                                  {evidenceItem.attachments?.[0] && !evidenceItem.attachments?.[0]?.mimeType?.startsWith('image/') && evidenceItem.attachments?.[0]?.mimeType !== 'application/pdf' && 'File'}
                                  {!evidenceItem.attachments?.[0] && 'No Digital File'}
                                </span>
                                <div className="flex gap-2">
                                  {evidenceItem.attachments?.[0] && onPreviewFile && (
                                    <button
                                      onClick={() => onPreviewFile(evidenceItem.attachments[0])}
                                      className="rounded-lg border border-neutral-300 bg-white px-2 py-1 text-[10px] font-bold text-neutral-700 shadow-sm hover:bg-neutral-50 transition-colors"
                                    >
                                      Preview
                                    </button>
                                  )}
                                  {openEditRecordModal && (
                                    <button
                                      onClick={() => openEditRecordModal("evidence", evidenceItem)}
                                      className="rounded-lg border border-lime-500 bg-white px-2 py-1 text-[10px] font-bold text-neutral-700 shadow-sm hover:bg-lime-50 transition-colors"
                                    >
                                      Open
                                    </button>
                                  )}
                                  <button
                                    onClick={() => unlinkEvidenceFromIncidentForm(evidenceItem.id)}
                                    className="rounded-lg border border-red-300 bg-white px-2 py-1 text-[10px] font-bold text-red-700 shadow-sm hover:bg-red-50 transition-colors"
                                  >
                                    Unlink
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-neutral-500 italic">No evidence linked yet.</p>
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <button onClick={() => setIsLinking(true)} className="rounded-xl border border-lime-500 bg-white py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">
                        Link Existing Evidence
                      </button>
                      <button onClick={() => onCreateEvidenceFromIncident(recordForm)} className="rounded-xl border border-lime-500 bg-white py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors">
                        + Create New
                      </button>
                    </div>
                  </div>

                  <div className="space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                    <div>
                      <h4 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Linked Tracking Records</h4>
                      <p className="mt-1 text-sm text-neutral-600">Connect this incident to records, documents, or payments when they help explain context or impact.</p>
                    </div>

                    {linkedTrackingRecords.length > 0 ? (
                      <div className="space-y-2">
                        {linkedTrackingRecords.map((record) => (
                          <div key={record.id} className="rounded-xl border border-neutral-200 bg-white p-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="truncate font-semibold text-neutral-800">{record.title || "Untitled Record"}</span>
                                  <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-blue-700">
                                    {getTrackingRecordTypeLabel(record)}
                                  </span>
                                </div>
                                {getTrackingRecordSummary(record) && (
                                  <p className="mt-1 line-clamp-2 text-xs text-neutral-600">
                                    {getTrackingRecordSummary(record)}
                                  </p>
                                )}
                              </div>
                              <div className="flex shrink-0 flex-wrap justify-end gap-2">
                                {openDocumentModal && (
                                  <button
                                    onClick={() => openDocumentModal(record, record.id, "record")}
                                    className="rounded-lg border border-lime-500 bg-white px-2 py-1 text-[10px] font-bold text-neutral-700 shadow-sm hover:bg-lime-50 transition-colors"
                                  >
                                    Open
                                  </button>
                                )}
                                <button
                                  onClick={() => unlinkRecordFromIncidentForm(record.id)}
                                  className="rounded-lg border border-red-300 bg-white px-2 py-1 text-[10px] font-bold text-red-700 shadow-sm hover:bg-red-50 transition-colors"
                                >
                                  Unlink
                                </button>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-neutral-500 italic">No records linked yet.</p>
                    )}

                    <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                      <select
                        value={selectedLinkedRecordId}
                        onChange={(e) => setSelectedLinkedRecordId(e.target.value)}
                        className="rounded-lg border border-neutral-300 bg-white p-2 text-sm"
                      >
                        <option value="">Select record to link</option>
                        {availableTrackingRecords.map((record) => (
                          <option key={record.id} value={record.id}>
                            {record.title || "Untitled Record"}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={linkSelectedRecordToIncident}
                        disabled={!selectedLinkedRecordId}
                        className="rounded-xl border border-lime-500 bg-white px-3 py-2 text-xs font-medium text-neutral-800 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 disabled:cursor-not-allowed disabled:border-neutral-200 disabled:bg-neutral-100 disabled:text-neutral-400 disabled:shadow-none transition-colors"
                      >
                        Link Record
                      </button>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4 text-xs text-neutral-500 italic">
                    Files are stored in Evidence items and linked to incidents.
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {recordType === "strategy" && (
              <div className="mb-4 space-y-4 rounded-2xl border border-neutral-200 bg-neutral-50 p-4">
                <div>
                  <h4 className="text-sm font-bold uppercase tracking-wider text-neutral-500">Linked Case Items</h4>
                  <p className="mt-1 text-sm text-neutral-600">Connect this strategy to incidents, evidence, documents, or tracking records.</p>
                  <div className="mt-3 max-h-52 space-y-2 overflow-y-auto rounded-xl border border-neutral-200 bg-white p-2">
                    {strategyLinkableItems.length > 0 ? (
                      strategyLinkableItems.map((record) => (
                        <label key={record.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-transparent p-2 transition-colors hover:border-neutral-200 hover:bg-neutral-50">
                          <input
                            type="checkbox"
                            checked={linkedIncidentRecordIds.includes(record.id)}
                            onChange={() => toggleStrategyLinkedRecord(record.id)}
                            className="mt-0.5 h-4 w-4 rounded border-neutral-300 text-lime-600 focus:ring-lime-500"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium text-neutral-800">{record.title || record.label || "Untitled Record"}</span>
                              <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-neutral-500">{record._linkLabel}</span>
                            </div>
                            {(record.eventDate || record.date || record.documentDate) && (
                              <div className="mt-0.5 text-[10px] text-neutral-500">{record.eventDate || record.date || record.documentDate}</div>
                            )}
                          </div>
                        </label>
                      ))
                    ) : (
                      <p className="py-2 text-center text-xs italic text-neutral-500">No case items available to link.</p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {recordType !== "evidence" && (
              <>
                {desktopPilot ? <div className="mb-3 rounded-2xl border border-dashed border-neutral-300 p-4 text-sm">
                  <button type="button" disabled={desktopReadOnly} onClick={handleRecordFiles} className="proveit-record-secondary-action">{desktopLive?"Select original files":"Select generated test files"}</button>
                  <p className="mt-2 text-xs text-neutral-500">{desktopLive?"Save commits the original files and record together; cancel discards unsaved files.":"Choose supplied samples. Save commits files and the record together; cancel to discard unsaved files."}</p>
                </div> : <label className="mb-3 block cursor-pointer rounded-2xl border border-dashed border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-600">
                  Upload attachments (images, PDFs, documents)
                  <input
                    type="file"
                  disabled={desktopPilot}
                    multiple
                    className="hidden"
                    onChange={handleRecordFiles}
                    accept="image/*,application/pdf,.pdf,.doc,.docx,.txt,.eml,message/rfc822"
                  />
                </label>}

                {recordForm.attachments.length > 0 && (
                  <div className="mb-4 space-y-2">
                    {recordForm.attachments.map((file) => (
                      <div key={file.id} className="flex items-center justify-between rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm">
                        <span className="truncate pr-3">{file.name}</span>
                        <button
                          type="button"
                          disabled={desktopPilot}
                          onClick={() => removeRecordAttachment(file.id)}
                          className="rounded-lg border border-lime-500 bg-white px-2 py-1 text-xs text-neutral-700 shadow-[0_2px_4px_rgba(60,60,60,0.2)] hover:bg-lime-400/30 transition-colors"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </>
        )}
        {recordType === "evidence" && (
          <LinkedPartiesSelector
            parties={caseParties}
            linkedPartyIds={recordForm.linkedPartyIds}
            onChange={(linkedPartyIds) => setRecordForm((prev) => ({ ...prev, linkedPartyIds }))}
          />
        )}
        {recordType === "incidents" && (
          <LinkedPartiesSelector
            parties={caseParties}
            linkedPartyIds={recordForm.linkedPartyIds}
            onChange={(linkedPartyIds) => setRecordForm((prev) => ({ ...prev, linkedPartyIds }))}
          />
        )}
        </>
        )}
      </div>
    </DialogShell>
  );
}
