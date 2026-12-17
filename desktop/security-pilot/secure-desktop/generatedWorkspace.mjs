// Named, bounded case and workspace commands. Synthetic IDs only; no
// unrestricted renderer case replacement, deletion or filesystem authority.
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { normalizeStoredCase } from "../../../src/domain/caseNormalization.js";
import { validateStoredCaseForNormalization } from "../../../src/backup/importPreflight.js";
import { CASE_ID } from "./caseWorkspace.mjs";
const fail=code=>{throw Object.assign(new Error(code),{code});};
export const MAX_CASES=5;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export function isGeneratedCaseId(id) { return id===CASE_ID || (typeof id==="string"&&id.startsWith("generated-07c-case-")&&uuid.test(id.slice(19))); }
const validFolder=id=>typeof id==="string"&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);
const isText=(v,max=16000)=>typeof v==="string"&&v.length<=max&&!/^data:[^,]*;base64,/i.test(v);
const testTitle=v=>isText(v,200)&&/^(Generated|Test)\b/i.test(v.trim());
const plain=v=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const keys=(p,allowed)=>plain(p)&&Object.keys(p).sort().join(",")===allowed;
export const MANAGEMENT_ACTIONS=["case","folder","assignFolder","navigation"];
const validRevision=v=>Number.isSafeInteger(v)&&v>=1;
const tabs=new Set(["overview","parties","incidents","evidence","watch","documents","records","ledger","timeline","ai-workspace","generate-report","strategy"]);
export function validateManagementArgs(action,args) {
  if(!MANAGEMENT_ACTIONS.includes(action)||args.length!==1)fail("INVALID_REQUEST");
  const p=args[0];
  if(action==="case") {
    if(!keys(p,"baseRevision,caseId,input")||!(p.caseId===null?p.baseRevision===null:isGeneratedCaseId(p.caseId)&&validRevision(p.baseRevision))||
       !keys(p.input,"category,description,name,notes")||!testTitle(p.input.name)||!isText(p.input.category,100)||!isText(p.input.description)||!isText(p.input.notes))fail("INVALID_REQUEST");
  } else if(action==="folder") {
    if(!keys(p,"folderId,input")||!(p.folderId===null||validFolder(p.folderId))||!plain(p.input)||Object.keys(p.input).length===0||Object.keys(p.input).some(k=>!["name","description","color"].includes(k))||
      (p.folderId===null&&!keys(p.input,"color,description,name"))||
      (Object.hasOwn(p.input,"name")&&!testTitle(p.input.name))||
      (Object.hasOwn(p.input,"description")&&!isText(p.input.description,1000))||
      (Object.hasOwn(p.input,"color")&&(!isText(p.input.color,50)||!(/^$|^#[0-9a-f]{6}$/i.test(p.input.color)))))fail("INVALID_REQUEST");
  } else if(action==="assignFolder") {
    if(!keys(p,"baseRevision,caseId,folderId")||!isGeneratedCaseId(p.caseId)||!validRevision(p.baseRevision)||!(p.folderId===null||validFolder(p.folderId)))fail("INVALID_REQUEST");
  } else if(!keys(p,"activeTab,selectedCaseId")||!(p.selectedCaseId===null||isGeneratedCaseId(p.selectedCaseId))||!tabs.has(p.activeTab))fail("INVALID_REQUEST");
}
export async function readGeneratedCases(vault) {
  const cases=await vault.repository.getAllCases();
  if(cases.length>MAX_CASES||new Set(cases.map(c=>c.id)).size!==cases.length||cases.some(c=>!isGeneratedCaseId(c.id)||!testTitle(c.name)||!validateStoredCaseForNormalization(c).ok))fail("INVALID_WORKSPACE");
  return cases;
}
const currentCase=(cases,p)=>{
  const item=cases.find(c=>c.id===p.caseId);
  if(!item)fail("INVALID_REQUEST");
  if(item.revision!==p.baseRevision)fail("STALE_REVISION");
  return item;
};
async function commitCase(vault,candidate) {
  await vault.repository.saveCase(candidate,{commandId:randomUUID()});
  const persisted=(await readGeneratedCases(vault)).find(c=>c.id===candidate.id);
  if(!equal(candidate,persisted))fail("CHECK_FAILED");
  return {case:persisted};
}
async function commitWorkspace(vault,state,next) {
  if(equal(state,next))return {workspace:state};
  await vault.commitWorkspace({workspace:next,expectedWorkspaceRevision:state.revision,commandId:randomUUID()});
  const persisted=vault.readWorkspace();
  if(!equal(persisted,{...next,revision:state.revision+1}))fail("CHECK_FAILED");
  return {workspace:persisted};
}
export async function executeManagementAction(vault,action,p) {
  validateManagementArgs(action,[p]);
  const cases=await readGeneratedCases(vault), state=vault.readWorkspace();
  if(action==="case") {
    const {name,category,notes,description}=p.input;
    const metadata={name:name.trim(),category:category.trim()||"general",notes,description};
    if(p.caseId!==null)return commitCase(vault,{...currentCase(cases,p),...metadata,updatedAt:new Date().toISOString()});
    if(cases.length>=MAX_CASES)fail("SAMPLE_LIMIT");
    const now=new Date().toISOString();
    const candidate=normalizeStoredCase({id:"generated-07c-case-"+randomUUID(),...metadata,status:"open",folderId:null,createdAt:now,updatedAt:now,
      incidents:[],evidence:[],documents:[],parties:[],strategy:[],ledger:[],tasks:[],watchItems:[],issues:[],goals:[]});
    return commitCase(vault,candidate);
  }
  if(action==="assignFolder") {
    if(p.folderId!==null&&!state.folders.some(f=>f.id===p.folderId))fail("INVALID_REQUEST");
    return commitCase(vault,{...currentCase(cases,p),folderId:p.folderId,updatedAt:new Date().toISOString()});
  }
  if(action==="folder") {
    const now=new Date().toISOString(), input={...p.input,...(Object.hasOwn(p.input,"name")?{name:p.input.name.trim()}:{}),updatedAt:now};
    let folders;
    if(p.folderId===null) {
      if(state.folders.length>=20)fail("SAMPLE_LIMIT");
      folders=[...state.folders,{id:"generated-07c-folder-"+randomUUID(),...input,createdAt:now}];
    } else {
      if(!state.folders.some(f=>f.id===p.folderId))fail("INVALID_REQUEST");
      folders=state.folders.map(f=>f.id===p.folderId?{...f,...input}:f);
    }
    return commitWorkspace(vault,state,{...state,folders});
  }
  if(p.selectedCaseId!==null&&!cases.some(c=>c.id===p.selectedCaseId))fail("INVALID_REQUEST");
  return commitWorkspace(vault,state,{...state,selectedCaseId:p.selectedCaseId,activeTab:p.activeTab});
}
