// SQLite's operating-system file locks, held in a separate encrypted database.
// No stale PID files, unlinking locks or manual "force unlock". A crashed
// process releases its OS locks; the persistent guard file is never removed.
import Database from "better-sqlite3-multiple-ciphers";
import { openSync,closeSync,realpathSync,lstatSync } from "node:fs";
import { join } from "node:path";
import { assert,assertEncryptedHeader,configureKey } from "../securityPrimitives.mjs";
import { flush } from "./bundles.mjs";
export const WRITER_LOCK="writer-guard.sqlite";
const APP_ID=0x50574c31;
// POSIX advisory locks can be released by closing ANY descriptor to the
// same inode in this process. Refuse reentry before header reads or opens.
const held=new Set();
const busy=()=>Object.assign(new Error("Working workspace is already open."),{code:"WORKING_BUSY"});
export function initializeWriterLock(root,key,workspaceId){
  const path=join(root,WRITER_LOCK);
  closeSync(openSync(path,"wx",0o600));
  const db=new Database(path,{fileMustExist:true,timeout:0});
  try{
    configureKey(db,key.databaseKey);
    db.pragma("journal_mode=DELETE");
    db.pragma("synchronous=FULL");
    db.exec("CREATE TABLE writer_guard (singleton INTEGER PRIMARY KEY CHECK(singleton=1), workspace_id TEXT NOT NULL)");
    db.prepare("INSERT INTO writer_guard VALUES(1,?)").run(workspaceId);
    db.pragma("application_id="+APP_ID);
  }finally{db.close();}
  assertEncryptedHeader(path);flush(path);
}
export function acquireWriterLock(root,key,workspaceId){
  const path=join(root,WRITER_LOCK),info=lstatSync(path);
  assert(info.isFile()&&!info.isSymbolicLink()&&realpathSync(path)===path,"Invalid encrypted writer guard.");
  const identity=info.ino ? `${info.dev}:${info.ino}` : path.toLowerCase();
  if(held.has(identity))throw busy();
  assertEncryptedHeader(path);
  const db=new Database(path,{fileMustExist:true,timeout:0});
  try{
    configureKey(db,key.databaseKey);
    db.pragma("busy_timeout=0");
    // Rollback mode makes BEGIN EXCLUSIVE exclusive to other connections
    // and processes. Never switch modes on an existing coordination file.
    db.exec("BEGIN EXCLUSIVE");
    assert(db.pragma("journal_mode",{simple:true})==="delete"&&db.pragma("application_id",{simple:true})===APP_ID,"Invalid writer guard mode or identity.");
    assert(db.prepare("SELECT workspace_id FROM writer_guard WHERE singleton=1").get()?.workspace_id===workspaceId,"Writer guard belongs to a different workspace.");
    held.add(identity);
    let closed=false;
    return Object.freeze({close(){if(!closed){db.close();held.delete(identity);closed=true;}}});
  }catch(error){
    db.close();
    if(/^SQLITE_(BUSY|LOCKED)/.test(error?.code||""))throw busy();
    throw error;
  }
}
