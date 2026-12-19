// Reviewed, revision-bound GPT updates. Only the native process constructs the
// candidate and holds the one-time approval. No browser importer or case-save IPC.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { normalizeGptV2Delta } from "../../../src/gpt/gptDelta.js";
import { withGptDeltaReceipt } from "../../../src/gpt/gptDeltaRevision.js";
import { normalizeRecord } from "../../../src/domain/caseDomain.js";
import { buildAttachmentInventory,collectEmbeddedCaseImageIds } from "../../../src/storage/attachmentInventory.js";
import { describe,logicalDigest } from "./migrationCandidate.mjs";
import { liveCaseView } from "./liveRecords.mjs";

const fail=(code,message)=>{throw Object.assign(new Error(code),{code,publicMessage:message});};
const invalid=message=>fail("LIVE_DELTA_INVALID",message);
const plain=v=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const subset=(v,keys)=>plain(v)&&Object.keys(v).every(k=>keys.includes(k));
const exact=(v,keys)=>subset(v,keys)&&Object.keys(v).length===keys.length;
const list=v=>Array.isArray(v)?v:[];
const id=v=>typeof v==="string"&&v.length>0&&v.length<=512&&v===v.trim()&&!/[\x00-\x1f]/.test(v);
const date=v=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const types=["incidents","evidence"];
const common=["title","date","eventDate","description","notes","status","tags","source","linkedRecordIds"];
export const DELTA_FIELDS=Object.freeze({
  incidents:Object.freeze([...common,"evidenceStatus","isMilestone","linkedEvidenceIds","linkedIncidentRefs"]),
  evidence:Object.freeze([...common,"capturedAt","importance","relevance","sourceType","evidenceRole","evidenceType","functionSummary","usedIn","reviewNotes","linkedIncidentIds","linkedEvidenceIds"]),
});
const arrayFields=["tags","usedIn","linkedRecordIds","linkedEvidenceIds","linkedIncidentIds"];
const relations=["linkedRecordIds","linkedEvidenceIds","linkedIncidentIds"];
const missingKeys=inventory=>inventory.missingReferences.map(r=>JSON.stringify([r.caseId,r.recordType,r.recordId,r.attachmentId,r.imageId,r.location])).sort();
const referenced=x=>[...collectEmbeddedCaseImageIds(x)].sort();

export function validateLiveDeltaArgs(action,args){
  if(action==="discardDelta"&&args.length===0)return;
  if(action==="applyDelta"&&args.length===1&&typeof args[0]==="string"&&/^[0-9a-f-]{36}$/.test(args[0]))return;
  if(action==="previewDelta"&&args.length===1&&exact(args[0],["caseId","baseRevision","text"])&&id(args[0].caseId)&&Number.isSafeInteger(args[0].baseRevision)&&args[0].baseRevision>0&&typeof args[0].text==="string"&&Buffer.byteLength(args[0].text,"utf8")<=512*1024)return;
  fail("LIVE_REQUEST");
}
function checkFields(type,fields,create){
  if(!subset(fields,[...DELTA_FIELDS[type],...(create?["tempId","sequenceGroup"]:[])])||!Object.keys(fields).length)invalid("Unsupported or empty record fields. Only desktop incident and evidence fields are accepted.");
  if(Object.hasOwn(fields,"sequenceGroup")&&fields.sequenceGroup!=="")invalid("Issue / sequence group changes require manual review.");
  for(const [key,value] of Object.entries(fields)){
    if(key==="isMilestone"){if(typeof value!=="boolean")invalid("Milestone must be true or false.");}
    else if(key==="linkedIncidentRefs"){
      if(!Array.isArray(value)||value.length>1000||value.some(ref=>!exact(ref,["incidentId","type"])||!id(ref.incidentId)||!["CAUSES","RELATED_TO"].includes(ref.type))||new Set(value.map(x=>x.incidentId)).size!==value.length)invalid("Invalid incident relationship list.");
    }else if(arrayFields.includes(key)){
      if(!Array.isArray(value)||value.length>1000||!value.every(id)||new Set(value).size!==value.length)invalid("Array fields must contain unique, nonempty strings.");
    }else if(typeof value!=="string"||value.length>64000||/^data:[^,]*;base64,/i.test(value))invalid("Invalid text field.");
    if(["date","eventDate","capturedAt"].includes(key)&&!date(value))invalid("Use a known, exact calendar date (YYYY-MM-DD).");
  }
  if(Object.hasOwn(fields,"tempId")&&!id(fields.tempId))invalid("Invalid temporary record ID.");
  if((create||Object.hasOwn(fields,"title"))&&!fields.title?.trim())invalid("Record title is required.");
  if(create&&!fields.date&&!fields.eventDate)invalid("New records require a confirmed event date.");
  if(fields.date&&fields.eventDate&&fields.date!==fields.eventDate)invalid("Conflicting date and eventDate.");
}
function parse(raw,request){
  let payload;
  try{payload=JSON.parse(request.text);}catch{invalid("Paste valid GPT Delta JSON.");}
  if(!exact(payload,["app","contractVersion","target","operations"])||payload.app!=="proveit"||payload.contractVersion!=="gpt-delta-2.0"||!exact(payload.target,["caseId","baseRevision"])||!subset(payload.operations,["create","patch"]))invalid("Use a gpt-delta-2.0 package with create and/or patch operations.");
  if(payload.target.caseId!==raw.id||payload.target.baseRevision!==raw.revision)fail("LIVE_STALE");
  let count=0;
  for(const [action,sections] of Object.entries(payload.operations)){
    if(!subset(sections,types))invalid("Only incident and evidence creates and patches are enabled.");
    for(const [type,rows] of Object.entries(sections)){
      if(!Array.isArray(rows))invalid("Each operation section must be an array.");
      count+=rows.length;
      for(const row of rows){
        if(action==="patch"&&(!exact(row,["id","patch"])||!id(row.id)))invalid("Patches require an existing record ID and patch object.");
        checkFields(type,action==="create"?row:row.patch,action==="create");
      }
    }
  }
  if(!count||count>100)invalid("Use 1–100 record operations per reviewed update.");
  const normalized=normalizeGptV2Delta(raw,payload);
  if(!normalized.ok)invalid(normalized.reason);
  return {payload,normalized};
}
export function prepareLiveDelta(session,request){
  validateLiveDeltaArgs("previewDelta",[request]);
  const before=session.snapshot,raw=before.cases.find(x=>x.id===request.caseId);
  if(!raw||raw.revision!==request.baseRevision)fail("LIVE_STALE");
  if(raw.privacyLock?.pin)fail("LIVE_PIN");
  if(raw.auditLog!=null&&!Array.isArray(raw.auditLog))invalid("Legacy audit log requires manual review.");
  const {payload,normalized}=parse(raw,request);
  const next=structuredClone(raw),now=new Date().toISOString();
  const byId=new Map(),explicit=new Map(),newIds=new Set(),existingIds=new Set();
  for(const type of [...types,"documents","ledger","strategy","watchItems","tasks","parties","goals","issues"]){
    for(const row of list(raw[type])){
      if(!id(row.id))continue;
      if(existingIds.has(row.id))invalid("Ambiguous existing record IDs; review this case manually.");
      existingIds.add(row.id);
      if(types.includes(type))byId.set(row.id,{type,prior:row,next:list(next[type]).find(x=>x.id===row.id)});
    }
  }
  for(const plan of normalized.plannedCreates){
    if(existingIds.has(plan.tempId)||existingIds.has(plan.finalId)||newIds.has(plan.finalId))invalid("Temporary ID conflicts with an existing record.");
    newIds.add(plan.finalId);
    byId.set(plan.finalId,{type:plan.section,prior:null,next:null});
  }
  const typed=(key,value)=>key==="linkedRecordIds"?(existingIds.has(value)||newIds.has(value))&&(!list(raw.parties).some(x=>x.id===value))&&(!list(raw.tasks).some(x=>x.id===value))&&(!list(raw.issues).some(x=>x.id===value))&&(!list(raw.goals).some(x=>x.id===value)):byId.get(value)?.type===(key==="linkedEvidenceIds"?"evidence":"incidents");
  const resolve=value=>normalized.tempIdMap.get(value)||value;
  function applyFields(type,targetId,fields,create){
    const row=byId.get(targetId);
    if(!row||row.type!==type)invalid("Unknown target record.");
    const input={...fields};
    delete input.tempId;delete input.sequenceGroup;
    if(input.title)input.title=input.title.trim();
    if(input.date||input.eventDate)input.date=input.eventDate=input.date||input.eventDate;
    for(const key of relations)if(Object.hasOwn(input,key)){
      input[key]=input[key].map(resolve);
      if(new Set(input[key]).size!==input[key].length||input[key].some(value=>value===targetId||!typed(key,value)))invalid("Invalid, duplicated or self-referencing record link.");
    }
    if(Object.hasOwn(input,"linkedIncidentRefs")){
      input.linkedIncidentRefs=input.linkedIncidentRefs.map(ref=>({...ref,incidentId:resolve(ref.incidentId)}));
      if(new Set(input.linkedIncidentRefs.map(x=>x.incidentId)).size!==input.linkedIncidentRefs.length||input.linkedIncidentRefs.some(x=>x.incidentId===targetId||!typed("linkedIncidentIds",x.incidentId)))invalid("Invalid incident relationship.");
    }
    const normalizedRecord=normalizeRecord({...row.prior,...input,id:targetId,...(create?{attachments:[],createdAt:now,updatedAt:now}:{} )},type);
    for(const key of Object.keys(input)){
      if(!Object.hasOwn(normalizedRecord,key))invalid("Unsupported record field.");
      // Explicit normalization (e.g. trimmed function summary) is reviewed
      // below. Never silently drop or coerce an invalid array or enum.
      if(!equal(normalizedRecord[key],input[key])&&!(key==="functionSummary"&&normalizedRecord[key]===input[key].trim()))invalid("A supplied field cannot be represented without changing its value: "+key);
    }
    if(create){
      row.next=normalizedRecord;
      next[type]=[row.next,...list(next[type])];
    }else{
      for(const key of Object.keys(input))row.next[key]=normalizedRecord[key];
    }
    explicit.set(targetId,new Set(Object.keys(input)));
  }
  for(const p of normalized.plannedCreates)applyFields(p.section,p.finalId,p.item,true);
  for(const p of normalized.plannedPatches)applyFields(p.section,p.id,p.patch,false);
  // Only reconcile incident/evidence memberships explicitly requested by the
  // delta. A pre-existing unrelated asymmetric relationship stays untouched.
  for(const [recordId,keys] of explicit){
    const row=byId.get(recordId),forward=row.type==="incidents"?"linkedEvidenceIds":"linkedIncidentIds",reverse=row.type==="incidents"?"linkedIncidentIds":"linkedEvidenceIds";
    if(!keys.has(forward))continue;
    const prior=new Set(list(row.prior?.[forward])),after=new Set(list(row.next[forward]));
    for(const otherId of new Set([...prior,...after])){
      const other=byId.get(otherId);
      if(!other||other.type===row.type)continue;
      const present=after.has(otherId);
      if(explicit.get(otherId)?.has(reverse)){
        if(list(other.next[reverse]).includes(recordId)!==present)invalid("Conflicting explicit incident/evidence links.");
        continue;
      }
      if(prior.has(otherId)===present)continue;
      const old=list(other.next[reverse]);
      if(old.includes(recordId)!==present)other.next[reverse]=present?[...old,recordId]:old.filter(x=>x!==recordId);
    }
  }
  const changes=[];
  for(const [recordId,row] of byId){
    if(!row.next)continue;
    const fields=row.prior?Object.keys(row.next).filter(k=>!equal(row.prior[k],row.next[k])):Object.keys(row.next).filter(k=>!["attachments","availability","createdAt","updatedAt"].includes(k));
    if(!fields.length)continue;
    changes.push({section:row.type,id:recordId,title:row.next.title,kind:row.prior?"patch":"create",fields:fields.map(key=>({key,...(row.prior?{before:row.prior[key]??null}:{}),after:row.next[key]}))});
    if(row.prior){row.next.updatedAt=now;row.next.edited=true;}
  }
  if(!changes.length)invalid("The update would not change any records.");
  const candidate=withGptDeltaReceipt(next,payload),cases=before.cases.map(x=>x.id===raw.id?candidate:x);
  const inventory=buildAttachmentInventory({cases,quickCaptures:before.workspace.quickCaptures,imageIds:before.images.map(([key])=>key)});
  if(!equal(referenced(candidate),referenced(raw))||!equal(missingKeys(inventory),before.missing))fail("LIVE_ATTACHMENTS");
  const preview={caseId:raw.id,caseName:raw.name,baseRevision:raw.revision,changes,warnings:normalized.warnings};
  if(Buffer.byteLength(JSON.stringify(preview),"utf8")>1024*1024)invalid("Preview exceeds safe size. Split the update into smaller batches.");
  return {token:randomUUID(),baseDigest:logicalDigest(before),workspaceRevision:before.workspace.revision,raw,candidate,preview};
}

export async function commitLiveDelta(session,approved){
  const before=session.snapshot,raw=before.cases.find(x=>x.id===approved.raw.id);
  if(!raw||raw.privacyLock?.pin||!equal(raw,approved.raw)||before.workspace.revision!==approved.workspaceRevision||logicalDigest(before)!==approved.baseDigest)fail("LIVE_STALE");
  try{
    await session.vault.commitWorkspace({cases:[approved.candidate],images:[],expectedCases:[raw],workspace:before.workspace,expectedWorkspaceRevision:before.workspace.revision,commandId:randomUUID()});
    const snapshot=await describe(session.vault),persisted=snapshot.cases.find(x=>x.id===raw.id);
    if(!persisted||persisted.revision!==raw.revision+1||
      !equal({...approved.candidate,revision:persisted.revision},persisted)||
      !equal(snapshot.cases.filter(x=>x.id!==raw.id),before.cases.filter(x=>x.id!==raw.id))||
      !equal({...before.workspace,revision:before.workspace.revision+1},snapshot.workspace)||
      !equal(before.missing,snapshot.missing)||!equal(before.images,snapshot.images))fail("LIVE_UNCERTAIN");
    session.snapshot=snapshot;
    return {case:liveCaseView(persisted,snapshot.workspace),changeCount:approved.preview.changes.length};
  }catch{fail("LIVE_UNCERTAIN");}
}
