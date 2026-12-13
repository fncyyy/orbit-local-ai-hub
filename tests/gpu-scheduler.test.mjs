import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createGpuScheduler } from "../agent/gpu-scheduler.mjs";
import { createInferenceGateway } from "../agent/inference-gateway.mjs";
import { createBenchmarkRunner } from "../agent/benchmark-runner.mjs";
import { createPerformanceTuning } from "../agent/performance-tuning.mjs";
import { createModelShootouts } from "../agent/model-shootouts.mjs";
import { keepTimerFixtureAlive } from "./helpers/timer-fixture.mjs";

keepTimerFixtureAlive();

function deferred() {
  let resolve; let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function until(condition, deadlineMs = 2000) {
  const deadline = Date.now() + deadlineMs;
  while (!condition() && Date.now() < deadline) await delay(2);
  assert.ok(condition(), "Condition did not become true before the deadline");
}

function memoryStore(state) {
  return { load: async () => structuredClone(state), update: async (mutate) => mutate(state) };
}

const client = { id: "client-test", name: "Interactive application" };
const input = () => ({ messages: [{ role: "user", content: "private chat prompt" }] });
const suite = { id: "suite", name: "Two actual answers", tests: [1, 2].map((number) => ({ id: `q${number}`, prompt: `Question ${number}`, scoring: { type: "choice", answer: "A" } })) };
const config = (name, context = 4096) => ({ modelPath: `/models/${name}.gguf`, context, extraArgs: ["--cache-type-k", "q8_0"], args: ["--model", `/models/${name}.gguf`, "--ctx-size", String(context), "--cache-type-k", "q8_0"] });
const completion = () => ({ durationMs: 20, value: { choices: [{ message: { content: "A" }, finish_reason: "stop" }], timings: { predicted_per_second: 30, prompt_per_second: 100 }, usage: { completion_tokens: 1 } } });

test("foreground waits for a checkpoint, drains FIFO, and resume retains exclusive GPU ownership", async () => {
  const scheduler = createGpuScheduler();
  const lease = await scheduler.acquireBackground({ id: "benchmark", kind: "benchmark" });
  const events = [];
  const first = scheduler.acquireForeground({ id: "one" });
  const second = scheduler.acquireForeground({ id: "two" });
  assert.equal(scheduler.status().active.id, "benchmark");
  assert.equal(scheduler.status().foregroundQueued, 2);
  const checkpoint = lease.checkpoint({ resume: async () => {
    events.push("restore exact benchmark configuration");
    assert.equal(scheduler.status().active.id, "benchmark");
  } });
  const one = await first;
  events.push("first interactive answer");
  assert.equal(lease.held(), false);
  assert.equal(scheduler.status().waitingForForeground, true);
  one.release();
  const two = await second;
  events.push("second interactive answer");
  assert.deepEqual(events, ["first interactive answer", "second interactive answer"]);
  two.release();
  assert.equal(await checkpoint, true);
  assert.equal(lease.held(), true);
  assert.deepEqual(events, ["first interactive answer", "second interactive answer", "restore exact benchmark configuration"]);
  assert.equal(await lease.checkpoint({ resume: async () => assert.fail("No foreground request needs a reload") }), false);
  lease.release(); lease.release();
  assert.equal(scheduler.busy(), false);
});

test("cancelling a paused job does not race its baseline cleanup against foreground generation", async () => {
  const scheduler = createGpuScheduler();
  const controller = new AbortController();
  const lease = await scheduler.acquireBackground({ id: "tuning", signal: controller.signal });
  const foreground = scheduler.acquireForeground({ id: "chat" });
  const wait = assert.rejects(lease.checkpoint({ resume: async () => assert.fail("Cancelled trials must not resume") }), /Stop measurements/);
  const chat = await foreground;
  controller.abort(new Error("Stop measurements"));
  await wait;
  let restored = false;
  const cleanup = lease.runCleanup(async () => { restored = true; assert.equal(scheduler.status().active.id, "tuning"); });
  await delay(10);
  assert.equal(restored, false);
  assert.equal(scheduler.status().active.id, "chat");
  chat.release();
  await cleanup;
  assert.equal(restored, true);
  lease.release();
});

test("a failed restore never grants another request until its cleanup and release finish", async () => {
  const scheduler = createGpuScheduler();
  const lease = await scheduler.acquireBackground({ id: "benchmark" });
  const first = scheduler.acquireForeground({ id: "first" });
  const failed = assert.rejects(lease.checkpoint({ resume: async () => { throw new Error("GGUF mount vanished"); } }), /GGUF mount vanished/);
  (await first).release();
  await failed;
  const second = scheduler.acquireForeground({ id: "second" });
  await delay(10);
  assert.equal(scheduler.status().active.id, "benchmark");
  await lease.runCleanup(async () => assert.equal(scheduler.status().foregroundQueued, 1));
  lease.release();
  (await second).release();
});

test("gateway wait deadlines remove only their scheduler waiter and preserve background ownership", async () => {
  const scheduler = createGpuScheduler();
  const lease = await scheduler.acquireBackground({ id: "benchmark" });
  const records = [];
  const gateway = createInferenceGateway({ scheduler, queueTimeoutMs: 20,
    prepare: async () => assert.fail("The background answer has not finished"), forward: async () => assert.fail(), record: async (meta) => records.push(meta),
  });
  await assert.rejects(gateway.submit({ client, alias: "current", body: input() }), { code: "gateway_queue_timeout" });
  assert.equal(scheduler.status().active.id, "benchmark");
  assert.equal(scheduler.status().foregroundQueued, 0);
  assert.equal(records[0].loadMs, 0);
  assert.equal(await lease.checkpoint({ resume: async () => assert.fail() }), false);
  lease.release(); await gateway.close();
});

test("gateway timeout keeps preparation and rollback leased before background model resumption", async () => {
  const scheduler = createGpuScheduler();
  const lease = await scheduler.acquireBackground({ id: "benchmark" });
  const rollback = deferred();
  let signal; let resumed = false;
  const gateway = createInferenceGateway({ scheduler, requestTimeoutMs: 20,
    prepare: async (item) => { signal = item.signal; await rollback.promise; return {}; }, forward: async () => assert.fail("Timed-out preparation cannot forward"),
  });
  const request = assert.rejects(gateway.submit({ client, alias: "current", body: input() }), { code: "gateway_request_timeout" });
  const checkpoint = lease.checkpoint({ resume: async () => { resumed = true; } });
  await until(() => signal?.aborted);
  assert.equal(resumed, false);
  assert.equal(scheduler.status().active.priority, "foreground");
  rollback.resolve();
  await request; await checkpoint;
  assert.equal(resumed, true);
  lease.release(); await gateway.close();
});

test("gateway shutdown while waiting never releases or interrupts the background answer", async () => {
  const scheduler = createGpuScheduler();
  const lease = await scheduler.acquireBackground({ id: "benchmark" });
  const gateway = createInferenceGateway({ scheduler, prepare: async () => assert.fail(), forward: async () => assert.fail() });
  const request = assert.rejects(gateway.submit({ client, alias: "current", body: input() }), { code: "gateway_closed" });
  assert.equal(scheduler.status().foregroundQueued, 1);
  await gateway.close(); await request;
  assert.equal(scheduler.status().foregroundQueued, 0);
  assert.equal(scheduler.status().active.id, "benchmark");
  lease.release();
});

test("closing the scheduler rejects waiters without stealing an active GPU lease", async () => {
  const scheduler = createGpuScheduler();
  const lease = await scheduler.acquireBackground({ id: "benchmark" });
  const foreground = assert.rejects(scheduler.acquireForeground({ id: "chat" }), { code: "gpu_scheduler_closed" });
  scheduler.close(); await foreground;
  assert.equal(scheduler.status().active.id, "benchmark");
  assert.equal(scheduler.status().queued.length, 0);
  await assert.rejects(scheduler.acquireBackground({ id: "new" }), { code: "gpu_scheduler_closed" });
  lease.release();
  assert.equal(scheduler.busy(), false);
});

test("real benchmark runner drains interactive requests and restores exact launch before its next answer", async () => {
  const scheduler = createGpuScheduler();
  const baseline = config("benchmark", 16384);
  let installed = structuredClone(baseline);
  const state = { benchmarkSuites: [suite], benchmarkRuns: [] };
  const firstAnswer = deferred();
  const firstChat = deferred();
  let calls = 0; let firstSignal;
  const events = [];
  const runner = createBenchmarkRunner({ scheduler, store: memoryStore(state), settings: () => ({ telemetry: false }), sampleHardware: async () => ({}),
    identity: async () => ({ name: "Benchmark model", path: installed.modelPath, launch: structuredClone(installed) }),
    resume: async (snapshot) => {
      assert.equal(scheduler.status().active.kind, "benchmark");
      events.push("restore benchmark"); installed = structuredClone(snapshot.launch);
    },
    complete: async (_body, signal) => {
      assert.deepEqual(installed, baseline);
      assert.equal(scheduler.status().active.kind, "benchmark");
      events.push(`benchmark answer ${++calls}`);
      if (calls === 1) { firstSignal = signal; await firstAnswer.promise; }
      return completion();
    },
  });
  const gateway = createInferenceGateway({ scheduler,
    prepare: async ({ alias }) => { assert.equal(scheduler.status().active.priority, "foreground"); installed = config(alias); events.push(`load ${alias}`); return { modelPath: installed.modelPath }; },
    forward: async ({ alias, body }) => { assert.equal(body, bodies[alias]); events.push(`chat ${alias}`); if (alias === "one") await firstChat.promise; return {}; },
  });
  const bodies = { one: input(), two: input() };
  const benchmark = runner.run({ suiteId: "suite" });
  await until(() => calls === 1);
  const one = gateway.submit({ client, alias: "one", body: bodies.one });
  const two = gateway.submit({ client, alias: "two", body: bodies.two });
  assert.equal(firstSignal.aborted, false);
  assert.deepEqual(runner.foregroundConfig(), baseline);
  firstAnswer.resolve();
  await until(() => events.includes("chat one"));
  assert.equal(calls, 1);
  assert.equal(state.benchmarkRuns[0].waitingForForeground, true);
  firstChat.resolve();
  await Promise.all([one, two]);
  const result = await benchmark;
  assert.equal(result.status, "completed");
  assert.equal(result.scheduling.resumes, 1);
  assert.equal(result.results.length, 2);
  assert.deepEqual(events, ["benchmark answer 1", "load one", "chat one", "load two", "chat two", "restore benchmark", "benchmark answer 2"]);
  assert.deepEqual(installed, baseline);
  assert.equal(scheduler.busy(), false);
  assert.equal(runner.foregroundConfig(), null);
  await gateway.close();
});

test("cancelled standalone benchmark restores its original model only after foreground drains", async () => {
  const scheduler = createGpuScheduler();
  const baseline = config("benchmark");
  let installed = baseline; let calls = 0; let restores = 0;
  const firstAnswer = deferred(); const chatAnswer = deferred();
  const state = { benchmarkSuites: [suite], benchmarkRuns: [] };
  const runner = createBenchmarkRunner({ scheduler, store: memoryStore(state), settings: () => ({ telemetry: false }), sampleHardware: async () => ({}),
    identity: async () => ({ name: "benchmark", path: installed.modelPath, launch: structuredClone(installed) }),
    resume: async (snapshot) => { restores++; installed = snapshot.launch; },
    complete: async () => { calls++; await firstAnswer.promise; return completion(); },
  });
  const gateway = createInferenceGateway({ scheduler, prepare: async () => { installed = config("chat"); return {}; }, forward: async () => { await chatAnswer.promise; return {}; } });
  const benchmark = runner.run({ suiteId: "suite" });
  await until(() => calls === 1);
  const chat = gateway.submit({ client, alias: "current", body: input() });
  firstAnswer.resolve();
  await until(() => scheduler.status().active?.priority === "foreground");
  runner.cancel(runner.current().id);
  await delay(10);
  assert.equal(restores, 0);
  assert.equal(calls, 1);
  chatAnswer.resolve(); await chat;
  const result = await benchmark;
  assert.equal(result.status, "cancelled");
  assert.equal(restores, 1);
  assert.deepEqual(installed, baseline);
  assert.equal(scheduler.busy(), false);
  await gateway.close();
});

test("tuning resumes exact candidate, excludes foreground VRAM, and repeats warmup after reload", async () => {
  const scheduler = createGpuScheduler();
  const state = {};
  const baseline = config("original", 4096);
  let installed = baseline; let calls = 0;
  const warmup = deferred(); const chat = deferred(); const launches = [];
  const runner = createPerformanceTuning({ scheduler, store: memoryStore(state), available: () => true,
    baseline: async () => ({ model: "Original", config: structuredClone(baseline) }),
    prepare: async (value) => config("original", value.context),
    launch: async (value) => { assert.equal(scheduler.status().active.priority, "background"); launches.push(value.context); installed = structuredClone(value); },
    hardware: async () => { assert.equal(scheduler.status().active.priority, "background"); return { gpu: [{ memoryUsedMiB: installed.context }] }; },
    complete: async () => { assert.ok([512, 1024].includes(installed.context)); if (++calls === 1) await warmup.promise; return completion(); },
  });
  const gateway = createInferenceGateway({ scheduler,
    prepare: async () => { installed = config("chat", 99999); return {}; },
    forward: async () => { await chat.promise; return {}; },
  });
  await runner.start({ variants: [{ context: 512 }, { context: 1024 }] });
  await until(() => calls === 1);
  const request = gateway.submit({ client, alias: "current", body: input() });
  warmup.resolve();
  await until(() => state.tuningJobs[0].waitingForForeground);
  assert.deepEqual(runner.foregroundConfig(), baseline);
  const exposed = runner.foregroundConfig(); exposed.args.push("bad");
  assert.deepEqual(runner.foregroundConfig(), baseline);
  chat.resolve(); await request;
  await until(() => runner.current() === null);
  const job = state.tuningJobs[0];
  assert.equal(job.status, "completed"); assert.equal(job.restored, true);
  assert.deepEqual(launches, [512, 512, 1024, 4096]);
  assert.equal(calls, 7);
  assert.equal(job.results[0].resumeWarmups, 1);
  assert.equal(job.results[0].samples.length, 2);
  assert.equal(job.results[0].highestSampledGpuMiB, 512);
  assert.equal(job.results[1].highestSampledGpuMiB, 1024);
  assert.equal(job.scheduling.resumes, 1);
  assert.deepEqual(installed, baseline);
  assert.equal(scheduler.busy(), false);
  await gateway.close();
});

test("cancelled tuning waits for foreground completion before restoring and releasing its baseline", async () => {
  const scheduler = createGpuScheduler();
  const state = {};
  const baseline = config("original", 4096);
  let installed = baseline; let calls = 0;
  const warmup = deferred(); const chat = deferred(); const launches = [];
  const runner = createPerformanceTuning({ scheduler, store: memoryStore(state), available: () => true,
    baseline: async () => ({ model: "Original", config: structuredClone(baseline) }),
    prepare: async (value) => config("original", value.context),
    launch: async (value) => { assert.equal(scheduler.status().active.priority, "background"); launches.push(value.context); installed = value; },
    hardware: async () => ({ gpu: [] }),
    complete: async () => { calls++; await warmup.promise; return completion(); },
  });
  const gateway = createInferenceGateway({ scheduler, prepare: async () => { installed = config("chat"); return {}; }, forward: async () => { await chat.promise; return {}; } });
  const job = await runner.start({ variants: [{ context: 512 }, { context: 1024 }] });
  await until(() => calls === 1);
  const request = gateway.submit({ client, alias: "current", body: input() });
  warmup.resolve();
  await until(() => state.tuningJobs[0].waitingForForeground);
  runner.cancel(job.id);
  await until(() => state.tuningJobs[0].status === "restoring");
  assert.equal(scheduler.status().active.priority, "foreground");
  assert.deepEqual(launches, [512]);
  assert.equal(calls, 1);
  chat.resolve(); await request;
  await until(() => runner.current() === null);
  assert.deepEqual(launches, [512, 4096]);
  assert.equal(state.tuningJobs[0].status, "cancelled");
  assert.equal(state.tuningJobs[0].restored, true);
  assert.deepEqual(installed, baseline);
  assert.equal(scheduler.busy(), false);
  await gateway.close();
});

test("shootout shares its lease with per-question benchmarks and restores candidate, then original baseline", async () => {
  const scheduler = createGpuScheduler();
  const baseline = config("a", 32768);
  let installed = baseline; let calls = 0;
  const state = { benchmarkSuites: [suite], benchmarkRuns: [], shootoutJobs: [] };
  const firstAnswer = deferred(); const events = [];
  const launch = async (value) => { assert.equal(scheduler.status().active.kind, "shootout"); events.push(`launch ${value.modelPath} ${value.context}`); installed = structuredClone(value); };
  const benchmark = createBenchmarkRunner({ scheduler, store: memoryStore(state), settings: () => ({ telemetry: false }), sampleHardware: async () => ({}),
    identity: async () => ({ name: installed.modelPath, path: installed.modelPath, launch: structuredClone(installed) }),
    complete: async () => { assert.equal(scheduler.status().active.kind, "shootout"); assert.equal(installed.context, 1024); events.push(`answer ${installed.modelPath}`); if (++calls === 1) await firstAnswer.promise; return completion(); },
  });
  const runner = createModelShootouts({ scheduler, store: memoryStore(state), available: () => true, recording: () => ({ capturePrompts: true, captureBackend: true }),
    baseline: async () => ({ model: "Original", config: structuredClone(baseline) }),
    prepare: async (path) => ({ path, name: path, config: config(path.endsWith("a.gguf") ? "a" : "b", 1024) }),
    launch, runBenchmark: (...args) => benchmark.run(...args),
  });
  const gateway = createInferenceGateway({ scheduler,
    prepare: async () => { installed = runner.foregroundConfig(); assert.deepEqual(installed, baseline); events.push("foreground original baseline"); return {}; },
    forward: async () => { assert.deepEqual(installed, baseline); return {}; },
  });
  await runner.start({ suiteId: "suite", models: ["/models/a.gguf", "/models/b.gguf"] });
  await until(() => calls === 1);
  const request = gateway.submit({ client, alias: "current", body: input() });
  firstAnswer.resolve(); await request;
  await until(() => runner.current() === null);
  const job = state.shootoutJobs[0];
  assert.equal(job.status, "completed"); assert.equal(job.restored, true);
  assert.equal(job.results[0].scheduling.resumes, 1);
  assert.equal(job.scheduling.resumes, 1);
  assert.equal(state.benchmarkRuns.length, 2);
  assert.ok(state.benchmarkRuns.every((run) => run.results.length === 2 && run.status === "completed"));
  assert.deepEqual(events, ["launch /models/a.gguf 1024", "answer /models/a.gguf", "foreground original baseline", "launch /models/a.gguf 1024", "answer /models/a.gguf", "launch /models/b.gguf 1024", "answer /models/b.gguf", "answer /models/b.gguf", "launch /models/a.gguf 32768"]);
  assert.deepEqual(installed, baseline);
  assert.equal(scheduler.busy(), false);
  await gateway.close();
});
