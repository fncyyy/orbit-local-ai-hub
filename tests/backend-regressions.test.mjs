import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createBenchmarkRunner } from "../agent/benchmark-runner.mjs";
import { buildInferenceRuntimeStatus, createInferenceRuntimeTracker } from "../agent/inference-runtime.mjs";
import { createCpuSampler, cachedSampler } from "../agent/telemetry.mjs";
import { createStore } from "../agent/store.mjs";

async function temporaryStore(prefix = "orbit-backend-regression-") {
  const directory = await mkdtemp(join(os.tmpdir(), prefix));
  return createStore(join(directory, "orbit-state.json"));
}

function suiteWithTests(count, { scoring = { type: "choice", answer: "A" } } = {}) {
  return {
    id: `regression-suite-${count}-${Math.random().toString(36).slice(2)}`,
    name: "Regression suite",
    description: "Synthetic backend regression suite",
    generation: { maxTokens: 4096, reasoning: "off" },
    source: { name: "Synthetic test data" },
    tests: Array.from({ length: count }, (_, index) => ({
      id: `question-${index + 1}`,
      category: "Synthetic",
      prompt: `Question ${index + 1}`,
      ...(scoring ? { scoring } : {}),
    })),
  };
}

async function storeForSuite(suite) {
  const store = await temporaryStore();
  await store.update((state) => { state.benchmarkSuites = [suite]; });
  return store;
}

function completion(content = "A") {
  return {
    value: {
      choices: [{
        message: { content, reasoning_content: "private reasoning" },
        finish_reason: "stop",
      }],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
      timings: { promptMs: 1, generationMs: 2 },
    },
    durationMs: 3,
  };
}

function makeRunner({ store, complete, settings = () => ({}) , sampleHardware = async () => ({ cpu: 25 }) } = {}) {
  return createBenchmarkRunner({
    store,
    complete,
    identity: async () => ({ name: "Synthetic model", path: "/models/synthetic.gguf", sessionId: "synthetic-session", launch: null }),
    sampleHardware,
    settings,
  });
}

test("a failed store mutation does not poison later queued updates", async () => {
  const store = await temporaryStore("orbit-store-queue-regression-");

  await assert.rejects(
    store.update(() => { throw new Error("transient mutation failure"); }),
    /transient mutation failure/,
  );

  await store.update((state) => { state.experiments.push({ id: "after-failure" }); });
  const state = await store.load();
  assert.deepEqual(state.experiments.map((experiment) => experiment.id), ["after-failure"]);
});

test("runs benchmark suites with more than twenty questions and persists every answer", async () => {
  const suite = suiteWithTests(25);
  const store = await storeForSuite(suite);
  const calls = [];
  const runner = makeRunner({
    store,
    complete: async (request) => {
      calls.push(request.messages.at(-1).content);
      return completion("A");
    },
  });

  const run = await runner.run({ suiteId: suite.id });

  assert.equal(run.status, "completed");
  assert.equal(run.total, 25);
  assert.equal(run.results.length, 25);
  assert.equal(calls.length, 25);
  assert.equal(run.scoredCount, 25);
  assert.equal(run.score, 100);
  assert.equal((await store.load()).benchmarkRuns[0].results.length, 25);
  assert.equal(runner.current(), null);
});

test("persists partial benchmark results after a failure and releases the active lock", async () => {
  const suite = suiteWithTests(2);
  const store = await storeForSuite(suite);
  let calls = 0;
  const runner = makeRunner({
    store,
    complete: async () => {
      calls += 1;
      if (calls === 2) throw new Error("inference failed");
      return completion("A");
    },
  });

  const failed = await runner.run({ suiteId: suite.id });
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "inference failed");
  assert.equal(failed.results.length, 1);
  assert.equal(runner.current(), null);

  const persisted = (await store.load()).benchmarkRuns.find((run) => run.id === failed.id);
  assert.equal(persisted.status, "failed");
  assert.equal(persisted.results.length, 1);

  const retry = await runner.run({ suiteId: suite.id });
  assert.equal(retry.status, "completed");
  assert.equal(retry.results.length, 2);
  assert.equal(runner.current(), null);
});

test("persists partial benchmark results after cancellation and releases the active lock", async () => {
  const suite = suiteWithTests(2);
  const store = await storeForSuite(suite);
  const runner = makeRunner({ store, complete: async () => completion("A") });

  const cancelled = await runner.run({ suiteId: suite.id }, (progress) => {
    if (progress.completed === 1) runner.cancel(progress.runId);
  });

  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.results.length, 1);
  assert.equal(runner.current(), null);
  const persisted = (await store.load()).benchmarkRuns.find((run) => run.id === cancelled.id);
  assert.equal(persisted.status, "cancelled");
  assert.equal(persisted.results.length, 1);

  const retry = await runner.run({ suiteId: suite.id });
  assert.equal(retry.status, "completed");
  assert.equal(retry.results.length, 2);
});

test("disabled benchmark recording omits prompt, output, model, and runtime capture", async () => {
  const suite = suiteWithTests(1);
  const store = await storeForSuite(suite);
  let hardwareCalls = 0;
  const runner = makeRunner({
    store,
    settings: () => ({ telemetry: false, capturePrompts: false, captureBackend: false }),
    sampleHardware: async () => {
      hardwareCalls += 1;
      return { cpu: 99 };
    },
    complete: async () => completion("SECRET OUTPUT"),
  });

  const run = await runner.run({ suiteId: suite.id });
  const result = run.results[0];

  assert.deepEqual(run.recording, { telemetry: false, capturePrompts: false, captureBackend: false });
  assert.equal(run.model, "Not recorded");
  assert.equal(run.modelSnapshot, null);
  assert.equal(run.generation, null);
  assert.deepEqual(run.suiteSnapshot.testIds, [suite.tests[0].id]);
  assert.equal("tests" in run.suiteSnapshot, false);
  assert.equal(result.prompt, "");
  assert.equal(result.response, "");
  assert.equal(result.reasoning, null);
  assert.equal(result.captureOmitted, true);
  assert.deepEqual(result.attempts, []);
  assert.equal(result.timings, null);
  assert.equal(result.hardware, null);
  assert.equal(hardwareCalls, 0);
  assert.doesNotMatch(JSON.stringify(run), /SECRET OUTPUT|private reasoning/);
});

test("unscored benchmark answers retain null score and do not affect the run average", async () => {
  const suite = suiteWithTests(1, { scoring: null });
  const store = await storeForSuite(suite);
  const runner = makeRunner({ store, complete: async () => completion("A free-form answer") });

  const run = await runner.run({ suiteId: suite.id });

  assert.equal(run.results[0].status, "unscored");
  assert.equal(run.results[0].score, null);
  assert.equal(run.scoredCount, 0);
  assert.equal(run.score, null);
  assert.match(run.summary, /No scored result is available/);
});

test("shared telemetry samplers deduplicate in-flight work and retry after failure", async () => {
  let now = 0;
  let calls = 0;
  const sampler = cachedSampler(async () => {
    calls += 1;
    if (calls === 1) throw new Error("temporary sample failure");
    return { calls };
  }, 100, () => now);

  const first = sampler();
  const duplicate = sampler();
  await assert.rejects(first, /temporary sample failure/);
  await assert.rejects(duplicate, /temporary sample failure/);
  assert.equal(calls, 1);

  const retried = await sampler();
  assert.deepEqual(retried, { calls: 2 });
  assert.deepEqual(await sampler(), { calls: 2 });
  assert.equal(calls, 2);

  now = 101;
  assert.deepEqual(await sampler(), { calls: 3 });
  assert.equal(calls, 3);
});

test("CPU sampler computes a real cumulative counter delta", () => {
  const sample = createCpuSampler();
  const cpu = (user, system, idle, nice = 0, irq = 0) => ({ times: { user, system, idle, nice, irq } });

  assert.equal(sample([cpu(100, 100, 800), cpu(50, 50, 900)]), null);
  assert.equal(sample([cpu(200, 150, 900), cpu(100, 100, 950)]), 63);
});

test("retained throughput is cleared when the model process session changes", () => {
  const track = createInferenceRuntimeTracker({ now: () => 1_000 });
  const props = { model_alias: "Synthetic", model_ftype: "Q4_K_M", model_path: "/models/synthetic.gguf", total_slots: 1, default_generation_settings: { n_ctx: 4096 } };
  const firstService = { healthy: true, pid: 100, startedAt: "2026-09-05T10:00:00.000Z" };
  const secondService = { healthy: true, pid: 101, startedAt: "2026-09-05T10:05:00.000Z" };
  const measuredMetrics = "llamacpp:predicted_tokens_seconds 72.5\nllamacpp:requests_processing 0\n";
  const emptyMetrics = "llamacpp:predicted_tokens_seconds 0\nllamacpp:requests_processing 0\n";

  const first = buildInferenceRuntimeStatus({ props, metricsText: measuredMetrics, service: firstService });
  const measured = track(first, measuredMetrics);
  assert.equal(measured.throughput.tokensPerSecond, 72.5);

  const retained = track(buildInferenceRuntimeStatus({ props, metricsText: emptyMetrics, service: firstService }), emptyMetrics);
  assert.equal(retained.throughput.tokensPerSecond, 72.5);
  assert.equal(retained.throughput.source, "retained");

  const fresh = track(buildInferenceRuntimeStatus({ props, metricsText: emptyMetrics, service: secondService }), emptyMetrics);
  assert.equal(fresh.sessionId, "101:2026-09-05T10:05:00.000Z");
  assert.equal(fresh.throughput.tokensPerSecond, null);
  assert.equal(fresh.throughput.source, null);
  assert.equal(fresh.throughput.stale, false);
  assert.equal(fresh.requests.lastActivityAt, null);
});
