// The first writable desktop release accepts only these named form fields.
// Metadata, original bytes and unrelated case JSON never cross the write IPC.
const common=["title","date","description","notes","attachments","linkedRecordIds","linkedPartyIds","isMilestone","status","sequenceGroup","sequenceGroupId"];
export const liveRecordFields=Object.freeze({
  incidents:Object.freeze([...common,"linkedEvidenceIds","evidenceStatus","linkedIncidentRefs"]),
  evidence:Object.freeze([...common,"linkedIncidentIds","importance","relevance","usedIn","reviewNotes","evidenceRole","evidenceType","functionSummary","sourceType","capturedAt","physical","locations"]),
});
export function liveRecordInput(type,input){
  const keys=liveRecordFields[type];
  if(!keys)throw new Error("Only incident and evidence editing is enabled in this desktop release.");
  if(input.createFollowUpTask)throw new Error("Automatic follow-up task creation is not enabled.");
  const output=Object.fromEntries(keys.filter(k=>k!=="physical"&&Object.hasOwn(input,k)).map(k=>[k,input[k]]));
  if(type==="evidence")output.physical=input.availability?.physical||{hasOriginal:false,location:"",notes:""};
  return output;
}
