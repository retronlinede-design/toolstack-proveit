import { useRef, useState } from "react";
import DialogShell from "../shared/DialogShell.jsx";
import { previewDesktopDelta, applyDesktopDelta, discardDesktopDelta } from "../../platform/runtime.js";

const display = value => value == null ? "(not recorded)" : typeof value === "string" ? value || "(empty)" : JSON.stringify(value, null, 2);

export default function DesktopGptDeltaModal({caseItem,onCancel,onApplied}) {
  const [text,setText]=useState("");
  const [review,setReview]=useState(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState("");
  const running=useRef(false);
  const inputRef=useRef(null);
  async function run(label,operation){
    if(running.current)return;
    running.current=true;setBusy(label);setError("");
    try{await operation();}
    catch(error){setError(error.message||"The update could not be completed.");}
    finally{running.current=false;setBusy("");}
  }
  function change(event){
    setText(event.target.value);setError("");
    if(review){setReview(null);void discardDesktopDelta().catch(()=>{});}
  }
  function validate(){
    setReview(null);
    void run("Validating",async()=>setReview(await previewDesktopDelta(caseItem,text)));
  }
  function apply(){
    if(!review?.backupCurrent||running.current)return;
    const token=review.token;
    setReview(null);
    void run("Applying",async()=>{const result=await applyDesktopDelta(token);onApplied(result);});
  }
  function cancel(){
    void run("Closing",async()=>{try{await discardDesktopDelta();}finally{onCancel();}});
  }
  return <DialogShell title="GPT Update" description={caseItem.name}
    width="wide" onRequestClose={cancel} initialFocusRef={inputRef}
    className="proveit-gpt-delta-dialog" footer={<div className="flex flex-wrap justify-end gap-2">
      <button type="button" disabled={!!busy} onClick={cancel} className="proveit-gpt-delta-secondary-action">Cancel</button>
      <button type="button" disabled={!!busy||!text.trim()} onClick={validate} className="proveit-gpt-delta-secondary-action">Validate</button>
      <button type="button" disabled={!!busy||!review?.backupCurrent} onClick={apply} className="proveit-gpt-delta-primary-action">{busy==="Applying"?"Applying…":"Apply Update"}</button>
    </div>}>
    <div className="space-y-4">
      <p className="text-sm">Paste a GPT Delta 2.0 to create or update incidents and evidence. Review all changes before saving. Attach original files separately.</p>
      <label className="block" htmlFor="desktop-gpt-delta-input">
        <span className="mb-2 block text-sm font-semibold">GPT Delta JSON</span>
        <textarea id="desktop-gpt-delta-input" ref={inputRef} value={text} onChange={change} maxLength={512*1024} disabled={!!busy}
          className="proveit-gpt-delta-input min-h-40 w-full rounded-lg border p-3 font-mono text-sm"/>
      </label>
      {busy&&<p role="status">{busy}…</p>}
      {error&&<p role="alert" className="rounded border border-red-500 bg-red-950 p-3 text-red-100">{error}</p>}
      {review&&<section aria-label="Reviewed changes" className="space-y-3">
        <h3 className="text-base font-semibold">Preview · {review.preview.changes.length} affected record(s)</h3>
        <p className="text-sm">{review.preview.caseName} · saved case revision {review.preview.baseRevision}</p>
        <p role="status" className={review.backupCurrent?"text-sm text-teal-300":"rounded border border-amber-500 bg-amber-950 p-3 text-sm text-amber-100"}>
          {review.backupCurrent?"Current verified encrypted backup available.":"Preview only. Before applying, cancel, return to Workspace & backups, and create a verified backup. Reopen this case and validate again."}
        </p>
        {review.preview.warnings.length>0&&<ul className="list-disc space-y-1 pl-5 text-sm text-amber-300">{review.preview.warnings.map((warning,index)=><li key={index}>{warning}</li>)}</ul>}
        {review.preview.changes.map(record=><article key={record.id} className="rounded-lg border border-slate-600 p-3">
          <h4 className="font-semibold">{record.kind==="create"?"Create":"Update"} {record.section==="incidents"?"incident":"evidence"}: {record.title}</h4>
          <p className="break-all text-xs text-slate-400">{record.id}</p>
          <dl className="mt-3 space-y-2 text-sm">{record.fields.map(field=><div key={field.key}>
            <dt className="font-semibold">{field.key}</dt>
            {record.kind==="patch"&&<dd className="whitespace-pre-wrap break-words text-slate-400">Before: {display(field.before)}</dd>}
            <dd className="whitespace-pre-wrap break-words">After: {display(field.after)}</dd>
          </div>)}</dl>
        </article>)}
      </section>}
    </div>
  </DialogShell>;
}
