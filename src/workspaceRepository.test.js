import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceRepository, WORKSPACE_REPOSITORY_OPERATIONS, workspaceRepository } from "./workspaceRepository.js";

test("workspace port rejects incomplete adapters and consumes alternative adapters without exposing raw storage", async () => {
  assert.throws(() => createWorkspaceRepository({}), /missing getAllCases/);
  const fake = { calls: [] };
  for (const name of WORKSPACE_REPOSITORY_OPERATIONS) fake[name] = function (...args) { this.calls.push({ name, args }); return Promise.resolve(name); };
  fake.rawDatabase = "not exposed";
  const repository = createWorkspaceRepository(fake);
  assert.equal(Object.isFrozen(repository), true);
  assert.equal(repository.rawDatabase, undefined);
  assert.equal(await repository.saveCase({ id: "case" }), "saveCase");
  assert.deepEqual(fake.calls[0], { name: "saveCase", args: [{ id: "case" }] });
  assert.equal(typeof workspaceRepository.readAttachmentInventory, "function");
});
