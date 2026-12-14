import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const strategy = readFileSync(new URL("../StrategyRecordCard.jsx", import.meta.url), "utf8");
const watch = readFileSync(new URL("../caseDetail/WatchItemCard.jsx", import.meta.url), "utf8");
const documents = readFileSync(new URL("../caseDetail/DocumentsTab.jsx", import.meta.url), "utf8");
const parties = readFileSync(new URL("../caseDetail/PartiesTab.jsx", import.meta.url), "utf8");

test("approved cards use RecordMetadataRow while retaining badges and actions", () => {
  for (const source of [strategy, watch, documents, parties]) {
    assert.match(source, /import RecordMetadataRow/);
    assert.match(source, /<RecordMetadataRow/);
    assert.match(source, /RecordBadge/);
    assert.match(source, /RecordActions/);
  }
});

test("Strategy preserves event owner review and update metadata order", () => {
  for (const key of ["event-date", "owner", "review-date", "last-updated"]) assert.match(strategy, new RegExp(`key: "${key}"`));
  assert.ok(strategy.indexOf('key: "owner"') < strategy.indexOf('key: "review-date"'));
  assert.match(strategy, /value: owner\?\.name/);
  assert.match(strategy, /value: reviewDate/);
});

test("Watch preserves general metadata values in order while relationships use RecordLinksRow", () => {
  const keys = ["date-added", "review-date", "last-updated", "observations", "tags"];
  keys.forEach((key, index) => {
    assert.match(watch, new RegExp(`key: "${key}"`));
    if (index) assert.ok(watch.indexOf(`key: "${keys[index - 1]}"`) < watch.indexOf(`key: "${key}"`));
  });
  assert.match(watch, /<RecordLinksRow/);
});

test("Documents preserves date category source and count metadata", () => {
  assert.match(documents, /RecordBadge variant="type"[^>]*>\{doc\.category \|\| "other"\}/);
  const metadataKeys = ["document-date", "source", "attachment-count", "linked-count"];
  for (const [index, key] of metadataKeys.entries()) {
    assert.ok(documents.includes(`key: "${key}"`));
    if (index) assert.ok(documents.indexOf(`key: "${metadataKeys[index - 1]}"`) < documents.indexOf(`key: "${key}"`));
  }
  assert.match(documents, /doc\.documentDate \|\| "Not recorded"/);
  assert.match(documents, /attachmentCount/);
  assert.match(documents, /linkedCount/);
});

test("Parties preserves organisation and contact field ordering without pipe markup", () => {
  for (const keys of [["job-title", "department", "organisation"], ["email", "phone", "website"]]) {
    keys.forEach((key, index) => { if (index) assert.ok(parties.indexOf(`key: "${keys[index - 1]}"`) < parties.indexOf(`key: "${key}"`)); });
  }
  assert.doesNotMatch(parties, /join\(" \| "\)/);
  assert.match(parties, /party\.relationshipToCase/);
});
