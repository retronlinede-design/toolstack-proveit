// Real-record write boundary. A record form is an intent, not a replacement
// case. Only changed supported fields, new originals and explicit reciprocal
// links are written; native raw legacy/unknown fields remain intact.
import { randomUUID,createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { normalizeStoredCase } from "../../../src/domain/caseNormalization.js";
import { normalizeRecord,normalizeDocumentEntry,normalizeLedgerEntry,normalizeParty,PARTY_ENTITY_TYPES,PARTY_ROLES,PARTY_STATUSES,PARTY_CONFIDENTIALITY_LEVELS } from "../../../src/domain/caseDomain.js";
import { formToPartyInput,partyToForm } from "../../../src/components/caseDetail/partiesViewHelpers.js";
import { liveRecordFields } from "../../../src/platform/liveRecordFields.js";
import { collectEmbeddedCaseImageIds,buildAttachmentInventory } from "../../../src/storage/attachmentInventory.js";
import { describe } from "./migrationCandidate.mjs";

const fail=code=>{throw Object.assign(new Error(code),{code});};
const plain=v=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,keys)=>plain(v)&&Object.keys(v).sort().join(",")===[...keys].sort().join(",");
const id=v=>typeof v==="string"&&v.length>0&&v.length<=512&&!/[\x00-\x1f]/.test(v);
const list=v=>Array.isArray(v)?v:[];
const texts=new Set(["title","date","description","notes","status","sequenceGroup","sequenceGroupId","evidenceStatus","importance","relevance","reviewNotes","evidenceRole","evidenceType","functionSummary","sourceType","capturedAt","strategyType","objective","rationale","desiredOutcome","priority","reviewDate","decisionStatus","ownerPartyId"]);
const links=new Set(["linkedRecordIds","linkedPartyIds","linkedIncidentIds","linkedEvidenceIds","usedIn","goalIds"]);
const strategyLists=new Set(["assumptions","risks","nextSteps"]);
const strategyOptions={strategyType:["","objective","argument","action","risk","decision","question"],priority:["","low","medium","high","critical"],decisionStatus:["","proposed","approved","rejected","completed"],status:["open","archived"]};
const safeString=(v,max=64000)=>typeof v==="string"&&v.length<=max&&!/^data:[^,]*;base64,/i.test(v);
const linkList=v=>Array.isArray(v)&&v.length<=1000&&v.every(id)&&new Set(v).size===v.length;
const validDate=v=>v===""||(/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v);
const fingerprint=v=>createHash("sha256").update(v).digest("hex");
function attachments(raw){
  const result=[];
  // The reader can show both historic attachment aliases; never replace one
  // with the other in the native write. Identical descriptors appear once.
  for(const a of [...list(raw?.attachments),...list(raw?.availability?.digital?.files)]){
    if(!a||typeof a!=="object")continue;
    if(!result.some(x=>equal(a,x)))result.push(a);
  }
  return result;
}
export function liveCaseView(raw,workspace){
  const view=normalizeStoredCase(structuredClone(raw),{sequenceGroupMeta:workspace.sequenceGroupMeta?.[raw.id]||{}});
  for(const type of ["incidents","evidence","documents","strategy"]){
    for(const row of view[type]){
      const stored=list(raw[type]).find(x=>x.id===row.id);
      if(!stored)continue;
      row.attachments=attachments(stored);
      if(type==="evidence")row.availability.digital={...row.availability.digital,files:row.attachments,hasDigital:row.attachments.length>0||row.availability.digital.hasDigital};
    }
  }
  return view;
}
export function validateLiveArgs(action,args){
  if(action==="copyContext"){
    const p=args[0];
    if(args.length!==1||!exact(p,["caseId","baseRevision"])||!id(p.caseId)||!Number.isSafeInteger(p.baseRevision)||p.baseRevision<1)fail("LIVE_REQUEST");
    return;
  }
  if(!["snapshot","original","stage","record","discard"].includes(action)||args.length!==(["original","stage","record"].includes(action)?1:0))fail("LIVE_REQUEST");
  if(action==="original"&&!id(args[0]))fail("LIVE_REQUEST");
  if(action!=="stage"&&action!=="record")return;
  const p=args[0],keys=["caseId","recordType","recordId","baseRevision",...(action==="record"?["input"]:[])];
  if(!exact(p,keys)||!id(p.caseId)||!(p.recordId===null||id(p.recordId))||
     !Number.isSafeInteger(p.baseRevision)||p.baseRevision<1||!Object.hasOwn(liveRecordFields,p.recordType))fail("LIVE_REQUEST");
  if(action==="stage"&&["parties","ledger"].includes(p.recordType))fail("LIVE_REQUEST");
  if(action!=="record")return;
  const input=p.input;
  if(p.recordType==="ledger"){
    validateLedgerInput(input);
    return;
  }
  if(p.recordType==="documents"||p.recordType==="parties"){
    validateSupplementalInput(p.recordType,input);
    return;
  }
  if(!plain(input)||Object.keys(input).some(k=>!liveRecordFields[p.recordType].includes(k))||
     !safeString(input.title,512)||!input.title.trim()||!Array.isArray(input.attachments)||input.attachments.length>1500||
     JSON.stringify(input).length>2*1024*1024)fail("LIVE_REQUEST");
  for(const [k,v] of Object.entries(input)){
    if(texts.has(k)&&!safeString(v))fail("LIVE_REQUEST");
    if(links.has(k)&&!linkList(v))fail("LIVE_REQUEST");
    if(k==="isMilestone"&&typeof v!=="boolean")fail("LIVE_REQUEST");
    if(strategyLists.has(k)&&(!Array.isArray(v)||v.length>100||v.some(x=>!safeString(x,16000))))fail("LIVE_REQUEST");
    if(k==="date"||k==="capturedAt"){if(!validDate(v))fail("LIVE_REQUEST");}
    if(k==="linkedIncidentRefs"&&(!Array.isArray(v)||v.length>1000||v.some(x=>!exact(x,["incidentId","type"])||!id(x.incidentId)||!["CAUSES","RELATED_TO"].includes(x.type))))fail("LIVE_REQUEST");
    if(k==="locations"&&(!Array.isArray(v)||v.length>100||v.some(x=>!plain(x)||!["physical","external_digital"].includes(x.type)||Object.keys(x).some(key=>!["type","label","reference","coverage","notes","physicalState"].includes(key))||Object.values(x).some(value=>!safeString(value,16000))||(Object.hasOwn(x,"physicalState")&&!["","original","copy"].includes(x.physicalState)))))fail("LIVE_REQUEST");
    if(k==="physical"&&(!exact(v,["hasOriginal","location","notes"])||typeof v.hasOriginal!=="boolean"||!safeString(v.location,4096)||!safeString(v.notes)))fail("LIVE_REQUEST");
  }
}
const ledgerOptions={
  category:["rent","installment","deposit","furniture","repair","utility","legal","other"],
  status:["planned","paid","part-paid","unpaid","disputed","refunded"],
  proofStatus:["missing","partial","confirmed"],
};
const ledgerAmounts=new Set(["expectedAmount","paidAmount"]);
const validAmount=value=>(typeof value==="number"||(typeof value==="string"&&(value===""||/^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/.test(value))&&value.length<=32))&&
  Number.isFinite(Number(value))&&Math.abs(Number(value))<=Number.MAX_SAFE_INTEGER/100;
function validateLedgerInput(input){
  if(!plain(input)||Object.keys(input).some(key=>!liveRecordFields.ledger.includes(key))||
    !safeString(input.label,512)||!input.label.trim()||JSON.stringify(input).length>2*1024*1024)fail("LIVE_REQUEST");
  for(const [key,value] of Object.entries(input)){
    if(ledgerAmounts.has(key)){if(!validAmount(value))fail("LIVE_REQUEST");}
    else if(links.has(key)){if(!linkList(value))fail("LIVE_REQUEST");}
    else if(!safeString(value))fail("LIVE_REQUEST");
  }
}
function manualLedgerRecord(input,existing,view,targetId,now){
  // Tracking-derived payments must be changed in the source tracking record, not here.
  if(existing&&(existing.sourceTrackingRecordId||/__derived__\d+$/.test(existing.id)))fail("LIVE_TRACKING");
  for(const [key,allowed] of Object.entries(ledgerOptions)){
    if(Object.hasOwn(input,key)&&input[key]!==view?.[key]&&!allowed.includes(input[key]))fail("LIVE_REQUEST");
  }
  if(Object.hasOwn(input,"paymentDate")&&input.paymentDate!==view?.paymentDate&&!validDate(input.paymentDate))fail("LIVE_REQUEST");
  const normalized=normalizeLedgerEntry({...view,...input,label:input.label===view?.label?input.label:input.label.trim(),id:targetId,createdAt:view?.createdAt||now,updatedAt:now});
  if(!existing)return normalized;
  const record={...existing};
  let amountsChanged=false;
  for(const [key,value] of Object.entries(input)){
    if(equal(view[key],value)||equal(view[key],normalized[key]))continue;
    record[key]=normalized[key];
    if(ledgerAmounts.has(key))amountsChanged=true;
  }
  if(amountsChanged){
    if(!Number.isFinite(normalized.differenceAmount))fail("LIVE_REQUEST");
    record.differenceAmount=normalized.differenceAmount;
  }
  return record;
}
const documentCategories=["legal","medical","financial","correspondence","other"];
const partyEnums={entityType:PARTY_ENTITY_TYPES,status:PARTY_STATUSES,confidentiality:PARTY_CONFIDENTIALITY_LEVELS};
function validateSupplementalInput(type,input){
  const party=type==="parties",name=party?"displayName":"title";
  if(!plain(input)||Object.keys(input).some(k=>!liveRecordFields[type].includes(k))||
    !safeString(input[name],512)||!input[name].trim()||
    JSON.stringify(input).length>2*1024*1024)fail("LIVE_REQUEST");
  if(!party&&(!Array.isArray(input.attachments)||input.attachments.length>1500))fail("LIVE_REQUEST");
  for(const [key,value] of Object.entries(input)){
    if(key==="attachments")continue;
    if(key==="contact"){
      if(!plain(value)||Object.keys(value).some(k=>!["email","phone","website"].includes(k))||
        Object.values(value).some(v=>!safeString(v,4096)))fail("LIVE_REQUEST");
    }else if(["linkedRecordIds","linkedPartyIds","aliases","roles","tags"].includes(key)){
      if(!linkList(value)||(key==="roles"&&value.some(role=>!PARTY_ROLES.includes(role))))fail("LIVE_REQUEST");
    }else if(!safeString(value,key==="textContent"?1024*1024:64000))fail("LIVE_REQUEST");
    if(party&&Object.hasOwn(partyEnums,key)&&!partyEnums[key].includes(value))fail("LIVE_REQUEST");
  }
}
const tracking=record=>typeof record?.textContent==="string"&&record.textContent.includes("[TRACK RECORD]");
function supplementalRecord(type,input,existing,view,targetId,now,added){
  if(type==="documents"){
    // Tracking records have their own structured-format workflow. A standard
    // document edit must never turn one into another or rewrite its table.
    if(tracking(existing)||tracking(input))fail("LIVE_TRACKING");
    if((!view||!equal(input.category,view.category))&&Object.hasOwn(input,"category")&&!documentCategories.includes(input.category))fail("LIVE_REQUEST");
    if((!view||!equal(input.documentDate,view.documentDate))&&Object.hasOwn(input,"documentDate")&&!validDate(input.documentDate))fail("LIVE_REQUEST");
    const fields={...input};
    if(!view||input.title!==view.title)fields.title=input.title.trim();
    for(const key of ["attachments","sequenceGroup","sequenceGroupId"])delete fields[key];
    const normalized=normalizeDocumentEntry({...view,...fields,id:targetId,createdAt:view?.createdAt||now,updatedAt:now,attachments:added.map(x=>x.attachment)});
    if(!existing)return normalized;
    const record={...existing};
    for(const key of Object.keys(fields))if(!equal(view[key],fields[key])&&!equal(view[key],normalized[key]))record[key]=normalized[key];
    if(added.length)record.attachments=[...list(existing.attachments),...added.map(x=>x.attachment)];
    return record;
  }
  // The actual Party form only exposes email, phone and website; its roundtrip
  // also splits comma-separated tags/aliases. Compare to the form projection,
  // not the raw row, so an unrelated edit does not "repair" legacy values.
  const baseline=view?formToPartyInput(partyToForm(view)):null;
  const normalized=normalizeParty({...input,id:targetId,createdAt:view?.createdAt||now,updatedAt:now});
  if(!existing)return normalized;
  const record={...existing};
  for(const key of Object.keys(input)){
    if(key==="contact"){
      for(const field of Object.keys(input.contact)){
        if(equal(baseline.contact[field],input.contact[field])||equal(baseline.contact[field],normalized.contact[field]))continue;
        if(existing.contact!=null&&!plain(existing.contact))fail("LIVE_REQUEST");
        record.contact={...record.contact,[field]:normalized.contact[field]};
      }
    }else if(!equal(baseline[key],input[key])&&!equal(baseline[key],normalized[key]))record[key]=normalized[key];
  }
  return record;
}
function contextFor(session,p){
  const raw=session.snapshot.cases.find(x=>x.id===p.caseId);
  if(!raw||raw.revision!==p.baseRevision)fail("LIVE_STALE");
  // Existing PINs are a separate UI privacy feature. Until native per-case
  // authentication is wired, refuse mutations on any case with that lock.
  if(raw.privacyLock?.pin)fail("LIVE_PIN");
  const matching=p.recordId===null?[]:list(raw[p.recordType]).filter(x=>x?.id===p.recordId);
  if(p.recordId!==null&&matching.length!==1)fail("LIVE_REQUEST");
  const existing=matching[0]||null;
  const view=existing?liveCaseView(raw,session.snapshot.workspace)[p.recordType].find(x=>x.id===existing.id):null;
  if(existing&&!view)fail("LIVE_REQUEST");
  return {raw,existing,view};
}
const ids=(raw,type)=>list(raw[type]).map(x=>x.id);
function validateLinks(raw,view,input,type,recordId){
  const sets={linkedRecordIds:new Set(["incidents","evidence","documents","ledger","strategy","watchItems"].flatMap(t=>ids(raw,t))),
    linkedPartyIds:new Set(ids(raw,"parties")),linkedIncidentIds:new Set(ids(raw,"incidents")),linkedEvidenceIds:new Set(ids(raw,"evidence"))};
  for(const [key,allowed] of Object.entries(sets)){
    for(const value of list(input[key]))if(!list(view?.[key]).includes(value)&&(!allowed.has(value)||value===recordId))fail("LIVE_LINK");
  }
  if(type==="strategy"){
    for(const [key,allowed] of Object.entries(strategyOptions)){
      if(Object.hasOwn(input,key)&&input[key]!==view?.[key]&&!allowed.includes(input[key]))fail("LIVE_REQUEST");
    }
    if(Object.hasOwn(input,"reviewDate")&&input.reviewDate!==view?.reviewDate&&!validDate(input.reviewDate))fail("LIVE_REQUEST");
    if(input.ownerPartyId&&input.ownerPartyId!==view?.ownerPartyId&&!sets.linkedPartyIds.has(input.ownerPartyId))fail("LIVE_LINK");
    const goals=new Set(ids(raw,"goals"));
    for(const goalId of list(input.goalIds))if(!list(view?.goalIds).includes(goalId)&&!goals.has(goalId))fail("LIVE_LINK");
  }
  if(type==="incidents")for(const ref of list(input.linkedIncidentRefs)){
    if(!list(view?.linkedIncidentRefs).some(x=>equal(x,ref))&&(!sets.linkedIncidentIds.has(ref.incidentId)||ref.incidentId===recordId))fail("LIVE_LINK");
  }
}
const missingKeys=inventory=>inventory.missingReferences.map(r=>JSON.stringify([r.caseId,r.recordType,r.recordId,r.attachmentId,r.imageId,r.location])).sort();
const referenced=x=>[...collectEmbeddedCaseImageIds(x)].sort();
function setReciprocal(raw,next,view,record,type,now){
  // Only link membership that this form explicitly changes; do not repair
  // historical discrepancies elsewhere during an ordinary edit.
  const forward=type==="incidents"?"linkedEvidenceIds":"linkedIncidentIds";
  const reverse=type==="incidents"?"linkedIncidentIds":"linkedEvidenceIds";
  const opposite=type==="incidents"?"evidence":"incidents";
  const prior=new Set(list(view?.[forward])),after=new Set(list(record[forward]));
  const changed=new Set([...prior,...after].filter(x=>prior.has(x)!==after.has(x)));
  if(!changed.size)return;
  next[opposite]=list(raw[opposite]).map(row=>{
    if(!changed.has(row.id))return row;
    const old=list(row[reverse]);
    const links=after.has(row.id)?[...new Set([...old,record.id])]:old.filter(x=>x!==record.id);
    return equal(old,links)?row:{...row,[reverse]:links,updatedAt:now};
  });
}
export async function executeLiveRecord(session,draft,action,p){
  if(session?.paths?.marker?.purpose!=="live")fail("LIVE_REQUEST");
  validateLiveArgs(action,action==="discard"?[]:[p]);
  if(action==="discard"){draft.clear();return {discarded:true};}
  const {raw,existing,view}=contextFor(session,p),type=p.recordType;
  if(action==="stage"){if(type==="documents"&&tracking(existing))fail("LIVE_TRACKING");return {attachments:await draft.stage(p)};}
  if(action!=="record")fail("LIVE_REQUEST");
  const input=p.input,added=["parties","ledger"].includes(type)?[]:draft.reconcile(p,attachments(existing),input.attachments);
  const targetId=existing?.id||randomUUID(),now=new Date().toISOString();
  validateLinks(raw,view,input,type,targetId);
  // Group/issue membership is a distinct workflow, not an ordinary record edit.
  for(const key of ["sequenceGroup","sequenceGroupId"]){
    if(Object.hasOwn(input,key)&&(input[key]||"")!==(view?.[key]||""))fail("LIVE_GROUP");
  }
  if(type==="documents"||type==="parties"||type==="ledger"){
    if(!Array.isArray(raw[type])&&raw[type]!=null)fail("LIVE_REQUEST");
    const record=type==="ledger"?manualLedgerRecord(input,existing,view,targetId,now):supplementalRecord(type,input,existing,view,targetId,now,added);
    if(existing&&equal(record,existing)){draft.clear();return {case:liveCaseView(raw,session.snapshot.workspace),recordId:targetId};}
    if(existing){record.updatedAt=now;record.edited=true;}
    const next={...raw,[type]:existing?list(raw[type]).map(x=>x.id===targetId?record:x):[...list(raw[type]),record],updatedAt:now};
    return commitRecordChange(session,draft,raw,next,targetId,added);
  }
  const fields={...input};
  if(!view||fields.title!==view.title)fields.title=fields.title.trim();
  delete fields.attachments;delete fields.physical;
  delete fields.sequenceGroup;delete fields.sequenceGroupId;
  // Normalize only the selected record, and patch changed canonical fields
  // back onto the lossless raw record. New records get canonical defaults.
  const nextNormalized=normalizeRecord({...view,...fields,id:targetId,
    ...(input.date&&(!view||(input.date!==view.date&&(!view.eventDate||view.eventDate===view.date)))?{eventDate:input.date}:{}),
    createdAt:view?.createdAt||now,updatedAt:now,description:fields.description??view?.description??"",notes:fields.notes??view?.notes??"",
    attachments:input.attachments,
    ...(type==="evidence"?{availability:{physical:input.physical||view?.availability?.physical||{},digital:{hasDigital:input.attachments.length>0,files:input.attachments}}}:{}),
  },type);
  let record;
  if(existing){
    record={...existing};
    for(const key of Object.keys(fields))if(!equal(view[key],fields[key])&&!equal(view[key],nextNormalized[key])&&Object.hasOwn(nextNormalized,key))record[key]=nextNormalized[key];
    if(input.date&&input.date!==view.date&&(!view.eventDate||view.eventDate===view.date))record.eventDate=nextNormalized.eventDate;
    if(type==="evidence"&&input.physical&&!equal(input.physical,view.availability?.physical)){
      record.availability={...existing.availability,physical:{...existing.availability?.physical,...input.physical}};
    }
    if(added.length){
      const nextFiles=added.map(x=>x.attachment);
      record.attachments=[...list(existing.attachments),...nextFiles];
      if(type==="evidence")record.availability={...record.availability,digital:{...existing.availability?.digital,hasDigital:true,files:[...list(existing.availability?.digital?.files),...nextFiles]}};
    }
    if(equal(record,existing)){draft.clear();return {case:liveCaseView(raw,session.snapshot.workspace),recordId:targetId};}
    record.updatedAt=now;record.edited=true;
  }else{
    record={...nextNormalized,attachments:added.map(x=>x.attachment)};
    if(type==="evidence")record.availability.digital={hasDigital:record.attachments.length>0,files:record.attachments};
  }
  const next={...raw,[type]:existing?list(raw[type]).map(x=>x.id===targetId?record:x):[record,...list(raw[type])],updatedAt:now};
  if(type==="incidents"||type==="evidence")setReciprocal(raw,next,view,nextNormalized,type,now);
  return commitRecordChange(session,draft,raw,next,targetId,added);
}
async function commitRecordChange(session,draft,raw,next,targetId,added){
  const before=session.snapshot;
  const cases=before.cases.map(x=>x.id===raw.id?next:x),images=added.map(x=>({...x.original,evidenceId:targetId}));
  const imageIds=[...before.images.map(([id])=>id),...images.map(x=>x.id)];
  if(!equal(referenced(next),[...new Set([...referenced(raw),...images.map(x=>x.id)])].sort()))fail("LIVE_ATTACHMENTS");
  const inventory=buildAttachmentInventory({cases,quickCaptures:before.workspace.quickCaptures,imageIds});
  if(!equal(missingKeys(inventory),before.missing))fail("LIVE_ATTACHMENTS");
  // After invoking a write, an unexpected failure has uncertain commit status:
  // caller locks the session. Reopen to reconcile, never blindly retry.
  try{
    await session.vault.commitWorkspace({cases:[next],images,expectedCases:[raw],workspace:before.workspace,expectedWorkspaceRevision:before.workspace.revision,commandId:randomUUID()});
    const snapshot=await describe(session.vault),persisted=snapshot.cases.find(x=>x.id===raw.id);
    if(!persisted||persisted.revision!==raw.revision+1||
      !equal({...next,revision:persisted.revision},persisted)||
      !equal(snapshot.cases.filter(x=>x.id!==raw.id),before.cases.filter(x=>x.id!==raw.id))||
      !equal({...before.workspace,revision:before.workspace.revision+1},snapshot.workspace)||
      !equal(before.missing,snapshot.missing)||
      !equal(snapshot.images.filter(([id])=>!images.some(x=>x.id===id)),before.images)||
      snapshot.images.length!==before.images.length+images.length)fail("LIVE_UNCERTAIN");
    for(const x of added){
      const saved=await session.vault.repository.getImageById(x.original.id);
      if(saved?.dataUrl!==x.original.dataUrl||fingerprint(Buffer.from(saved.dataUrl.split(",")[1],"base64"))!==x.sha256)fail("LIVE_UNCERTAIN");
    }
    session.snapshot=snapshot;draft.clear();return {case:liveCaseView(persisted,snapshot.workspace),recordId:targetId};
  }catch{fail("LIVE_UNCERTAIN");}
}
