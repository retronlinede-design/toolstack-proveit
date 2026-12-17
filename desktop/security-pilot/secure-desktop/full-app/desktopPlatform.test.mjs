import test from "node:test";
import assert from "node:assert/strict";
import { desktopPlatform } from "./desktopPlatform.mjs";

test("Windows direct entry import and shared source alias resolve to exactly the same raw module ID",()=>{
  const base="C:\\Users\\Test\\ProveIt";
  const runtimePath=base+"\\desktop\\security-pilot\\secure-desktop\\full-app\\runtime.js";
  const repositoryPath=runtimePath.replace("runtime.js","repository.js");
  const runtime=runtimePath.replaceAll("\\","/");
  const plugin=desktopPlatform({runtimePath,repositoryPath,srcRoot:base+"\\src\\"});
  assert.equal(plugin.resolveId("./runtime.js",runtimePath.replace("runtime.js","main.jsx")),runtime);
  assert.equal(plugin.resolveId("./platform/runtime.js",base+"/src/App.jsx"),runtime);
  assert.equal(plugin.resolveId("../platform/runtime.js",base+"\\src\\components\\Record.jsx"),runtime);
  assert.equal(plugin.resolveId("./workspaceRepository.js",base+"\\src\\App.jsx"),repositoryPath.replaceAll("\\","/"));
  const invoke = ids=>plugin.generateBundle.call({getModuleIds:()=>ids,error:message=>{throw Error(message);}});
  assert.doesNotThrow(()=>invoke([runtime,repositoryPath.replaceAll("\\","/")]));
  assert.throws(()=>invoke([runtime,runtimePath]),/exactly one canonical runtime/);
  assert.throws(()=>invoke([runtime,base+"/src/db.js"]),/Browser persistence/);
  assert.throws(()=>invoke([]),/exactly one canonical runtime/);
});
