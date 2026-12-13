import test from "node:test";
import assert from "node:assert/strict";
import { restoreBaseline } from "../agent/job-restore.mjs";

test("a failed checkpoint still restores the model under the lease", async () => {
  const calls = [];
  const job = { status: "cancelled", waitingForForeground: true };
  const lease = { runCleanup: async restore => { calls.push("lease"); await restore(); } };
  await restoreBaseline(job, lease, async snapshot => {
    calls.push(snapshot.status);
    throw new Error("disk full");
  }, async () => calls.push("restore"));
  assert.deepEqual(calls, ["restoring", "lease", "restore"]);
  assert.equal(job.status, "cancelled");
  assert.equal(job.persistenceError, "disk full");
  assert.equal(job.restored, true);
  assert.equal(job.waitingForForeground, false);
});
