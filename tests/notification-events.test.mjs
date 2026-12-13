import assert from "node:assert/strict";
import test from "node:test";
import { withJobNotifications, createExpectedStops } from "../agent/notification-events.mjs";
import { createHealthHistory } from "../agent/health-history.mjs";
import { createLaunchJobs } from "../agent/launch-jobs.mjs";
import { createGatewayLaunchTransition, createGatewayModelLoader } from "../agent/gateway-launch.mjs";

test("the store observer emits metadata once on completion for every job collection, after restoration", async () => {
  const state = {}; const events = [];
  const store = withJobNotifications({ update: async (fn) => fn(state) }, (event) => events.push(event));
  for (const [collection, kind] of Object.entries({ downloadJobs: "download", benchmarkRuns: "benchmark", shootoutJobs: "shootout", tuningJobs: "tuning", checkRuns: "check", judgeJobs: "judge" })) {
    await store.update((state) => { state[collection] = [{ id: kind, status: "running", prompt: "PRIVATE", answer: "PRIVATE" }]; });
    assert.equal(events.length, 0);
    await store.update((state) => { state[collection][0].status = "restoring"; }); assert.equal(events.length, 0);
    await store.update((state) => { Object.assign(state[collection][0], { status: "completed", finishedAt: "now" }); });
    assert.deepEqual(events.pop(), { type: "jobFinished", key: `${kind}:${kind}`, kind, status: "completed" });
    await store.update(() => {}); assert.equal(events.length, 0);
    await store.update((state) => { state[collection][0].status = "running"; state[collection][0].finishedAt = null; });
    await store.update((state) => { Object.assign(state[collection][0], { status: "failed", finishedAt: "later" }); });
    assert.equal(events.pop().type, "jobFailed");
  }
  await store.update((state) => { state.benchmarkRuns = [{ id: "nested", status: "completed", finishedAt: "now", shootoutId: "parent" }]; });
  assert.equal(events.length, 0);
  await store.update((state) => { state.tuningJobs = [{ id: "restore", status: "restore_failed", finishedAt: "now", restoreError: "SECRET" }]; });
  assert.equal(events.pop().type, "jobFailed");
  await store.update((state) => { state.checkRuns = [{ id: "stopped", status: "cancelled", finishedAt: "now" }]; });
  assert.equal(events.length, 0);
});

test("job observers handle final timestamp saves and do not emit for failed persistence or wait for delivery", async () => {
  const state = { checkRuns: [{ id: "check", status: "running" }] }; const events = [];
  const store = withJobNotifications({ update: async (fn) => fn(state) }, (event) => { events.push(event); return new Promise(() => {}); });
  await store.update((state) => { state.checkRuns[0].status = "completed"; }); assert.equal(events.length, 0);
  await store.update((state) => { state.checkRuns[0].finishedAt = "now"; }); assert.equal(events.length, 1);
  const failed = withJobNotifications({ update: async (fn) => { await fn({ downloadJobs: [] }); throw new Error("No space"); } }, () => assert.fail("Uncommitted event"));
  await assert.rejects(failed.update((state) => { state.downloadJobs.push({ id: "a", status: "completed" }); }), /No space/);
});

test("health routing distinguishes crashes, restart loops, unexpected stops and intentional stops; ignores repeats", async () => {
  let now = 1000; const state = {}; const events = []; const expectedStops = createExpectedStops({ now: () => now });
  const service = { id: "model", name: "Model", state: "running", healthy: true, restartCount: 0, detail: "SECRET LOG" };
  const disk = { mount: "/", percent: 60 };
  const history = createHealthHistory({ store: { load: async () => structuredClone(state), update: async (fn) => fn(state) }, logs: async () => [{ message: "PRIVATE_PROMPT" }], sample: async () => ({ services: [{ ...service }], disks: [{ ...disk }] }), notify: (event) => events.push(event), expectedStops, now: () => new Date(now).toISOString() });
  await history.observe(); assert.equal(events.length, 0);
  service.state = "failed"; service.healthy = false; await history.observe(); assert.equal(events.pop().type, "serviceCrash");
  service.state = "running"; service.healthy = true;
  for (let index = 0; index < 3; index++) { now += 5000; service.restartCount++; await history.observe(); assert.equal(events.pop().type, index === 2 ? "restartLoop" : "serviceCrash"); }
  await history.observe(); assert.equal(events.length, 0);
  service.state = "stopped"; service.healthy = false; await history.observe(); assert.equal(events.pop().type, "unexpectedStop");
  service.state = "running"; service.healthy = true; await history.observe();
  expectedStops.mark("model"); expectedStops.finish("model"); service.state = "stopped"; service.healthy = false;
  await history.observe(); assert.equal(events.length, 0);
  service.state = "running"; service.healthy = true; await history.observe(); expectedStops.mark("model"); expectedStops.finish("model"); now += 11000;
  service.state = "stopped"; service.healthy = false; await history.observe(); assert.equal(events.pop().type, "unexpectedStop");
  disk.percent = 91; await history.observe(); assert.equal(events.pop().type, "diskThreshold");
  disk.percent = 95; await history.observe(); assert.equal(events.length, 0);
  disk.percent = 89; await history.observe(); disk.percent = 92; await history.observe(); assert.equal(events.pop().type, "diskThreshold");
  assert.doesNotMatch(JSON.stringify(events), /SECRET|PRIVATE/);
});

test("launch failure notifications cover preflight and persisted asynchronous outcomes", async () => {
  const events = []; const state = {};
  const store = withJobNotifications({ update: async (fn) => fn(state) }, (event) => events.push(event));
  const preflight = createLaunchJobs({ store, notify: (event) => events.push(event), prepare: async () => { throw new Error("SECRET_ERROR"); } });
  await assert.rejects(preflight.start({ modelPath: "/private/model.gguf" }), /SECRET_ERROR/);
  assert.equal(events.pop().type, "launchFailure");
  const launch = createLaunchJobs({ store, prepare: async () => ({ config: {} }), restart: async () => {}, waitHealthy: async () => { throw new Error("Failed"); } });
  await launch.start({});
  for (let index = 0; index < 50 && launch.current(); index++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.pop().type, "launchFailure"); assert.equal(events.length, 0);
});

test("switch failure and rollback failure emit one outcome without altering rollback guarantees", async () => {
  for (const rollbackFails of [false, true]) {
    const events = []; let restarts = 0; const writes = [];
    const transition = createGatewayLaunchTransition({ inspectBaseline: async () => ({ healthy: true, matches: true }), writeConfig: async (path, value) => writes.push(value), restart: async () => { if (restarts++ === 0 || rollbackFails) throw new Error("SECRET"); }, verify: async () => {}, remember: async () => {}, notify: (event) => events.push(event) });
    await assert.rejects(transition({ modelPath: "new" }, { pathname: "test", value: { modelPath: "old" }, service: { id: "model" } }), { code: rollbackFails ? "model_rollback_failed" : "model_load_failed" });
    assert.deepEqual(writes, [{ modelPath: "new" }, { modelPath: "old" }]);
    assert.deepEqual(events, [{ type: "modelSwitchFailure", key: "model", status: rollbackFails ? "restore_failed" : "rolled_back" }]);
  }
});

test("switch preflight failure notifies without writing or restarting the model", async () => {
  const events = [];
  const load = createGatewayModelLoader({ getLaunchState: async () => ({ service: { id: "model" }, value: { modelPath: "old" } }), getAlias: async () => ({ config: { modelPath: "new" } }), inspectRuntime: async () => ({ healthy: false }), validateConfig: async () => { throw new Error("Missing GGUF"); }, launchConfig: async () => assert.fail("No restart"), notify: (event) => events.push(event) });
  await assert.rejects(load({ alias: "quality", signal: new AbortController().signal }), /Missing GGUF/);
  assert.deepEqual(events, [{ type: "modelSwitchFailure", key: "model", status: "failed" }]);
});
