import assert from "node:assert/strict";
import { verificationTarget } from "./verification-target.mjs";
const { base, serviceId, headers } = verificationTarget();
async function api(path, body) {
  const response = await fetch(`${base}/api${path}`, {
    headers,
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(`${response.status}: ${value.error}`);
  return value;
}
const before = await api("/inference/launch-config");
assert.equal(before.serviceId, serviceId, "Select the requested inference stack in Orbit before verifying tuning");
const status = await api("/inference/status");
assert.equal(status.healthy, true);
assert.equal(status.requests.active, 0);
assert.equal((await api("/tuning")).active, null);
assert.equal(await api("/benchmarks/active"), null);
const batch = before.batch > 32 ? Math.max(32, Math.floor(before.batch / 2)) : 64;
const job = await api("/tuning", {
  variants: [
    { context: before.context, gpuLayers: before.gpuLayers, batch: before.batch, microBatch: before.microBatch },
    { context: before.context, gpuLayers: before.gpuLayers, batch, microBatch: Math.min(batch, before.microBatch) },
  ],
});
console.log("Tuning job:", job.id);
for (let i = 0; i < 600; i++) {
  const state = await api("/tuning");
  const current = state.jobs.find((item) => item.id === job.id);
  if (i % 10 === 0) console.log(current.status, "configuration", (current.currentIndex ?? 0) + 1);
  if (!state.active) {
    assert.equal(current.restored, true, current.restoreError);
    assert.equal(
      current.status,
      "completed",
      current.error ?? JSON.stringify(current.results.map((result) => result.error)),
    );
    const after = await api("/inference/launch-config");
    assert.deepEqual(after.args, before.args);
    assert.equal((await api("/inference/status")).healthy, true);
    for (const result of current.results) {
      assert.equal(result.samples.length, 2);
      assert.ok(result.metrics.generationTokensPerSecond > 0, "Real generation timings must be available");
      assert.ok(result.metrics.promptTokensPerSecond > 0, "Real prompt timings must be available");
    }
    console.log(
      JSON.stringify({
        id: job.id,
        status: current.status,
        restored: current.restored,
        results: current.results.map((result) => ({
          batch: result.config.batch,
          metrics: result.metrics,
          highestSampledGpuMiB: result.highestSampledGpuMiB,
        })),
      }),
    );
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
await api(`/tuning/${job.id}/cancel`, {});
throw new Error(
  `Verification deadline exceeded; cancellation requested for ${job.id}. Inspect the same job until restoration completes.`,
);
