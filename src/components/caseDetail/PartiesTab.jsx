import { useMemo, useRef, useState } from "react";
import { ChevronDown, Search, UserPlus } from "lucide-react";
import DialogShell from "../shared/DialogShell.jsx";
import RecordActions from "../shared/RecordActions.jsx";
import RecordBadge from "../shared/RecordBadge.jsx";
import RecordMetadataRow from "../shared/RecordMetadataRow.jsx";
import RecordLinksRow from "../shared/RecordLinksRow.jsx";
import RecordCardShell from "../shared/RecordCardShell.jsx";
import {
  PARTY_ENTITY_TYPES,
  PARTY_ROLES,
  PARTY_STATUSES,
  PARTY_CONFIDENTIALITY_LEVELS,
} from "../../domain/caseDomain.js";
import {
  PARTY_FILTER_ALL,
  createEmptyPartyForm,
  filterParties,
  formToPartyInput,
  getPartyConfidentialityLabel,
  getPartyEntityTypeLabel,
  getPartyRoleLabel,
  getPartyStatusLabel,
  partyToForm,
  sortPartiesByName,
} from "./partiesViewHelpers.js";

function Chip({ children, tone = "neutral" }) {
  return (
    <span className={`case-file-party-chip case-file-party-chip-${tone} inline-flex max-w-full items-center rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider`}>
      <span className="truncate">{children}</span>
    </span>
  );
}

function getAddressLines(address = {}) {
  const locality = [address.city, address.region, address.postalCode].filter(Boolean).join(", ");
  return [address.line1, address.line2, locality, address.country].filter(Boolean);
}

function getPartyStatusBadgeVariant(status) {
  return status === "active" ? "status-positive" : "status-neutral";
}

function partyDraftFingerprint(form) {
  return JSON.stringify({ ...form, roles: [...(form.roles || [])].sort() });
}

function PartyModal({
  form,
  editingParty,
  saving,
  onCancel,
  onChange,
  onToggleRole,
  onSubmit,
  saveError,
}) {
  const initialFingerprintRef = useRef(partyDraftFingerprint(form));
  const displayNameInputRef = useRef(null);
  const [discardPromptOpen, setDiscardPromptOpen] = useState(false);
  const title = editingParty ? "Edit Party" : "Create Party";
  const requestClose = () => {
    if (saving) return;
    if (initialFingerprintRef.current !== partyDraftFingerprint(form)) {
      setDiscardPromptOpen(true);
      return;
    }
    onCancel();
  };
  const footer = discardPromptOpen ? (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between" role="alert">
      <p className="text-sm text-amber-100">Discard unsaved Party changes?</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setDiscardPromptOpen(false)} className="proveit-record-secondary-action">Keep editing</button>
        <button type="button" onClick={onCancel} className="proveit-record-danger-action">Discard changes</button>
      </div>
    </div>
  ) : (
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" onClick={requestClose} disabled={saving} className="proveit-record-secondary-action">Cancel</button>
      <button type="submit" form="party-editor-form" disabled={saving || !form.displayName.trim()} className="proveit-record-primary-action">{saving ? "Saving…" : "Save Party"}</button>
    </div>
  );
  return (
    <DialogShell
      title={title}
      description="Store party details for this case. Record links are not part of this phase."
      width="wide"
      onRequestClose={requestClose}
      dismissOnBackdrop={false}
      initialFocusRef={displayNameInputRef}
      statusMessage={saveError}
      footer={footer}
      className="proveit-party-dialog"
    >
      <form
        id="party-editor-form"
        onSubmit={onSubmit}
        className="space-y-4"
      >
        <div className="grid gap-4 md:grid-cols-2">
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Display Name</span>
            <input
              ref={displayNameInputRef}
              value={form.displayName}
              onChange={(event) => onChange("displayName", event.target.value)}
              required
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Legal Name</span>
            <input
              value={form.legalName}
              onChange={(event) => onChange("legalName", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Entity Type</span>
            <select
              value={form.entityType}
              onChange={(event) => onChange("entityType", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            >
              {PARTY_ENTITY_TYPES.map((type) => (
                <option key={type} value={type}>{getPartyEntityTypeLabel(type)}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Status</span>
            <select
              value={form.status}
              onChange={(event) => onChange("status", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            >
              {PARTY_STATUSES.map((status) => (
                <option key={status} value={status}>{getPartyStatusLabel(status)}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Organisation</span>
            <input
              value={form.organisationName}
              onChange={(event) => onChange("organisationName", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Job Title</span>
            <input
              value={form.jobTitle}
              onChange={(event) => onChange("jobTitle", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Department</span>
            <input
              value={form.department}
              onChange={(event) => onChange("department", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Confidentiality</span>
            <select
              value={form.confidentiality}
              onChange={(event) => onChange("confidentiality", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            >
              {PARTY_CONFIDENTIALITY_LEVELS.map((level) => (
                <option key={level} value={level}>{getPartyConfidentialityLabel(level)}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Email</span>
            <input
              value={form.email}
              onChange={(event) => onChange("email", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Phone</span>
            <input
              value={form.phone}
              onChange={(event) => onChange("phone", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Website</span>
            <input
              value={form.website}
              onChange={(event) => onChange("website", event.target.value)}
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
          <label className="block">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Tags</span>
            <input
              value={form.tagsText}
              onChange={(event) => onChange("tagsText", event.target.value)}
              placeholder="comma separated"
              className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
            />
          </label>
        </div>

        <div className="mt-4">
          <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Roles</span>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {PARTY_ROLES.map((role) => (
              <label key={role} className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-sm text-neutral-700">
                <input
                  type="checkbox"
                  checked={form.roles.includes(role)}
                  onChange={() => onToggleRole(role)}
                  className="h-4 w-4 accent-lime-500"
                />
                <span>{getPartyRoleLabel(role)}</span>
              </label>
            ))}
          </div>
        </div>

        <label className="mt-4 block">
          <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Aliases</span>
          <input
            value={form.aliasesText}
            onChange={(event) => onChange("aliasesText", event.target.value)}
            placeholder="comma separated"
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
          />
        </label>
        <label className="mt-4 block">
          <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Relationship To Case</span>
          <textarea
            value={form.relationshipToCase}
            onChange={(event) => onChange("relationshipToCase", event.target.value)}
            rows={2}
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
          />
        </label>
        <label className="mt-4 block">
          <span className="text-xs font-bold uppercase tracking-wider text-neutral-500">Notes</span>
          <textarea
            value={form.notes}
            onChange={(event) => onChange("notes", event.target.value)}
            rows={3}
            className="mt-1 w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-lime-500"
          />
        </label>

      </form>
    </DialogShell>
  );
}

export default function PartiesTab({
  parties = [],
  onSaveParty,
  onDeleteParty,
  preserveParties = false,
}) {
  const [query, setQuery] = useState("");
  const [entityTypeFilter, setEntityTypeFilter] = useState(PARTY_FILTER_ALL);
  const [roleFilter, setRoleFilter] = useState(PARTY_FILTER_ALL);
  const [statusFilter, setStatusFilter] = useState(PARTY_FILTER_ALL);
  const [tagFilter, setTagFilter] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editingParty, setEditingParty] = useState(null);
  const [form, setForm] = useState(createEmptyPartyForm);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [expandedPartyIds, setExpandedPartyIds] = useState({});

  const sortedParties = useMemo(() => sortPartiesByName(parties), [parties]);
  const filteredParties = useMemo(() => filterParties(sortedParties, {
    query,
    entityType: entityTypeFilter,
    role: roleFilter,
    status: statusFilter,
    tag: tagFilter,
  }), [sortedParties, query, entityTypeFilter, roleFilter, statusFilter, tagFilter]);
  const filtersActive = Boolean(query || tagFilter || entityTypeFilter !== PARTY_FILTER_ALL || roleFilter !== PARTY_FILTER_ALL || statusFilter !== PARTY_FILTER_ALL);

  const openAddModal = () => {
    setEditingParty(null);
    setForm(createEmptyPartyForm());
    setSaveError("");
    setModalOpen(true);
  };

  const openEditModal = (party) => {
    setEditingParty(party);
    setForm(partyToForm(party));
    setSaveError("");
    setModalOpen(true);
  };

  const closeModal = () => {
    setModalOpen(false);
    setEditingParty(null);
    setSaving(false);
    setSaveError("");
  };

  const updateForm = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }));
  };

  const toggleRole = (role) => {
    setForm((current) => ({
      ...current,
      roles: current.roles.includes(role)
        ? current.roles.filter((item) => item !== role)
        : [...current.roles, role],
    }));
  };

  const submitParty = async (event) => {
    event.preventDefault();
    if (!form.displayName.trim()) return;

    setSaving(true);
    setSaveError("");
    try {
      const saved = await onSaveParty?.(formToPartyInput(form), editingParty?.id || null);
      if (saved !== false) closeModal();
      else {
        setSaving(false);
        setSaveError("The Party could not be saved. Your changes are still available to review.");
      }
    } catch (error) {
      setSaving(false);
      setSaveError(error?.message || "The Party could not be saved. Your changes are still available to review.");
    }
  };

  const deleteParty = async (party) => {
    const confirmed = window.confirm(`Delete party "${party.displayName || "Untitled"}"?`);
    if (!confirmed) return;
    await onDeleteParty?.(party.id);
  };

  const clearFilters = () => {
    setQuery("");
    setEntityTypeFilter(PARTY_FILTER_ALL);
    setRoleFilter(PARTY_FILTER_ALL);
    setStatusFilter(PARTY_FILTER_ALL);
    setTagFilter("");
  };

  const togglePartyExpanded = (partyId) => {
    setExpandedPartyIds((current) => ({ ...current, [partyId]: !current[partyId] }));
  };

  return (
    <div className="case-file-parties space-y-5">
      <section className="case-file-parties-header rounded-2xl border border-neutral-200 bg-neutral-50 p-4 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="case-file-parties-eyebrow">Case participants</p>
            <h3 className="mt-1 text-xl font-semibold text-neutral-950">People & Parties</h3>
            <p className="mt-1 text-sm text-neutral-600">Manage people and organisations connected to this case.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-neutral-500" aria-live="polite">{filteredParties.length} shown of {parties.length}</span>
            <button type="button" onClick={openAddModal} className="case-file-parties-primary-action">
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              Add Party
            </button>
          </div>
        </div>
      </section>

      <section className="case-file-parties-controls rounded-2xl border border-neutral-200 bg-white p-4 shadow-sm" aria-label="Party filters">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_repeat(3,minmax(9rem,.42fr))_auto] lg:items-end">
          <label className="case-file-parties-filter-label" htmlFor="party-search">Search parties<span className="case-file-parties-search mt-2"><Search className="h-4 w-4 shrink-0" aria-hidden="true" /><input id="party-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, alias, contact, or tag" /></span></label>
          <label className="case-file-parties-filter-label">Entity<select value={entityTypeFilter} onChange={(event) => setEntityTypeFilter(event.target.value)} className="case-file-parties-select mt-2"><option value={PARTY_FILTER_ALL}>All entities</option>{PARTY_ENTITY_TYPES.map((type) => <option key={type} value={type}>{getPartyEntityTypeLabel(type)}</option>)}</select></label>
          <label className="case-file-parties-filter-label">Role<select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)} className="case-file-parties-select mt-2"><option value={PARTY_FILTER_ALL}>All roles</option>{PARTY_ROLES.map((role) => <option key={role} value={role}>{getPartyRoleLabel(role)}</option>)}</select></label>
          <label className="case-file-parties-filter-label">Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="case-file-parties-select mt-2"><option value={PARTY_FILTER_ALL}>All statuses</option>{PARTY_STATUSES.map((status) => <option key={status} value={status}>{getPartyStatusLabel(status)}</option>)}</select></label>
          {filtersActive && <button type="button" className="case-file-parties-clear" onClick={clearFilters}>Clear filters</button>}
        </div>
        <label className="case-file-parties-filter-label mt-3 block max-w-md">Tag<input value={tagFilter} onChange={(event) => setTagFilter(event.target.value)} placeholder="Filter by tag" className="case-file-parties-select mt-2" /></label>
      </section>

      <section className="case-file-parties-list" aria-live="polite">
        {parties.length === 0 ? <div className="case-file-parties-empty rounded-2xl border border-dashed border-neutral-300 p-5 text-sm text-neutral-600">No parties yet. Add people, organisations, agencies, providers, or representatives for this case.</div> : filteredParties.length === 0 ? <div className="case-file-parties-empty rounded-2xl border border-dashed border-neutral-300 p-5 text-sm text-neutral-600">No parties match these filters. Clear or adjust the filters to view other parties.</div> : <div className="grid gap-3 xl:grid-cols-2">
          {filteredParties.map((party) => {
            const expanded = Boolean(expandedPartyIds[party.id]);
            const detailId = `party-details-${party.id}`;
            const aliases = Array.isArray(party.aliases) ? party.aliases.filter(Boolean) : [];
            const addressLines = getAddressLines(party.address);
            const title = party.displayName || "Untitled Party";
            return <RecordCardShell key={party.id} headingLevel={4} title={title} subtitle={party.legalName && party.legalName !== party.displayName ? party.legalName : undefined} expanded={expanded} className="case-file-party-card"
              actions={<RecordActions className="case-file-party-actions flex shrink-0 gap-2" actions={[{ key: "edit", label: "Edit", onClick: () => openEditModal(party), "aria-label": `Edit party ${title}` }, { key: "delete", label: "Delete", variant: "danger", onClick: () => deleteParty(party), "aria-label": `Delete party ${title}` }].filter(action => !preserveParties || action.key !== "delete")} />}
              badges={<><RecordBadge variant="type" className="uppercase tracking-wider">{getPartyEntityTypeLabel(party.entityType)}</RecordBadge><RecordBadge variant={getPartyStatusBadgeVariant(party.status)} className="uppercase tracking-wider">{getPartyStatusLabel(party.status)}</RecordBadge>{party.confidentiality && party.confidentiality !== "normal" && <RecordBadge variant="restricted" className="uppercase tracking-wider">{getPartyConfidentialityLabel(party.confidentiality)}</RecordBadge>}{(party.roles || []).map((role) => <Chip key={role} tone="role">{getPartyRoleLabel(role)}</Chip>)}</>}
            >
              {!expanded && party.relationshipToCase && <p className="case-file-party-preview">{party.relationshipToCase}</p>}
              <div id={detailId} className="case-file-party-details space-y-4">
              {expanded && <>
                {(party.organisationName || party.jobTitle || party.department) && <section><h5>Organisation</h5><RecordMetadataRow className="mt-2 text-sm" items={[{ key: "job-title", label: "Position", value: party.jobTitle }, { key: "department", label: "Department", value: party.department }, { key: "organisation", label: "Organisation", value: party.organisationName }]} /></section>}
                {(party.legalName || aliases.length > 0) && <section><h5>Identity</h5><RecordMetadataRow className="mt-2 text-sm" items={[{ key: "legal-name", label: "Legal name", value: party.legalName }, { key: "aliases", label: "Aliases", value: aliases.join(", ") }]} /></section>}
                {party.relationshipToCase && <section><h5>Relationship to case</h5><RecordLinksRow className="mt-2" groups={[{ key: "relationship-to-case", items: [{ key: "relationship", label: party.relationshipToCase, variant: "party", className: "text-sm leading-5" }] }]} /></section>}
                {(party.contact?.email || party.contact?.phone || party.contact?.website) && <section><h5>Contact</h5><RecordMetadataRow className="mt-2 font-medium" items={[{ key: "email", label: "Email", value: party.contact?.email }, { key: "phone", label: "Phone", value: party.contact?.phone }, { key: "website", label: "Website", value: party.contact?.website }]} /></section>}
                {addressLines.length > 0 && <section><h5>Address</h5><p className="mt-2 whitespace-pre-line text-sm">{addressLines.join("\n")}</p></section>}
                {party.tags?.length > 0 && <section><h5>Tags</h5><div className="mt-2 flex flex-wrap gap-1">{party.tags.map((tag) => <Chip key={tag}>{tag}</Chip>)}</div></section>}
                {party.notes && <section><h5>Notes</h5><p className="mt-2 whitespace-pre-line text-sm">{party.notes}</p></section>}
              </>}
              </div>
              <button type="button" className="case-file-party-disclosure" aria-expanded={expanded} aria-controls={detailId} onClick={() => togglePartyExpanded(party.id)}><ChevronDown className={expanded ? "is-expanded" : ""} aria-hidden="true" />{expanded ? "Hide party details" : "Show party details"}</button>
            </RecordCardShell>;
          })}
        </div>}
      </section>

      {modalOpen && (
        <PartyModal
          form={form}
          editingParty={editingParty}
          saving={saving}
          onCancel={closeModal}
          onChange={updateForm}
          onToggleRole={toggleRole}
          onSubmit={submitParty}
          saveError={saveError}
        />
      )}
    </div>
  );
}
