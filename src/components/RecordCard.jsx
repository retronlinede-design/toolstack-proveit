import { desktopPilot, desktopLive, desktopReadOnly } from "../platform/runtime.js";
import EvidenceRecordCard from "./EvidenceRecordCard.jsx";
import IncidentRecordCard from "./IncidentRecordCard.jsx";
import StrategyRecordCard from "./StrategyRecordCard.jsx";

export default function RecordCard({
  item,
  recordType,
  selectedCase,
  imageCache,
  onPreviewFile,
  openEditRecordModal,
  onConvertRecord,
  onArchiveStrategy,
  deleteRecord,
  openLinkedRecord,
  showTypeBadge = false,
  isTimeline = false,
  isMilestone = false,
  isActionItem = false,
}) {
  const sharedProps = { item, selectedCase, imageCache, onPreviewFile, openEditRecordModal, onConvertRecord, onArchiveStrategy, deleteRecord, openLinkedRecord };

  if (recordType === "strategy") return <StrategyRecordCard {...sharedProps} preserveStrategy={desktopLive || desktopReadOnly} />;
  if (recordType === "incidents") return <IncidentRecordCard {...sharedProps} readOnly={desktopPilot} showTypeBadge={showTypeBadge} isTimeline={isTimeline} isMilestone={isMilestone} isActionItem={isActionItem} />;
  if (recordType === "evidence") return <EvidenceRecordCard {...sharedProps} readOnly={desktopPilot} attachmentStorageLabel={desktopPilot ? "encrypted desktop" : "IndexedDB"} showTypeBadge={showTypeBadge} isMilestone={isMilestone} isActionItem={isActionItem} />;
  return null;
}
