import assert from "node:assert/strict";
import test from "node:test";
import { createLaunchJobs } from "../agent/launch-jobs.mjs";

function harness(overrides = {}) {
  const state = {};
  const store = { update: async (fn) => fn(state) };
  let release;
  const health = new Promise((resolve) => { release = resolve; });
  const jobs = createLaunchJobs({ store, prepare: async (body) => ({ config: body }), restart: async () => {}, waitHealthy: () => health, ...overrides });
  return { state, jobs, release };
}
async function settled(jobs) {
  for (let i = 0; i < 50 && jobs.current(); i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(jobs.current(), null);
}
test("launch starts without waiting for health, persists progress and rejects concurrent launches", async () => {
  const { jobs, state, release } = harness();
  const result = await jobs.start({ modelPath: "/models/a.gguf" });
  assert.equal(result.status, "restarting");
  await assert.rejects(jobs.start({}), /Wait for/);
  release({ healthy: true }); await settled(jobs);
  assert.equal(state.launchJobs[0].status, "ready");
  assert.equal(state.lastWorkingLaunch.config.modelPath, "/models/a.gguf");
});
test("failed health check preserves last verified config and persists failure", async () => {
  const { jobs, state } = harness({ waitHealthy: async () => { throw new Error("GPU out of memory"); } });
  state.lastWorkingLaunch = { config: { modelPath: "previous" } };
  await jobs.start({ modelPath: "new" }); await settled(jobs);
  assert.equal(state.launchJobs[0].status, "failed");
  assert.match(state.launchJobs[0].error, /out of memory/);
  assert.equal(state.lastWorkingLaunch.config.modelPath, "previous");
});
test("preflight failure does not restart or leave launch lock held", async () => {
  let restarted = false;
  const { jobs } = harness({ prepare: async () => { throw new Error("bad flag"); }, restart: async () => { restarted = true; } });
  await assert.rejects(jobs.start({}), /bad flag/);
  assert.equal(jobs.current(), null); assert.equal(restarted, false);
});
