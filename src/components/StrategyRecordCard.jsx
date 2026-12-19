import { useState } from "react";
import { CalendarDays, Clock3, Paperclip, Tags } from "lucide-react";

import { getIssueDisplayLabel, resolveCaseIssue } from "../domain/issueDomain.js";
import { getRecordDisplayMeta } from "../domain/linkingResolvers.js";
import AttachmentPreview from "./AttachmentPreview";
import { resolveStrategyOwner } from "./caseDetail/strategyWorkspaceHelpers.js";
import RecordActions from "./shared/RecordActions.jsx";
import RecordBadge from "./shared/RecordBadge.jsx";
import RecordMetadataRow from "./shared/RecordMetadataRow.jsx";
import RecordLinksRow from "./shared/RecordLinksRow.jsx";
import RecordCardShell from "./shared/RecordCardShell.jsx";

function getPriorityBadgeVariant(priority) {
  switch (priority) {
    case "critical": return "priority-critical";
    case "high": return "priority-high";
    case "medium": return "priority-medium";
    default: return "priority-low";
  }
}

function getStrategyStatusBadgeVariant(status) {
  if (["open", "active", "completed", "approved"].includes(status)) return "status-positive";
  if (["pending", "planned", "in_review", "needs_review"].includes(status)) return "status-warning";
  if (["blocked", "rejected", "failed"].includes(status)) return "status-critical";
  return "status-neutral";
}

function getDecisionStatusBadgeVariant(status) {
  if (["approved", "accepted", "decided", "completed"].includes(status)) return "status-positive";
  if (["proposed", "pending", "under_review", "provisional"].includes(status)) return "status-warning";
  if (["rejected", "blocked"].includes(status)) return "status-critical";
  return "status-neutral";
}

function formatStatus(value) {
  return typeof value === "string" && value.trim()
    ? value.trim().replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase())
    : "";
}

function formatTimestamp(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

function getLinkedRecords(item, selectedCase) {
  const linkedIds = new Set([
    ...(Array.isArray(item?.linkedRecordIds) ? item.linkedRecordIds : []),
    ...(Array.isArray(item?.linkedIncidentIds) ? item.linkedIncidentIds : []),
    ...(Array.isArray(item?.linkedEvidenceIds) ? item.linkedEvidenceIds : []),
  ]);

  return [...linkedIds]
    .map((id) => getRecordDisplayMeta(selectedCase, id))
    .filter(Boolean);
}

function getStringItems(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.trim()) : [];
}

function hasText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function StrategyList({ title, items, tone = "neutral" }) {
  const values = getStringItems(items);
  if (values.length === 0) return null;
  const tones = {
    next: "border-lime-200 bg-lime-50/60 text-lime-800",
    risk: "border-amber-200 bg-amber-50/70 text-amber-900",
    neutral: "border-neutral-200 bg-neutral-50 text-neutral-700",
  };

  return (
    <details className={`rounded-xl border p-3 ${tones[tone] || tones.neutral}`} open={values.length <= 2}>
      <summary className="cursor-pointer text-xs font-bold uppercase tracking-wider">{title} ({values.length})</summary>
      <ul className="mt-2 space-y-1.5 border-t border-current/10 pt-2 text-sm leading-5">
        {values.slice(0, 5).map((value, index) => <li key={`${title}-${index}`} className="break-words">• {value}</li>)}
        {values.length > 5 && <li className="text-xs font-semibold opacity-70">+{values.length - 5} more</li>}
      </ul>
    </details>
  );
}

export default function StrategyRecordCard({
  item,
  selectedCase,
  imageCache,
  onPreviewFile,
  openEditRecordModal,
  onConvertRecord,
  onArchiveStrategy,
  deleteRecord,
  openLinkedRecord,
  preserveStrategy = false,
}) {
  const [expanded, setExpanded] = useState(false);
  const linkedRecords = getLinkedRecords(item, selectedCase);
  const linkedReferenceCount = new Set([
    ...(Array.isArray(item?.linkedRecordIds) ? item.linkedRecordIds : []),
    ...(Array.isArray(item?.linkedIncidentIds) ? item.linkedIncidentIds : []),
    ...(Array.isArray(item?.linkedEvidenceIds) ? item.linkedEvidenceIds : []),
  ]).size;
  const missingLinkedRecordCount = linkedReferenceCount - linkedRecords.length;
  const linkedCounts = linkedRecords.reduce((counts, record) => {
    if (record.recordType === "incident") counts.incidents += 1;
    if (record.recordType === "evidence") counts.evidence += 1;
    if (record.recordType === "document") counts.documents += 1;
    if (record.recordType === "ledger") counts.ledger += 1;
    return counts;
  }, { incidents: 0, evidence: 0, documents: 0, ledger: 0 });
  const countBadges = [
    ["Incidents", linkedCounts.incidents],
    ["Evidence", linkedCounts.evidence],
    ["Documents", linkedCounts.documents],
    ["Ledger", linkedCounts.ledger],
  ].filter(([, count]) => count > 0);
  const status = formatStatus(item?.status);
  const eventDate = item?.eventDate || item?.date || "";
  const issue = resolveCaseIssue(selectedCase, { issueId: item?.sequenceGroupId, issueName: item?.sequenceGroup });
  const sequenceGroup = issue ? getIssueDisplayLabel(issue) : typeof item?.sequenceGroup === "string" ? item.sequenceGroup.trim() : "";
  const goals = Array.isArray(selectedCase?.goals) ? selectedCase.goals : [];
  const goalTitles = (Array.isArray(item?.goalIds) ? item.goalIds : []).map((goalId) => goals.find((goal) => goal.id === goalId)?.title).filter(Boolean);
  const updatedAt = formatTimestamp(item?.updatedAt);
  const attachmentCount = Array.isArray(item?.attachments) ? item.attachments.length : 0;
  const strategyType = formatStatus(item?.strategyType);
  const priority = formatStatus(item?.priority);
  const decisionStatus = formatStatus(item?.decisionStatus);
  const owner = resolveStrategyOwner(item, selectedCase?.parties || []);
  const reviewDate = typeof item?.reviewDate === "string" ? item.reviewDate.trim() : "";
  const hasObjective = hasText(item?.objective);
  const hasDesiredOutcome = hasText(item?.desiredOutcome);
  const hasRationale = hasText(item?.rationale);
  const hasRisks = hasText(item?.risks);
  const canArchive = item?.status === "open";

  return (
    <RecordCardShell
      id={`record-${item.id}`}
      title={item?.title || "Untitled Strategy"}
      subtitle={item?.objective || item?.desiredOutcome || item?.description || "No objective or desired outcome recorded."}
      expanded={expanded}
      className="case-file-strategy-record"
      badges={<>
              {strategyType && <RecordBadge variant="type" className="uppercase tracking-wider">{strategyType}</RecordBadge>}
              {priority && <RecordBadge variant={getPriorityBadgeVariant(item.priority)} className="uppercase tracking-wider">{priority} priority</RecordBadge>}
              {status && (
                <RecordBadge variant={getStrategyStatusBadgeVariant(item.status)} className="uppercase tracking-wider">
                  {status}
                </RecordBadge>
              )}
              {decisionStatus && <RecordBadge variant={getDecisionStatusBadgeVariant(item.decisionStatus)} className="uppercase tracking-wider">{decisionStatus}</RecordBadge>}
              {hasRisks && <RecordBadge variant="status-warning" className="uppercase tracking-wider">Risks recorded</RecordBadge>}
              {eventDate && (
                <RecordMetadataRow items={[{ key: "event-date", value: eventDate, icon: <CalendarDays className="h-3.5 w-3.5" />, emphasis: true }]} />
              )}
              {sequenceGroup && (
                <RecordLinksRow groups={[{ key: "sequence-group", items: [{ key: "sequence", label: sequenceGroup, icon: <Tags />, variant: "sequence" }] }]} />
              )}
      </>}
      actions={<div className="case-file-strategy-record-actions flex flex-wrap gap-2"><button type="button" className="case-file-strategy-disclosure" aria-expanded={expanded} aria-controls={`strategy-details-${item.id}`} onClick={() => setExpanded((current) => !current)}>{expanded ? "Collapse details" : "Expand details"}</button><RecordActions
            className="grid shrink-0 grid-cols-3 gap-2 sm:grid-cols-2"
            actions={[
              { key: "open", label: "Open", variant: "primary", onClick: () => openEditRecordModal("strategy", item) },
              { key: "convert", label: "Convert", variant: "secondary", onClick: () => onConvertRecord?.("strategy", item) },
              { key: "archive", label: "Archive", variant: "secondary", hidden: !canArchive, onClick: () => onArchiveStrategy?.(item.id) },
              { key: "delete", label: "Delete", variant: "danger", onClick: () => deleteRecord("strategy", item.id) },
            ].filter(action => !preserveStrategy || action.key === "open")}
          /></div>}
    >
      {goalTitles.length > 0 && <RecordLinksRow groups={[{ key: "strategy-goals", items: goalTitles.map((title, index) => ({ key: `${title}-${index}`, label: `Goal · ${title}`, variant: "sequence" })) }]} />}
      {expanded && <div id={`strategy-details-${item.id}`} className="space-y-4">
        {hasObjective && (
          <section className="rounded-xl border border-blue-100 bg-blue-50/60 p-4">
            <div className="text-[10px] font-bold uppercase tracking-wider text-blue-700">Objective</div>
            <p className="mt-2 whitespace-pre-wrap text-sm font-semibold leading-6 text-neutral-900">{item.objective}</p>
          </section>
        )}

        {hasDesiredOutcome && (
          <section className="rounded-xl border border-lime-100 bg-lime-50/50 p-4">
            <div className="text-[10px] font-bold uppercase tracking-wider text-lime-700">Desired Outcome</div>
            <p className="mt-2 whitespace-pre-wrap text-sm font-medium leading-6 text-neutral-800">{item.desiredOutcome}</p>
          </section>
        )}

        {hasRationale && (
          <section>
            <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-500">Rationale</div>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-neutral-700">{item.rationale}</p>
          </section>
        )}

        {(getStringItems(item?.nextSteps).length > 0 || getStringItems(item?.risks).length > 0 || getStringItems(item?.assumptions).length > 0) && (
          <div className="grid gap-3 lg:grid-cols-3">
            <StrategyList title="Next Steps" items={item.nextSteps} tone="next" />
            <StrategyList title="Risks" items={item.risks} tone="risk" />
            <StrategyList title="Assumptions" items={item.assumptions} />
          </div>
        )}

        {(owner || reviewDate) && (
          <RecordMetadataRow
            className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800/60"
            items={[
              { key: "owner", label: "Owner", value: owner?.name },
              { key: "review-date", label: "Review", value: reviewDate },
            ]}
          />
        )}

        {item?.description && (
          <section className={hasObjective ? "rounded-xl border border-neutral-200 bg-neutral-50 p-4" : "rounded-xl border border-blue-100 bg-blue-50/60 p-4"}>
            <div className={`text-[10px] font-bold uppercase tracking-wider ${hasObjective ? "text-neutral-500" : "text-blue-700"}`}>{hasObjective ? "Additional Context" : "Objective"}</div>
            <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-neutral-800">{item.description}</p>
          </section>
        )}

        {(countBadges.length > 0 || attachmentCount > 0 || missingLinkedRecordCount > 0) && (
          <RecordLinksRow groups={[{
            key: "relationship-counts",
            items: [
              ...countBadges.map(([label, count]) => ({ key: label, label, count })),
              { key: "missing-links", label: `${missingLinkedRecordCount} missing link${missingLinkedRecordCount === 1 ? "" : "s"}`, variant: "missing", title: "Linked records that could not be resolved", hidden: missingLinkedRecordCount === 0 },
              { key: "attachments", label: `${attachmentCount} attachment${attachmentCount === 1 ? "" : "s"}`, icon: <Paperclip />, variant: "attachment", hidden: attachmentCount === 0 },
            ],
          }]} />
        )}

        {linkedRecords.length > 0 && (
          <details className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2.5">
            <summary className="cursor-pointer text-xs font-semibold text-neutral-700">
              View linked records ({linkedRecords.length})
            </summary>
            <RecordLinksRow className="mt-3" groups={[{ key: "linked-records", items: linkedRecords.map((record) => ({ key: record.id, label: `${record.typeLabel} · ${record.title || "Untitled record"}`, title: record.title || "Untitled record", variant: "linked", onClick: () => openLinkedRecord?.(record.id) })) }]} />
          </details>
        )}

        {item?.notes && (
          <details className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2.5">
            <summary className="cursor-pointer text-xs font-semibold text-neutral-600">Notes</summary>
            <p className="mt-3 whitespace-pre-wrap border-t border-neutral-200 pt-3 text-sm italic leading-6 text-neutral-600">{item.notes}</p>
          </details>
        )}

        {attachmentCount > 0 && (
          <RecordLinksRow groups={[{ key: "attachment-preview", render: <AttachmentPreview attachments={item.attachments} imageCache={imageCache} onPreview={onPreviewFile} /> }]} />
        )}

        {updatedAt && (
          <RecordMetadataRow className="border-t border-neutral-100 pt-3 dark:border-neutral-800" items={[{ key: "last-updated", label: "Last updated", value: updatedAt, icon: <Clock3 className="h-3.5 w-3.5" /> }]} />
        )}
      </div>}
    </RecordCardShell>
  );
}
