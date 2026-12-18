import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,writeFileSync,rmSync,symlinkSync,truncateSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createLiveDraft } from "./liveAttachments.mjs";

test("native selection rejects unauthorized type, symlink, excessive size and forged or discarded staged references",async()=>{
  const root=mkdtempSync(join(tmpdir(),"proveit-live-files-"));
  try{
    const good=join(root,"sample.txt"),link=join(root,"link.txt"),bad=join(root,"sample.exe"),big=join(root,"large.pdf");
    writeFileSync(good,"Generated content");writeFileSync(bad,"Not supported");
    writeFileSync(big,"x");truncateSync(big,25*1024*1024+1);
    let linked=false;try{symlinkSync(good,link);linked=true;}catch(error){if(process.platform!=="win32")throw error;}
    let selected=[];const draft=createLiveDraft(async()=>selected),context={caseId:"case",baseRevision:1,recordType:"evidence",recordId:null};
    for(const path of [bad,big,...(linked?[link]:[])]){
      selected=[path];await assert.rejects(draft.stage(context),e=>e.code==="LIVE_FILE");
    }
    selected=[good];const [a]=await draft.stage(context);
    assert.equal(draft.reconcile(context,[],[a])[0].original.dataUrl,"data:text/plain;base64,"+Buffer.from("Generated content").toString("base64"));
    assert.throws(()=>draft.reconcile({...context,baseRevision:2},[],[a]),e=>e.code==="LIVE_ATTACHMENTS");
    assert.throws(()=>draft.reconcile(context,[],[{...a,size:1}]),e=>e.code==="LIVE_ATTACHMENTS");
    draft.clear();
    assert.throws(()=>draft.reconcile(context,[],[a]),e=>e.code==="LIVE_ATTACHMENTS");
  }finally{rmSync(root,{recursive:true,force:true});}
});
