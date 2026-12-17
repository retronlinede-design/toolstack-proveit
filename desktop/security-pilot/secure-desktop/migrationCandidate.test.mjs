import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { buildFullBackupAllPayload } from "../../../src/backup/fullBackup.js";
import { inspectMigrationFile } from "./migrationCheck.mjs";
let api,provider,synthetic,security,readerAPI;
try {
  api=await import("./migrationCandidate.mjs");provider=await import("./migrationVaultProvider.mjs");
  synthetic=await import("../encryptedWorkspaceProvider.mjs");security=await import("../securityPrimitives.mjs");readerAPI=await import("./candidateReader.mjs");
}catch(error){if(error.code!=="ERR_MODULE_NOT_FOUND"||!/age-encryption|better-sqlite3-multiple-ciphers/.test(error.message))throw error;}
const password="generated-private-candidate-passphrase";
const marker="GENERATED-MIGRATION-PRIVATE-MARKER";
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
async function fixture(scale=false){
  const size=scale?1_500_000:64, count=scale?81:2, cases=Array.from({length:scale?10:2},(_,i)=>({
    id:"candidate-case-"+i,name:marker+"-"+i,revision:i+7,incidents:[{id:"incident-"+i,title:marker,linkedPartyIds:["party-"+i]}],
    documents:[],tasks:[],parties:[{id:"party-"+i,name:marker}],strategy:[{id:"strategy-"+i,title:marker}],
    legacyCustomField:{notes:marker,retained:true},
  }));
  const files=new Map(Array.from({length:count},(_,i)=>["image-"+i,{dataUrl:"data:application/octet-stream;base64,"+Buffer.alloc(size,i+1).toString("base64")} ]));
  for(let i=0;i<(scale?157:3);i++)cases[i%cases.length].documents.push({id:"doc-"+i,title:marker,attachments:[{id:"att-"+i,name:marker+".bin",size,storage:{type:"indexeddb",imageId:"image-"+i%count}}]});
  cases[0].tasks.push({id:"retired-task",title:marker,attachments:[{id:"missing-att",name:"generated-missing.bin",size,storage:{type:"indexeddb",imageId:"missing-original"}}]});
  return buildFullBackupAllPayload({cases,folders:Array.from({length:4},(_,i)=>({id:"folder-"+i,name:marker})),sequenceGroupMeta:{generated:{label:marker}},selectedCaseId:cases[0].id,activeTab:"documents"},{getImageById:async id=>files.get(id)});
}
async function run(scale){
  const root=mkdtempSync(join(homedir(),"proveit-migration-generated-test-"));
  const workspaceParent=join(root,"workspace"),backupParent=join(root,"backup"),sourcePath=join(root,"source.json");
  mkdirSync(workspaceParent);mkdirSync(backupParent);
  try{
    writeFileSync(sourcePath,JSON.stringify(await fixture(scale)));
    const report=await inspectMigrationFile(sourcePath);
    assert.equal(report.outcome,"review-required");
    let reviewed=0;
    const options={sourcePath,sourceSha256:report.fileSha256,password,confirm:async ({missing})=>{reviewed++;assert.equal(missing.length,1);assert.equal(missing[0].collection,"tasks");assert.equal(missing[0].fileName,"generated-missing.bin");return true;},chooseDestination:async purpose=>purpose==="migration-workspace"?workspaceParent:backupParent};
    if(!scale){
      assert.equal(await api.prepareCandidateMigration({...options,confirm:async()=>false}),null);
      assert.deepEqual(readdirSync(workspaceParent),[]);
      assert.deepEqual(readdirSync(backupParent),[]);
    }
    const plan=await api.prepareCandidateMigration(options);
    assert.equal(reviewed,1);assert.match(plan.recoveryIdentity,/^AGE-SECRET-KEY-1/);
    assert.deepEqual(readdirSync(workspaceParent),[]);assert.deepEqual(readdirSync(backupParent),[]);
    if(!scale){
      const initial=readFileSync(sourcePath);
      writeFileSync(sourcePath,Buffer.concat([initial,Buffer.from(" ")]));
      await assert.rejects(api.migrateCandidate(plan),/Backup changed/);
      assert.deepEqual(readdirSync(workspaceParent),[]);assert.deepEqual(readdirSync(backupParent),[]);
      writeFileSync(sourcePath,initial);
      await assert.rejects(api.migrateCandidate({...plan,approvedMissing:[]}),/approval differs/);
    }
    const result=await api.migrateCandidate(plan);
    assert.equal(result.result.caseCount,scale?10:2);assert.equal(result.result.folderCount,4);
    assert.equal(result.result.originalCount,scale?81:2);assert.equal(result.result.missingReferences,1);
    assert.equal(result.result.exactSourceMatch,true);assert.equal(result.result.backup.logicalMatch,true);
    assert.equal(result.result.reopenedVerified,true);assert.equal(result.result.recordCounts.tasks,1);
    assert.equal(sha(readFileSync(sourcePath)),report.fileSha256);
    assert.equal(existsSync(join(result.workspacePath,api.CANDIDATE_READY)),true);
    assert.equal(existsSync(join(result.backupPath,api.BACKUP_READY)),true);
    assert.doesNotMatch(JSON.stringify(result.result),new RegExp(marker+"|"+password+"|AGE-SECRET|source.json"));
    const key=await security.unlockEnvelope(join(result.workspacePath,"recovery-key.age"),{recoveryIdentity:plan.recoveryIdentity},provider.CANDIDATE_KEY_FORMAT);
    await assert.rejects(security.unlockEnvelope(join(result.workspacePath,"password-key.age"),{password},synthetic.WORKSPACE_KEY_FORMAT));
    const adapter=provider.createCandidateAdapter(key,result.workspacePath);
    const opened=adapter.open(join(result.workspacePath,"workspace.sqlite"));
    try{
      const inv=await opened.repository.readAttachmentInventory();
      assert.equal(inv.missingReferences[0].imageId,"missing-original");
      assert.equal((await opened.repository.getAllCases())[0].legacyCustomField.notes,marker);
      assert.equal(opened.verify().syntheticOnly,false);
    }finally{opened.close();}
    for(const dir of [result.workspacePath,result.backupPath]) {
      const file=readFileSync(join(dir,"workspace.sqlite"));
      assert.equal(file.includes(Buffer.from(marker)),false);
      assert.equal(file.includes(Buffer.from(password)),false);
      assert.equal(file.includes(Buffer.from(plan.recoveryIdentity)),false);
    }
    assert.equal(readdirSync(workspaceParent).length,1);assert.equal(readdirSync(backupParent).length,1);
    if(scale){
      const recoveryParent=join(root,"recovery");mkdirSync(recoveryParent);
      const reader=readerAPI.createCandidateReader({chooseCandidate:async()=>result.workspacePath,chooseCandidateBackup:async()=>result.backupPath,chooseDestination:async()=>recoveryParent});
      try{
        await reader.choose();
        const opened=await reader.unlock({password});
        assert.equal(opened.summary.logicalSha256,result.result.logicalSha256);
        assert.equal(opened.summary.originalCount,81);assert.equal(opened.summary.caseCount,10);
        assert.equal((await reader.view("snapshot")).images.length,81);
        reader.close();
        renameSync(result.workspacePath,result.workspacePath+"-offline");
        await reader.recover({recoveryIdentity:plan.recoveryIdentity});
        const recovered=await reader.unlock({password});
        assert.equal(recovered.summary.logicalSha256,result.result.logicalSha256);
        assert.equal(recovered.summary.recovered.verified,true);
        assert.equal(recovered.summary.missingReferences,1);
      }finally{reader.close();}
    }
  }finally{rmSync(root,{recursive:true,force:true});}
}
test("explicit candidate approval, source binding, exact encrypted migration, independent backup, known gap preserved", {skip:!api},()=>run(false));
test("generated >300 MB candidate migration, standalone read-only reopen and source-independent recovery",{skip:!api||process.env.PROVEIT_CANDIDATE_SCALE!=="1"},()=>run(true));
