// Named organization operations for the live workspace. Existing cases
// are patched from native raw records, never replaced by renderer objects.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { normalizeCase } from "../../../src/domain/caseDomain.js";
import { describe } from "./migrationCandidate.mjs";
import { liveCaseView } from "./liveRecords.mjs";

const fail=code=>{throw Object.assign(new Error(code),{code});};
const plain=v=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const exact=(v,keys)=>plain(v)&&Object.keys(v).sort().join(",")===[...keys].sort().join(",");
const text=(v,max)=>typeof v==="string"&&v.length<=max&&!v.includes("\0");
const id=v=>text(v,512)&&!!v.trim()&&!/[\x00-\x1f]/.test(v);
const name=v=>text(v,240)&&!!v.trim()&&!/[\x00-\x1f]/.test(v);
const revision=v=>Number.isSafeInteger(v)&&v>=1;
export function validateLiveOrganization(args){
  if(args.length!==2)fail("LIVE_REQUEST");
  const [action,p]=args;
  if(action==="case"){
    if(!exact(p,["caseId","baseRevision","input"]))fail("LIVE_REQUEST");
    if(p.caseId===null){
      if(p.baseRevision!==null||!exact(p.input,["name","category","notes","description"])||
         !name(p.input.name)||!name(p.input.category)||!text(p.input.notes,64000)||!text(p.input.description,64000))fail("LIVE_REQUEST");
    }else if(!id(p.caseId)||!revision(p.baseRevision)||!exact(p.input,["name"])||!name(p.input.name))fail("LIVE_REQUEST");
  }else if(action==="folder"){
    if(!exact(p,["folderId","expectedName","input"])||!exact(p.input,["name"])||!name(p.input.name)||
       (p.folderId===null?p.expectedName!==null:(!id(p.folderId)||!text(p.expectedName,2000))))fail("LIVE_REQUEST");
  }else if(action==="assignFolder"){
    if(!exact(p,["caseId","baseRevision","folderId"])||!id(p.caseId)||!revision(p.baseRevision)||
       !(p.folderId===null||id(p.folderId)))fail("LIVE_REQUEST");
  }else fail("LIVE_REQUEST");
}
export async function executeLiveOrganization(session,...args){
  if(session?.paths?.marker?.purpose!=="live")fail("LIVE_REQUEST");
  validateLiveOrganization(args);
  const [action,p]=args,before=session.snapshot,now=new Date().toISOString();
  const oldWorkspace=before.workspace;
  let workspace=oldWorkspace,prior,next;
  if(action==="folder"){
    const matches=oldWorkspace.folders.filter(f=>f.id===p.folderId);
    if(p.folderId!==null&&(matches.length!==1||String(matches[0].name).trim()!==p.expectedName))fail("LIVE_STALE");
    const folder=matches[0],label=p.input.name.trim();
    if(folder?.name===label)return {workspace:{folders:structuredClone(oldWorkspace.folders)}};
    if(oldWorkspace.folders.some(f=>f.id!==p.folderId&&String(f.name).trim().toLowerCase()===label.toLowerCase()))fail("LIVE_FOLDER_NAME");
    const folders=folder?oldWorkspace.folders.map(f=>f.id===folder.id?{...f,name:label,updatedAt:now}:f):
      [...oldWorkspace.folders,{id:randomUUID(),name:label,description:"",color:"",createdAt:now,updatedAt:now}];
    workspace={...oldWorkspace,folders};
  }else if(action==="case"&&p.caseId===null){
    next=normalizeCase({id:randomUUID(),name:p.input.name.trim(),category:p.input.category.trim(),notes:p.input.notes,
      description:p.input.description,status:"open",folderId:null,createdAt:now,updatedAt:now});
  }else{
    prior=before.cases.find(c=>c.id===p.caseId);
    if(!prior||prior.revision!==p.baseRevision)fail("LIVE_STALE");
    if(prior.privacyLock?.pin)fail("LIVE_PIN");
    if(action==="case"){
      const label=p.input.name.trim();
      if(prior.name===label)return {case:liveCaseView(prior,oldWorkspace)};
      next={...prior,name:label,updatedAt:now};
    }else{
      if(p.folderId!==null&&oldWorkspace.folders.filter(f=>f.id===p.folderId).length!==1)fail("LIVE_FOLDER");
      if((prior.folderId??null)===p.folderId)return {case:liveCaseView(prior,oldWorkspace)};
      next={...prior,folderId:p.folderId,updatedAt:now};
    }
  }
  try{
    await session.vault.commitWorkspace({cases:next?[next]:[],expectedCases:prior?[prior]:[],
      workspace,expectedWorkspaceRevision:oldWorkspace.revision,commandId:randomUUID()});
    const after=await describe(session.vault),persisted=next&&after.cases.find(c=>c.id===next.id);
    if(!equal({...workspace,revision:oldWorkspace.revision+1},after.workspace)||
       !equal(before.cases.filter(c=>c.id!==next?.id),after.cases.filter(c=>c.id!==next?.id))||
       !equal(before.images,after.images)||!equal(before.missing,after.missing)||
       (next&&(!persisted||persisted.revision!==(prior?.revision??0)+1||!equal({...next,revision:persisted.revision},persisted))))fail("LIVE_UNCERTAIN");
    session.snapshot=after;
    if(next)return {case:liveCaseView(persisted,after.workspace)};
    return {workspace:{folders:structuredClone(after.workspace.folders)}};
  }catch{fail("LIVE_UNCERTAIN");}
}
