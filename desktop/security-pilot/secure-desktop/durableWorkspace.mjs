// Explicitly selected, generated-only destinations. A workspace copy is never
// published as ready until its encrypted logical state has been checked.
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, isAbsolute } from "node:path";
import { DB, PASSWORD, RECOVERY, READY, MARKER, PREFIX, regularFile, writeExclusive, verifyBundle, copyBundleFiles, logicalDigest, describe } from "./bundles.mjs";
import { assert, unlockEnvelope } from "../securityPrimitives.mjs";
import { createEncryptedWorkspaceAdapter, WORKSPACE_KEY_FORMAT } from "../encryptedWorkspaceProvider.mjs";
import { readGeneratedCases } from "./generatedWorkspace.mjs";

export const READY_FORMAT="PROVEIT-06A-SYNTHETIC-READY-v1";
export const MARKER_TEXT="PROVEIT SYNTHETIC ENCRYPTED WORKSPACE ONLY v1\n";
const DURABLE_FORMAT="PROVEIT-08A-DURABLE-SYNTHETIC-v1";
const fail=code=>{throw Object.assign(new Error(code),{code});};
export function within(base,child) {
  const rel=relative(base,child);
  return rel===""||(!isAbsolute(rel)&&rel!==".."&&!rel.startsWith("../")&&!rel.startsWith("..\\"));
}
export function checkDirectory(dir) {
  const stat=lstatSync(dir);
  assert(stat.isDirectory()&&!stat.isSymbolicLink()&&realpathSync(dir)===dir,"Expected real generated directory.");
}
export function openPaths(selected) {
  try {
    const temp=realpathSync(tmpdir()),root=realpathSync(selected);
    checkDirectory(root);
    for(const name of [MARKER,READY,PASSWORD,RECOVERY,DB])regularFile(join(root,name),name===DB?256*1024*1024:65_536);
    assert(readFileSync(join(root,MARKER),"utf8")===MARKER_TEXT,"Wrong generated marker.");
    const ready=JSON.parse(readFileSync(join(root,READY),"utf8"));
    assert(ready.format===READY_FORMAT,"Workspace not ready.");
    const durable=ready.placement===DURABLE_FORMAT;
    assert(durable?(!within(temp,root)&&/^proveit-synthetic-encrypted-workspace-[0-9a-f-]{36}$/.test(basename(root))):
      (dirname(root)===temp&&basename(root).startsWith(PREFIX)),"Invalid generated workspace location.");
    const checkpointDirectory=join(root,"checkpoints");
    checkDirectory(checkpointDirectory);
    for(const suffix of ["-wal","-shm","-journal"]) {
      const file=join(root,DB+suffix);
      try {lstatSync(file);regularFile(file);}catch(error){if(error?.code!=="ENOENT")throw error;}
    }
    return {root,databasePath:join(root,DB),checkpointDirectory,placement:durable?"durable":"temporary"};
  }catch{fail("INVALID_WORKSPACE");}
}
export function selectDestination(selected, sourceRoot=null) {
  const parent=realpathSync(selected),temp=realpathSync(tmpdir());
  checkDirectory(parent);
  if(within(temp,parent)||(sourceRoot&&within(sourceRoot,parent)))fail("INVALID_DESTINATION");
  // Do not place a workspace or portable generation inside any generated vault.
  for(let p=parent;;p=dirname(p)) {
    if(basename(p).startsWith(PREFIX))fail("INVALID_DESTINATION");
    if(dirname(p)===p)break;
  }
  return parent;
}
export async function recoverDurableWorkspace({generation,parent,keyPayload,credentials}) {
  const manifest=await verifyBundle(generation);
  assert(manifest.logicalSha256,"Recovery requires a logical digest.");
  const recovered=keyPayload || await unlockEnvelope(join(generation,typeof credentials.password==="string"?PASSWORD:RECOVERY),credentials,WORKSPACE_KEY_FORMAT);
  const root=join(parent,PREFIX+randomUUID());
  mkdirSync(root,{mode:0o700});
  let opened;
  try {
    writeExclusive(join(root,MARKER),MARKER_TEXT);
    mkdirSync(join(root,"checkpoints"),{mode:0o700});
    await copyBundleFiles(generation,root,manifest);
    opened=createEncryptedWorkspaceAdapter(recovered,{workspaceRoot:root}).open(join(root,DB));
    await readGeneratedCases(opened);
    const checked=await describe(opened);
    assert(logicalDigest(checked)===manifest.logicalSha256,"Durable copy logical digest differs.");
    opened.close();opened=undefined;
    writeExclusive(join(root,READY),JSON.stringify({format:READY_FORMAT,placement:DURABLE_FORMAT}));
    const paths=openPaths(root);
    return {paths,caseCount:checked.cases.length,originalCount:checked.images.length,workspaceRevision:checked.workspace.revision,logicalMatch:true};
  }catch(error) {
    opened?.close();
    rmSync(root,{recursive:true,force:true});
    throw error;
  }
}
