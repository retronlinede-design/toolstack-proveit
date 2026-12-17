import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import IncidentRecordCard from "../../../../src/components/IncidentRecordCard.jsx";
import EvidenceRecordCard from "../../../../src/components/EvidenceRecordCard.jsx";
import RecordCardShell from "../../../../src/components/shared/RecordCardShell.jsx";
import AttachmentPreview from "../../../../src/components/AttachmentPreview.jsx";
import "../../../../src/index.css";
import "./view.css";

const ID = "generated-06b-incident";
const TITLES = ["Generated delivery incident", "Generated delivery incident — reviewed"];
const TABS = ["Overview", "Incidents", "Evidence", "Timeline"];
const api = window.proveitCaseView;
export default function App() {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState("Overview");
  const [detail, setDetail] = useState(null);
  const [title, setTitle] = useState("");
  const [original, setOriginal] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(true);
  const [previewVerified, setPreviewVerified] = useState(false);
  useEffect(() => {
    let alive = true;
    api.snapshot().then(result => {
      if (!alive) return;
      if (result.error) setMessage(result.error);
      else setData(result);
    }).catch(() => { if (alive) setMessage("Encrypted session unavailable. Close the case file."); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, []);
  const item = data?.case;
  const open = (_type, record) => { setOriginal(null); setDetail(record); setTitle(record.title || ""); setMessage(""); };
  const linked = id => { const r = [...item.incidents, ...item.evidence].find(r => r.id === id); if (r) open("", r); };
  async function preview(file) {
    if (busy) return;
    if (file.storage?.imageId !== "generated-06b-original") { setMessage("Preview is limited to the new generated observation original."); return; }
    setBusy(true); setMessage("");
    try {
      const result = await api.original(file.storage.imageId);
      if (result.error) setMessage(result.error);
      else { setOriginal(result); setPreviewVerified(result.verified === true); }
    } catch { setMessage("Original could not be verified."); }
    finally { setBusy(false); }
  }
  async function save() {
    if (busy || !detail || title === detail.title || !TITLES.includes(title)) return;
    setBusy(true); setMessage("");
    try {
      const result = await api.edit({ recordId: detail.id, title, baseRevision: data.revision });
      if (result.error) setMessage(result.error);
      else {
        setData(result); setDetail(result.case.incidents.find(x => x.id === ID));
        setMessage("Saved and read back from encrypted storage. Revision " + result.revision + ".");
      }
    } catch { setMessage("Could not confirm the save. Close and reopen the case file to check."); }
    finally { setBusy(false); }
  }
  const props = { selectedCase: item, readOnly: true, imageCache: {}, attachmentStorageLabel: "encrypted desktop", onPreviewFile: preview, openEditRecordModal: open, openLinkedRecord: linked };
  const incidents = item?.incidents || [];
  const evidence = item?.evidence || [];
  const timeline = [...incidents.map(r => ({ r, kind: "incident" })), ...evidence.map(r => ({ r, kind: "evidence" }))].sort((a,b) => (b.r.eventDate || b.r.date || "").localeCompare(a.r.eventDate || a.r.date || ""));
  return <div className="proveit-dark-shell desktop-case dark">
    <aside className="case-sidebar"><div className="brand">Prove<span>It</span></div><p>Secure workspace</p><hr/><p className="uppercase text-xs">Case file</p><button className="case-current" onClick={() => setTab("Overview")}>{item?.name || "Generated case"}</button><p className="test-label">Synthetic data only</p></aside>
    <main className="case-content case-file">
      <header className="case-heading"><div><p className="text-sm text-slate-400">Case file</p><h1>{item?.name || "Opening encrypted case…"}</h1></div><span className="health-label">{data?.verified ? "Encrypted · verified" : "Test workspace"}</span></header>
      <p className="notice">Generated records only. Browsing, linked records, one controlled incident edit and a verified original preview are enabled. Your live cases are not connected.</p>
      <nav aria-label="Case file navigation" className="case-tabs">{TABS.map(name => <button key={name} onClick={() => {setTab(name);setDetail(null);setOriginal(null);}} aria-current={tab === name ? "page" : undefined}>{name}</button>)}</nav>
      <p className="status" role="status">{message || (busy ? "Working…" : data ? "Case revision " + data.revision + (previewVerified ? " · Original verified" : "") : "")}</p>
      {data && <>
        {tab === "Overview" && <><div className="case-metrics">{[["Incidents",incidents.length],["Evidence",evidence.length],["Original files",data.originalCount],["Revision",data.revision]].map(([label,count]) => <div key={label}><span>{label}</span><strong>{count}</strong></div>)}</div><RecordCardShell title="Generated case overview" subtitle="Select an incident or evidence record to inspect its details." actions={<button className="action" onClick={() => setTab("Incidents")}>Open incidents</button>}><p>Missing original references: {data.missingReferences}</p></RecordCardShell></>}
        {tab === "Incidents" && <section className="record-list case-file-incidents">{incidents.map(r => <IncidentRecordCard key={r.id} item={r} {...props}/>)}</section>}
        {tab === "Evidence" && <section className="record-list case-file-evidence">{evidence.map(r => <EvidenceRecordCard key={r.id} item={r} {...props}/>)}</section>}
        {tab === "Timeline" && <section className="record-list case-file-incidents case-file-evidence">{timeline.map(({r,kind}) => kind === "incident" ? <IncidentRecordCard key={r.id} item={r} showTypeBadge isTimeline {...props}/> : <EvidenceRecordCard key={r.id} item={r} {...props}/>)}</section>}
      </>}
      {detail && <section className="detail-panel" aria-label="Record details"><header><h2>{detail.title}</h2><button className="action secondary" onClick={() => {setDetail(null);setOriginal(null);}}>Close details</button></header><p>{detail.description || "No description recorded."}</p>
        {detail.id === ID && <form onSubmit={e=>{e.preventDefault();save();}}><label htmlFor="title">Generated incident title</label><select id="title" value={title} onChange={e=>setTitle(e.target.value)} disabled={busy}>{TITLES.map(t=><option key={t}>{t}</option>)}</select><button className="action" disabled={busy || title === detail.title} type="submit">Save incident</button></form>}
        <AttachmentPreview attachments={detail.attachments || []} onPreview={preview}/>
      </section>}
      {original && <section className="detail-panel" aria-label="Verified original"><header><h2>{original.name}</h2><button className="action secondary" onClick={()=>setOriginal(null)}>Close preview</button></header><p className="health-label">Original checksum verified</p><pre>{original.text}</pre><p className="checksum">SHA-256: {original.sha256}</p></section>}
    </main>
  </div>;
}
createRoot(document.getElementById("root")).render(<App/>);
