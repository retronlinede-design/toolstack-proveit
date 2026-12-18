// Main-process-only attachment staging. Paths come only from the native picker.
// Read exact bytes into memory, never execute a document or write a plaintext copy.
import { randomUUID, createHash } from "node:crypto";
import { open, lstat, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
const fail=code=>{throw Object.assign(new Error(code),{code});};
const MiB=1024*1024;
const MAX_FILE=25*MiB, MAX_DRAFT=64*MiB, MAX_NEW=12;
const mime=Object.freeze({
  ".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".gif":"image/gif",".webp":"image/webp",
  ".pdf":"application/pdf",".txt":"text/plain",".eml":"message/rfc822",
  ".doc":"application/msword",".docx":"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls":"application/vnd.ms-excel",".xlsx":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv":"text/csv",
});
export const liveExtensions=Object.freeze(Object.keys(mime).map(x=>x.slice(1)));
const samePath=(a,b)=>process.platform==="win32"?a.toLowerCase()===b.toLowerCase():a===b;
const fingerprint=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs];
async function readFile(path){
  if(typeof path!=="string"||!isAbsolute(path)||!samePath(resolve(path),path))fail("LIVE_FILE");
  const name=basename(path),type=mime[extname(name).toLowerCase()];
  if(!type||!name||name.length>255||/[\x00-\x1f]/.test(name))fail("LIVE_FILE");
  const before=await lstat(path);
  if(!before.isFile()||before.isSymbolicLink()||!samePath(await realpath(path),path)||before.size<=0||before.size>MAX_FILE)fail("LIVE_FILE");
  const handle=await open(path,"r");
  try{
    if(!equal(fingerprint(await handle.stat()),fingerprint(before)))fail("LIVE_FILE");
    const bytes=Buffer.alloc(before.size);
    let offset=0;
    while(offset<bytes.length){
      const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);
      if(!bytesRead)fail("LIVE_FILE");offset+=bytesRead;
    }
    if(!equal(fingerprint(await handle.stat()),fingerprint(before)))fail("LIVE_FILE");
    return {name,type,bytes};
  }finally{await handle.close();}
}
const ownerKey=c=>JSON.stringify([c.caseId,c.baseRevision,c.recordType,c.recordId]);
export function createLiveDraft(picker=async()=>[]){
  let owner=null;
  const entries=new Map();
  function clear(){entries.clear();owner=null;}
  async function stage(context){
    if(owner!==ownerKey(context))clear();
    const paths=await picker();
    if(!Array.isArray(paths)||paths.length+entries.size>MAX_NEW||new Set(paths).size!==paths.length)fail("LIVE_LIMIT");
    let sum=[...entries.values()].reduce((n,x)=>n+x.attachment.size,0);
    const chosen=[];
    for(const path of paths){
      let file;
      try{file=await readFile(path);}catch(error){if(error.code==="LIVE_FILE")throw error;fail("LIVE_FILE");}
      sum+=file.bytes.length;if(sum>MAX_DRAFT)fail("LIVE_LIMIT");
      const createdAt=new Date().toISOString(),id=randomUUID(),imageId=randomUUID();
      const attachment={id,name:file.name,type:file.type,mimeType:file.type,size:file.bytes.length,kind:file.type.startsWith("image/")?"image":"document",createdAt,storage:{type:"indexeddb",imageId}};
      const original={id:imageId,createdAt,dataUrl:"data:"+file.type+";base64,"+file.bytes.toString("base64")};
      chosen.push({attachment,original,sha256:createHash("sha256").update(file.bytes).digest("hex")});
    }
    owner=ownerKey(context);
    for(const item of chosen)entries.set(item.attachment.id,item);
    return chosen.map(x=>structuredClone(x.attachment));
  }
  function reconcile(context,existing,submitted){
    if(!Array.isArray(submitted)||submitted.length<existing.length||!equal(existing,submitted.slice(0,existing.length)))fail("LIVE_ATTACHMENTS");
    const extra=submitted.slice(existing.length);
    if(!extra.length)return [];
    if(owner!==ownerKey(context)||extra.length>MAX_NEW||new Set(extra.map(x=>x?.id)).size!==extra.length)fail("LIVE_ATTACHMENTS");
    return extra.map(x=>{const entry=entries.get(x?.id);if(!entry||!equal(x,entry.attachment))fail("LIVE_ATTACHMENTS");return entry;});
  }
  return Object.freeze({stage,reconcile,clear});
}
