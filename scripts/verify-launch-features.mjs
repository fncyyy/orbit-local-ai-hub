// Run on the Ubuntu host. --exercise launches/restores the current configuration,
// then returns an initially stopped service to stopped. Never changes model settings.
import assert from "node:assert/strict";
import { compareBenchmarkRuns } from "../app/benchmark-comparison.mjs";
import { verificationTarget } from "./verification-target.mjs";
const { base, serviceId, headers } = verificationTarget();
async function api(path, body) {
  const response = await fetch(`${base}/api${path}`, { headers, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${value.error}`);
  return value;
}
const current = await api("/inference/launch-config");
const before = (await api("/services")).services.find((item) => item.id === serviceId);
assert.equal(await api("/benchmarks/active"), null, "Do not interrupt a benchmark");
const preflight = await api("/inference/preflight", current);
console.log("Installed executable preflight:", JSON.stringify(preflight));
assert.equal(preflight.ok, true);
const bad = await api("/inference/preflight", { ...current, extraArgs: [...current.extraArgs, "--orbit-invalid-option"] });
assert.equal(bad.ok, false);
console.log("Unsupported option correctly rejected");
const workspace = await api("/benchmarks/workspace");
const summaries = workspace.benchmarkRuns;
const pair = summaries.flatMap((left, i) => summaries.slice(i + 1).filter((right) => right.suiteId === left.suiteId).map((right) => [left, right]))[0];
if (pair) {
  const runs = await Promise.all(pair.map((run) => api(`/benchmarks/runs/${run.id}`)));
  const comparison = compareBenchmarkRuns(...runs);
  console.log("Saved run comparison:", JSON.stringify({ ids: pair.map((run) => run.id), pairs: comparison.pairedCount, warnings: comparison.warnings }));
  assert.ok(comparison.rows.length > 0);
}
if (process.argv.includes("--exercise")) {
  assert.ok(!["starting", "stopping"].includes(before.state));
  async function awaitJob(id) {
    for (let i = 0; i < 180; i++) {
      const { jobs } = await api("/inference/launches");
      const job = jobs.find((item) => item.id === id);
      assert.ok(job, "Launch is persisted");
      if (["ready", "failed", "interrupted"].includes(job.status)) {
        console.log("Launch outcome:", JSON.stringify({ id, status: job.status, error: job.error }));
        assert.equal(job.status, "ready", job.error);
        return job;
      }
      if (i % 10 === 0) console.log("Launch progress:", id, job.status);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    throw new Error("Launch verification timed out; inspect the job before further actions");
  }
  const job = await api("/inference/launches", current);
  await awaitJob(job.id);
  const state = await api("/inference/launches");
  assert.equal(state.lastWorking.config.modelPath, current.modelPath);
  assert.equal((await api("/inference/preflight", current)).ok, true, "Managed port is accepted");
  const restored = await api("/inference/restore", {});
  await awaitJob(restored.id);
  assert.equal((await api("/inference/status")).healthy, true);
  console.log("Verified launch, last-working persistence, owned-port check, and restore");
  if (!before.healthy && before.state !== "running") {
    await api(`/services/${encodeURIComponent(serviceId)}/stop`, {});
    console.log("Returned model service to its original stopped state");
  }
}
