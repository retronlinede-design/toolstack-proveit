import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm, stat, truncate, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildFullBackupAllPayload } from "../../../src/backup/fullBackup.js";
import { inspectMigrationPayload, inspectMigrationFile, MAX_BACKUP_BYTES } from "./migrationCheck.mjs";

const token = "GENERATED-PRIVATE-TEST-MARKER";
const att = (id, imageId, size=3) => ({id, name:token+".pdf", size, storage:{type:"indexeddb",imageId}});
const make = async ({missing=true, scale=false}={}) => {
  const size=scale?1_500_000:3, originals=scale?81:1, cases=Array.from({length:scale?10:1},(_,i)=>({
    id:token+"-case-"+i,name:token,revision:i+1,privacyLock:{pin:"999999"},incidents:[{id:token+"-incident-"+i,title:token}],documents:[],tasks:[],
  }));
  const files=new Map(Array.from({length:originals},(_,i)=>[token+"-image-"+i,{dataUrl:"data:application/pdf;base64,"+Buffer.alloc(size,i+1).toString("base64")}]));
  for(let i=0;i<(scale?157:2);i++) cases[i%cases.length].documents.push({id:token+"-doc-"+i,title:token,attachments:[att(token+"-att-"+i,token+"-image-"+i%originals,size)]});
  if(missing) cases[0].tasks.push({id:token+"-task",title:token,attachments:[att(token+"-missing-att",token+"-absent",size)]});
  return buildFullBackupAllPayload({cases,folders:Array.from({length:scale?4:1},(_,i)=>({id:token+"-folder-"+i,name:token}))},{getImageById:async id=>files.get(id)});
};

test("preflight reconciles unique files, references, retired tasks and counts without exposing personal fields", async()=>{
  const payload=await make(), before=JSON.stringify(payload), result=await inspectMigrationPayload(payload);
  assert.equal(result.outcome,"review-required");
  assert.equal(result.caseCount,1); assert.equal(result.folderCount,1);
  assert.equal(result.recordCounts.tasks,1);
  assert.deepEqual([result.attachments.expected,result.attachments.available,result.attachments.missing,result.attachments.uniquePayloads,result.attachments.verifiedUniquePayloads],[3,2,1,1,1]);
  assert.equal(result.attachments.missingByCollection.tasks,1);
  assert.equal(result.readOnly,true); assert.equal(result.imported,false);
  assert.equal(JSON.stringify(payload),before);
  assert.doesNotMatch(JSON.stringify(result),new RegExp(token+"|999999|backupDataUrl|base64"));
  const complete=await inspectMigrationPayload(await make({missing:false}));
  assert.equal(complete.outcome,"checks-passed");
  assert.equal(complete.attachments.missing,0);
});

test("unsafe, unsupported and conflicting inputs are blocked using fixed codes, not native or case errors",async()=>{
  for(const [mutate,reason] of [
    [p=>{p.exportType="FULL_BACKUP_CASE"},"FULL_APP_BACKUP_REQUIRED"],
    [p=>{p.attachmentIntegrity=undefined},"CHECKSUM_BACKUP_REQUIRED"],
    [p=>{p.data.cases[0].documents[0].attachments[0].backupDataUrl="data:application/pdf;base64,YWJj"},"BACKUP_INTEGRITY_FAILED"],
    [p=>{p.data.cases[0].incidents.push({...p.data.cases[0].incidents[0]})},"RECORD_IDENTITY_REVIEW"],
    [p=>{p.data.legacyEvidence=[{id:token}]},"LEGACY_EVIDENCE_REVIEW"],
    [p=>{p.appData.folders=[{name:token}]},"WORKSPACE_STRUCTURE_REVIEW"],
    [p=>{p.appData.folders=[{id:"different-folder",name:token}]},"WORKSPACE_STRUCTURE_REVIEW"],
    [p=>{p.data.cases[0].tasks[0].attachments[0].id=""},"MISSING_REFERENCE_IDENTITY_REVIEW"],
  ]){
    const payload=await make();mutate(payload);const result=await inspectMigrationPayload(payload);
    assert.equal(result.outcome,"blocked");assert.equal(result.reason,reason);assert.doesNotMatch(JSON.stringify(result),new RegExp(token));
  }
  assert.equal((await inspectMigrationPayload(await buildFullBackupAllPayload({},{}))).reason,"EMPTY_BACKUP");
  const unbound=await buildFullBackupAllPayload({cases:[{id:"generated-case",name:"Generated",documents:[{id:"generated-doc",attachments:[{id:"unbound",storage:{type:"indexeddb"}}]}]}]},{});
  assert.equal((await inspectMigrationPayload(unbound)).reason,"UNBOUND_ORIGINAL_REVIEW");
});

test("selected file is fingerprinted unchanged; invalid and oversized inputs produce redacted errors",async()=>{
  const root=await mkdtemp(join(tmpdir(),"proveit-readonly-generated-"));
  try{
    const path=join(root,token+".json"),bytes=Buffer.from(JSON.stringify(await make()));
    await writeFile(path,bytes);
    const before=await stat(path), result=await inspectMigrationFile(path);
    assert.equal(result.outcome,"review-required");assert.equal(result.fileBytes,bytes.length);
    assert.equal(result.fileSha256,createHash("sha256").update(bytes).digest("hex"));
    assert.deepEqual(await readFile(path),bytes);assert.equal((await stat(path)).mtimeMs,before.mtimeMs);
    assert.deepEqual(await readdir(root),[token+".json"]);assert.doesNotMatch(JSON.stringify(result),new RegExp(token));
    await writeFile(path,"not a backup "+token);
    assert.equal((await inspectMigrationFile(path)).reason,"INVALID_JSON");
    await truncate(path,MAX_BACKUP_BYTES+1);
    assert.equal((await inspectMigrationFile(path)).reason,"FILE_SIZE_OR_TYPE");
    assert.equal((await inspectMigrationFile(join(root,"missing"))).reason,"FILE_READ_FAILED");
  }finally{await rm(root,{recursive:true,force:true});}
});

test("large synthetic full backup: 10 cases, 157 embedded references, 81 originals, 1 missing", {skip:process.env.PROVEIT_MIGRATION_SCALE!=="1"},async()=>{
  const root=await mkdtemp(join(tmpdir(),"proveit-readonly-scale-"));
  try{
    const path=join(root,"generated.json");
    await writeFile(path,JSON.stringify(await make({scale:true})));
    const result=await inspectMigrationFile(path);
    assert.equal(result.outcome,"review-required");
    assert.ok(result.fileBytes>300_000_000);
    assert.equal(result.caseCount,10);assert.equal(result.folderCount,4);
    assert.deepEqual([result.attachments.expected,result.attachments.available,result.attachments.missing,result.attachments.uniquePayloads,result.attachments.verifiedUniquePayloads],[158,157,1,81,81]);
    assert.deepEqual(await readdir(root),["generated.json"]);
  }finally{await rm(root,{recursive:true,force:true});}
});
