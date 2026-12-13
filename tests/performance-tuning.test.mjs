import test from "node:test";
import assert from "node:assert/strict";
import { createPerformanceTuning, tuningMetrics } from "../agent/performance-tuning.mjs";

function setup(overrides = {}) {
  const state = {};
  const launches = [];
  let calls = 0;
  const runner = createPerformanceTuning({ store: { load: async () => structuredClone(state), update: async (fn) => fn(state) }, available: () => true, baseline: async () => ({ model: "model", config: { context: 4096, args: ["4096"] } }), prepare: async (config) => ({ ...config, args: [String(config.context)] }), launch: async (config) => { launches.push(config.context); }, hardware: async () => ({ gpu: [{ memoryUsedMiB: 1024 }] }), complete: async () => { calls++; return { durationMs: 1000, value: { timings: { predicted_per_second: 20, prompt_per_second: 100 }, usage: { completion_tokens: 20 } } }; }, ...overrides });
  return { state, runner, launches, calls: () => calls };
}
async function settled(runner) { for (let i = 0; i < 100 && runner.current(); i++) await new Promise((resolve) => setImmediate(resolve)); assert.equal(runner.current(), null); }
test("tuning excludes warmup, records actual rates and restores original config", async () => {
  const h = setup(); await h.runner.start({ variants: [{ context: 512 }, { context: 1024 }] }); await settled(h.runner);
  const job = h.state.tuningJobs[0];
  assert.equal(job.status, "completed"); assert.equal(job.restored, true);
  assert.deepEqual(h.launches, [512, 1024, 4096]); assert.equal(h.calls(), 6);
  assert.equal(job.results[0].samples.length, 2); assert.equal(job.results[0].metrics.generationTokensPerSecond, 20);
  assert.equal(job.results[0].highestSampledGpuMiB, 1024);
});
test("missing model timings stay unavailable instead of converting wall time into generation throughput", () => {
  assert.equal(tuningMetrics([{ durationMs: 1000, timings: null }]).generationTokensPerSecond, null);
});
test("failed candidate is recorded and does not prevent restoring the original model", async () => {
  const launches = [];
  const h = setup({ launch: async (config) => { launches.push(config.context); if (config.context === 512) throw new Error("OOM"); } });
  await h.runner.start({ variants: [{ context: 512 }, { context: 1024 }] }); await settled(h.runner);
  assert.equal(h.state.tuningJobs[0].results[0].status, "failed"); assert.equal(h.state.tuningJobs[0].restored, true); assert.equal(launches.at(-1), 4096);
});
test("restart recovery restores persisted baseline without rerunning measurements", async () => {
  const h = setup(); h.state.tuningJobs = [{ id: "interrupted", status: "measuring", baseline: { config: { context: 4096 } } }];
  await h.runner.recover(); assert.deepEqual(h.launches, [4096]); assert.equal(h.calls(), 0); assert.equal(h.state.tuningJobs[0].status, "interrupted");
});
test("cancel aborts measurement, blocks a second tuning job, and restores before releasing the lock", async () => {
  let measuring;
  const started = new Promise((resolve) => { measuring = resolve; });
  const h = setup({ complete: async (_body, signal) => new Promise((_resolve, reject) => { measuring(); signal.addEventListener("abort", () => reject(signal.reason), { once: true }); }) });
  const job = await h.runner.start({ variants: [{ context: 512 }, { context: 1024 }] });
  await started;
  await assert.rejects(h.runner.start({ variants: [{}, {}] }), /Wait for/);
  h.runner.cancel(job.id); await settled(h.runner);
  assert.equal(h.state.tuningJobs[0].status, "cancelled"); assert.equal(h.state.tuningJobs[0].restored, true); assert.equal(h.launches.at(-1), 4096);
});
test("a failed restoration is explicit and never reported as a successful tuning run", async () => {
  const h = setup({ launch: async (config) => { if (config.context === 4096) throw new Error("Restore refused"); } });
  await h.runner.start({ variants: [{ context: 512 }, { context: 1024 }] }); await settled(h.runner);
  assert.equal(h.state.tuningJobs[0].status, "restore_failed"); assert.equal(h.state.tuningJobs[0].restored, false); assert.match(h.state.tuningJobs[0].restoreError, /Restore refused/);
});
