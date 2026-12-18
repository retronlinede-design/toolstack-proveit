// Distinct, explicitly scoped encrypted migration candidate. It is not accepted
// by the generated-data provider and exposes no general renderer write API.
import Database from "better-sqlite3-multiple-ciphers";
import { existsSync } from "node:fs";
import { createSyntheticVaultAdapter } from "../../vaultCore.mjs";
import { assert, assertEncryptedHeader, configureKey, validateKeyPayload } from "../securityPrimitives.mjs";
export const CANDIDATE_KEY_FORMAT="PROVEIT-MIGRATION-CANDIDATE-KEY-v1";
export const CANDIDATE_PREFIX="proveit-encrypted-candidate-";
export const CANDIDATE_MARKER=".migration-candidate";
export const CANDIDATE_MARKER_TEXT="PROVEIT ENCRYPTED MIGRATION CANDIDATE v1\n";
export const WORKING_PREFIX="proveit-encrypted-working-";
export const WORKING_MARKER=".working-vault";
export const WORKING_MARKER_TEXT="PROVEIT ENCRYPTED WORKING COPY v1\n";
const candidateScope={mode:"encrypted-migration-candidate",dbName:"proveit-encrypted-migration-candidate",rootPrefix:CANDIDATE_PREFIX,markerFile:CANDIDATE_MARKER,markerText:CANDIDATE_MARKER_TEXT};
const workingScope={mode:"encrypted-working-copy",dbName:"proveit-encrypted-working-copy",rootPrefix:WORKING_PREFIX,markerFile:WORKING_MARKER,markerText:WORKING_MARKER_TEXT};
function scopedAdapter(payload,workspaceRoot,scope) {
  const {mode}=scope;
  assert(typeof workspaceRoot==="string"&&workspaceRoot.length>0,"Candidate must be explicitly scoped.");
  const {vaultId,databaseKey}=validateKeyPayload(payload,CANDIDATE_KEY_FORMAT);
  const adapter=createSyntheticVaultAdapter({
    applicationId:0x50564539,...scope,encrypted:true,syntheticOnly:false,
    workspaceRoot,
    open(path,{readOnly,existed}) {
      if(existed)assertEncryptedHeader(path);
      const db=new Database(path,{readonly:readOnly,fileMustExist:true,timeout:5000});
      try{configureKey(db,databaseKey);return db;}catch(error){db.close();throw error;}
    },
    initializeIdentity(db) {
      db.exec("CREATE TABLE encrypted_identity (singleton INTEGER PRIMARY KEY CHECK(singleton=1), vault_id TEXT NOT NULL, cipher_profile TEXT NOT NULL)");
      db.prepare("INSERT INTO encrypted_identity VALUES(1,?,?)").run(vaultId,"sqlite3mc-chacha20-v1");
    },
    assertIdentity(db) {
      const row=db.prepare("SELECT vault_id,cipher_profile FROM encrypted_identity WHERE singleton=1").get();
      assert(row?.vault_id===vaultId&&row?.cipher_profile==="sqlite3mc-chacha20-v1","Candidate identity mismatch.");
    },
    verifyConnection(db,path,{readOnly}) {
      assertEncryptedHeader(path);
      assert(db.pragma("temp_store",{simple:true})===2&&db.pragma("foreign_keys",{simple:true})===1,"Candidate SQLite safeguards unavailable.");
      if(!readOnly){assert(db.pragma("journal_mode",{simple:true})==="wal"&&db.pragma("synchronous",{simple:true})===2,"Candidate durability unavailable.");db.pragma(scope===workingScope?"wal_autocheckpoint=1000":"wal_autocheckpoint=0");}
    },
    createCheckpoint(db,path) {
      assert(!existsSync(path),"Candidate checkpoint already exists.");
      db.prepare("VACUUM INTO ?").run(path);
      assertEncryptedHeader(path);
    },
  });
  return Object.freeze({
    create(path){assert(!existsSync(path),"Refusing to overwrite a candidate.");return adapter.openSyntheticVault(path,{mode});},
    open(path){return adapter.openSyntheticVault(path,{mode,mustExist:true});},
    verify(path){return adapter.verifySyntheticVault(path,{mode});},
    openReadOnly(path){return adapter.openReadOnlyVault(path,{mode});},
  });
}


// Existing migration reader/creator keeps its original exact scope.
export function createCandidateAdapter(payload,workspaceRoot){return scopedAdapter(payload,workspaceRoot,candidateScope);}
// Working directories require a distinct marker and prefix. This is native
// internal access only; no generic writable repository is exposed to IPC.
export function createWorkingAdapter(payload,workspaceRoot){
  const adapter=scopedAdapter(payload,workspaceRoot,workingScope);
  return Object.freeze({open:adapter.open,openReadOnly:adapter.openReadOnly,verify:adapter.verify});
}
