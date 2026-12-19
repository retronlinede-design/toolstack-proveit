// The first writable desktop release accepts only these named form fields.
// Metadata, original bytes and unrelated case JSON never cross the write IPC.
const common=["title","date","description","notes","attachments","linkedRecordIds","linkedPartyIds","isMilestone","status","sequenceGroup","sequenceGroupId"];
export const liveRecordFields=Object.freeze({
  documents:Object.freeze(["title","category","documentDate","source","summary","textContent","attachments","linkedRecordIds","linkedPartyIds","sequenceGroup","sequenceGroupId"]),
  parties:Object.freeze(["displayName","legalName","entityType","aliases","roles","organisationName","jobTitle","department","relationshipToCase","contact","status","tags","notes","confidentiality"]),
  ledger:Object.freeze(["label","category","period","expectedAmount","paidAmount","paymentDate","status","proofStatus","notes","batchLabel","linkedRecordIds","linkedPartyIds"]),
  strategy:Object.freeze(["title","date","description","notes","attachments","linkedRecordIds","linkedPartyIds","status","sequenceGroup","sequenceGroupId","strategyType","objective","rationale","desiredOutcome","priority","reviewDate","decisionStatus","ownerPartyId","assumptions","risks","nextSteps","goalIds"]),
  incidents:Object.freeze([...common,"linkedEvidenceIds","evidenceStatus","linkedIncidentRefs"]),
  evidence:Object.freeze([...common,"linkedIncidentIds","importance","relevance","usedIn","reviewNotes","evidenceRole","evidenceType","functionSummary","sourceType","capturedAt","physical","locations"]),
});
export function liveRecordInput(type,input){
  const keys=liveRecordFields[type];
  if(!keys)throw new Error("This record type is not enabled in the encrypted desktop.");
  if(input.createFollowUpTask)throw new Error("Automatic follow-up task creation is not enabled.");
  const output=Object.fromEntries(keys.filter(k=>k!=="physical"&&Object.hasOwn(input,k)).map(k=>[k,input[k]]));
  if(type==="parties"&&Object.hasOwn(output,"contact"))output.contact=Object.fromEntries(["email","phone","website"].filter(k=>Object.hasOwn(output.contact||{},k)).map(k=>[k,output.contact[k]]));
  if(type==="evidence")output.physical=input.availability?.physical||{hasOriginal:false,location:"",notes:""};
  return output;
}
