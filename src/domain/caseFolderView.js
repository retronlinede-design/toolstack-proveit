// Display-only projection. A stale folder reference must never make a saved case
// undiscoverable; it is shown in Inbox until explicitly reassigned by the owner.
export function effectiveCaseFolderId(caseItem, folders) {
  const folderId = caseItem?.folderId;
  return folderId && folders.some(folder => folder.id === folderId) ? folderId : "unfiled";
}
export function casesForFolder(cases, folders, folderId) {
  if (folderId === "all") return cases;
  if (!folderId) return [];
  return cases.filter(caseItem => effectiveCaseFolderId(caseItem, folders) === folderId);
}
