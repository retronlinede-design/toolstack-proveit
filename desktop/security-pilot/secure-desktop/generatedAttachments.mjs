// Disposable fixtures only. No arbitrary user-selected bytes enter this pilot.
import { createHash, randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { lstatSync, mkdtempSync, realpathSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import JSZip from "jszip";
const fail = code => { throw Object.assign(new Error(code), { code }); };
export const hashBytes = bytes => createHash("sha256").update(bytes).digest("hex");
export const MAX_ATTACHMENTS = 8;
const MAX_ORIGINALS = 100;
const marker = "PROVEIT-07B-SYNTHETIC";
const digest = data => hashBytes(data);
function pngChunk(type, data) {
  const name = Buffer.from(type), bytes = Buffer.concat([name,data]);
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const header = Buffer.alloc(4), end = Buffer.alloc(4);
  header.writeUInt32BE(data.length); end.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([header,bytes,end]);
}
function image() {
  const w = 256, h = 144, header = Buffer.alloc(13), pixels = Buffer.alloc(h*(1+w*3));
  header.writeUInt32BE(w); header.writeUInt32BE(h,4); header[8]=8; header[9]=2;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const offset=y*(1+w*3)+1+x*3, color=y<16||y>=h-16?[21,41,58]:[[21,117,127],[51,151,131],[237,187,86],[78,112,162]][Math.floor(x/64)];
    for(let i=0;i<3;i++)pixels[offset+i]=color[i];
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk("IHDR",header),pngChunk("tEXt",Buffer.from("Description\0"+marker)),pngChunk("IDAT",deflateSync(pixels)),pngChunk("IEND",Buffer.alloc(0))]);
}
function pdf() {
  const stream="BT /F1 20 Tf 44 740 Td (ProveIt generated PDF sample) Tj 0 -36 Td /F1 12 Tf ("+marker+") Tj ET\n";
  const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>","<< /Length "+Buffer.byteLength(stream)+" >>\nstream\n"+stream+"endstream"];
  let text="%PDF-1.4\n", offsets=[0];
  objects.forEach((value,i)=>{offsets.push(Buffer.byteLength(text)); text+=(i+1)+" 0 obj\n"+value+"\nendobj\n";});
  const start=Buffer.byteLength(text);
  text+="xref\n0 "+offsets.length+"\n0000000000 65535 f \n"+offsets.slice(1).map(offset=>String(offset).padStart(10,"0")+" 00000 n \n").join("")+"trailer\n<< /Size "+offsets.length+" /Root 1 0 R >>\nstartxref\n"+start+"\n%%EOF\n";
  return Buffer.from(text);
}
async function docx() {
  const zip=new JSZip(), opts={date:new Date("2026-01-15T12:00:00Z"),createFolders:false};
  zip.file("[Content_Types].xml",'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',opts);
  zip.file("_rels/.rels",'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',opts);
  zip.file("word/document.xml",'<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>'+marker+' generated Word document</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',opts);
  return zip.generateAsync({type:"nodebuffer",compression:"STORE",platform:"DOS"});
}
let fixturePromise;
async function fixtures() {
  fixturePromise ??= (async()=>[
    {name:"generated-test-image.png",mime:"image/png",bytes:image()},
    {name:"generated-test-report.pdf",mime:"application/pdf",bytes:pdf()},
    {name:"generated-test-note.txt",mime:"text/plain",bytes:Buffer.from(marker+"\nDisposable text original generated for ProveIt.\n")},
    {name:"generated-test-document.docx",mime:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",bytes:await docx()},
  ])();
  return fixturePromise;
}
const dataUrl = f => "data:"+f.mime+";base64,"+f.bytes.toString("base64");
export async function verifyGeneratedOriginal(id, original) {
  const url=original?.dataUrl;
  if (typeof url!=="string"||url.length>65536) fail("ORIGINAL_FAILED");
  if (id.startsWith("generated-07b-")) {
    if (!(await fixtures()).some(f=>dataUrl(f)===url)) fail("ORIGINAL_FAILED");
  } else if (!/^data:(text\/plain|application\/octet-stream);base64,/.test(url) ||
    !Buffer.from(url.split(",")[1],"base64").toString("utf8").startsWith("PROVEIT-06")) fail("ORIGINAL_FAILED");
  return {id,dataUrl:url,verified:true,sha256:digest(Buffer.from(url.split(",")[1],"base64"))};
}
// Picker receives a newly created sample folder only. Reject any other path
// before reading it; also reject altered samples and symlinks. No file paths
// or raw native filesystem authority are returned over IPC.
async function pickFixtures(pick) {
  const list=await fixtures(), root=mkdtempSync(join(realpathSync(tmpdir()),"proveit-generated-07b-files-"));
  try {
    const allowed=new Map(list.map(f=>[join(root,f.name),f]));
    for (const [path,f] of allowed) writeFileSync(path,f.bytes,{flag:"wx",mode:0o600});
    const selected=await pick({directory:root});
    if(!Array.isArray(selected)||selected.length>list.length||selected.some(p=>typeof p!=="string"||!allowed.has(resolve(p)))||new Set(selected.map(p=>resolve(p))).size!==selected.length)fail("TEST_FILE_ONLY");
    return selected.map(path=>{
      const absolute=resolve(path), f=allowed.get(absolute), stat=lstatSync(absolute);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==f.bytes.length||realpathSync(absolute)!==absolute)fail("TEST_FILE_ONLY");
      const bytes=readFileSync(absolute);
      if(!bytes.equals(f.bytes))fail("TEST_FILE_ONLY");
      return f;
    });
  } finally { rmSync(root,{recursive:true,force:true}); }
}
const key = context => JSON.stringify([context.caseId,context.baseRevision,context.recordType,context.recordId]);
// One bounded, memory-only draft per unlocked full-app window. Saving a record
// consumes only exact staged descriptors. Existing attachments are immutable.
export function createAttachmentDraft(pick=async()=>[]) {
  let owner=null;
  const pending=new Map();
  function clear(){owner=null;pending.clear();}
  async function stage(context, existingCount, originalCount) {
    if(owner!==key(context))clear();
    const chosen=await pickFixtures(pick);
    if(!chosen.length)return [];
    if(existingCount+pending.size+chosen.length>MAX_ATTACHMENTS||originalCount+pending.size+chosen.length>MAX_ORIGINALS)fail("ATTACHMENT_LIMIT");
    owner=key(context);
    return chosen.map(f=>{
      const id=randomUUID(), imageId="generated-07b-"+randomUUID(), createdAt=new Date().toISOString();
      const attachment={id,name:f.name,type:f.mime,mimeType:f.mime,size:f.bytes.length,kind:f.mime.startsWith("image/")?"image":"document",createdAt,storage:{type:"indexeddb",imageId}};
      pending.set(id,{attachment,original:{id:imageId,dataUrl:dataUrl(f),createdAt}});
      return structuredClone(attachment);
    });
  }
  function reconcile(context, existing, submitted) {
    if(!Array.isArray(submitted)||submitted.length>MAX_ATTACHMENTS||submitted.length<existing.length||!equal(submitted.slice(0,existing.length),existing))fail("ATTACHMENTS_DISABLED");
    const additions=submitted.slice(existing.length);
    if(!additions.length)return [];
    if(owner!==key(context)||new Set(additions.map(a=>a?.id)).size!==additions.length)fail("INVALID_ATTACHMENT");
    return additions.map(a=>{
      const staged=pending.get(a?.id);
      if(!staged||!equal(a,staged.attachment))fail("INVALID_ATTACHMENT");
      return staged.original;
    });
  }
  return Object.freeze({stage,reconcile,clear});
}
