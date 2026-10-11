import assert from "node:assert/strict";
import test from "node:test";
import { createModelShootouts, summarizeShootoutRun } from "../agent/model-shootouts.mjs";

function setup(overrides = {}) {
  const state = { benchmarkSuites: [{ id: "suite", name: "Trust suite", tests: [{ id: "one", prompt: "One?" }] }], shootoutJobs: [] };
  const launches = [];
  const benchmarkCalls = [];
  const baseline = { config: { modelPath: "/models/a.gguf", context: 131072, gpuLayers: 65, extraArgs: ["--mmproj", "/models/a-projector.gguf"], args: ["--model", "/models/a.gguf", "--mmproj", "/models/a-projector.gguf"] }, model: "A" };
  const runner = createModelShootouts({
    store: { load: async () => structuredClone(state), update: async (mutate) => mutate(state) },
    available: () => true,
    recording: () => ({ capturePrompts: true, captureBackend: true }),
    baseline: async () => baseline,
    prepare: async (path, config, profile) => ({ path, name: path.split("/").at(-1), config: { ...config, ...profile, modelPath: path, args: ["--model", path] } }),
    launch: async (config) => { launches.push(config.modelPath); },
    runBenchmark: async (body, progress, options) => {
      benchmarkCalls.push({ body, options });
      progress({ runId: `run-${benchmarkCalls.length}` });
      return { id: `run-${benchmarkCalls.length}`, status: "completed", score: benchmarkCalls.length * 10, scoredCount: 1, results: [{}] };
    },
    ...overrides,
  });
  return { state, runner, launches, benchmarkCalls };
}

async function settled(runner) {
  for (let attempt = 0; attempt < 100 && runner.current(); attempt++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(runner.current(), null);
}

test("shootout freezes suite, links per-model runs, and restores baseline after comparison", async () => {
  const h = setup();
  await h.runner.start({ suiteId: "suite", models: ["/models/a.gguf", "/models/b.gguf"] });
  h.state.benchmarkSuites[0].tests[0].prompt = "Changed later";
  await settled(h.runner);
  const job = h.state.shootoutJobs[0];
  assert.equal(job.status, "completed");
  assert.equal(job.restored, true);
  assert.deepEqual(h.launches, ["/models/a.gguf", "/models/b.gguf", "/models/a.gguf"]);
  assert.equal(job.sharedProfile.context, 8192);
  assert.deepEqual(job.models.map((model) => model.config.extraArgs), [[], []]);
  assert.deepEqual(job.baseline.config.extraArgs, ["--mmproj", "/models/a-projector.gguf"]);
  assert.deepEqual(job.results.map((result) => result.runId), ["run-1", "run-2"]);
  assert.equal(h.benchmarkCalls[0].options.suiteSnapshot.tests[0].prompt, "One?");
  assert.equal(h.benchmarkCalls[1].options.suiteSnapshot.tests[0].prompt, "One?");
  assert.equal(h.benchmarkCalls[0].body.temperature, 0);
  assert.equal(h.benchmarkCalls[1].options.expectedModelPath, "/models/b.gguf");
  assert.match(job.suiteFingerprint, /^[a-f0-9]{64}$/);
});

test("candidate launch failure is retained and later candidate still runs before baseline restore", async () => {
  const h = setup({ launch: async (config) => { h.launches.push(config.modelPath); if (config.modelPath === "/models/b.gguf") throw new Error("OOM"); } });
  await h.runner.start({ suiteId: "suite", models: ["/models/a.gguf", "/models/b.gguf", "/models/c.gguf"] });
  await settled(h.runner);
  const job = h.state.shootoutJobs[0];
  assert.equal(job.status, "completed_with_errors");
  assert.equal(job.results[1].status, "failed");
  assert.match(job.results[1].error, /OOM/);
  assert.equal(job.results[2].status, "completed");
  assert.equal(h.launches.at(-1), "/models/a.gguf");
});

test("cancel aborts the in-flight benchmark and restores original config before unlocking", async () => {
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const h = setup({ runBenchmark: async (_body, progress, options) => {
    progress({ runId: "run-blocked" }); entered();
    return new Promise((resolve) => options.signal.addEventListener("abort", () => resolve({ id: "run-blocked", status: "cancelled", score: null, scoredCount: 0, results: [] }), { once: true }));
  } });
  const job = await h.runner.start({ suiteId: "suite", models: ["/models/a.gguf", "/models/b.gguf"] });
  await started;
  await assert.rejects(h.runner.start({ suiteId: "suite", models: ["/models/a.gguf", "/models/b.gguf"] }), /Wait for/);
  h.runner.cancel(job.id);
  await settled(h.runner);
  assert.equal(h.state.shootoutJobs[0].status, "cancelled");
  assert.equal(h.state.shootoutJobs[0].restored, true);
  assert.equal(h.launches.at(-1), "/models/a.gguf");
});

test("startup recovery restores the saved baseline and keeps completed candidate evidence", async () => {
  const h = setup();
  h.state.shootoutJobs = [{ id: "old", status: "benchmarking", baseline: { config: { modelPath: "/models/a.gguf" } }, results: [{ index: 0, runId: "saved", status: "completed" }] }];
  await h.runner.recover();
  assert.equal(h.state.shootoutJobs[0].status, "interrupted");
  assert.equal(h.state.shootoutJobs[0].restored, true);
  assert.equal(h.state.shootoutJobs[0].results[0].runId, "saved");
  assert.deepEqual(h.launches, ["/models/a.gguf"]);
});

test("failed restoration is explicit and shootout refuses non-recorded comparisons", async () => {
  const h = setup({ launch: async (config) => { if (config.modelPath === "/models/a.gguf") throw new Error("mount missing"); } });
  await h.runner.start({ suiteId: "suite", models: ["/models/b.gguf", "/models/c.gguf"] });
  await settled(h.runner);
  assert.equal(h.state.shootoutJobs[0].status, "restore_failed");
  assert.match(h.state.shootoutJobs[0].restoreError, /mount missing/);
  const noCapture = setup({ recording: () => ({ capturePrompts: false, captureBackend: true }) });
  await assert.rejects(noCapture.runner.start({ suiteId: "suite", models: ["/models/a.gguf", "/models/b.gguf"] }), /Enable prompt/);
  assert.equal(noCapture.state.shootoutJobs.length, 0);
});

test("shootout speed uses server timings only and keeps missing timings unavailable", () => {
  const measured = summarizeShootoutRun({ results: [
    { durationMs: 1000, timings: { predicted_per_second: 40, prompt_per_second: 100 } },
    { durationMs: 3000, timings: { predicted_per_second: 60, prompt_per_second: 200 } },
  ] });
  assert.deepEqual(measured, { generationTokensPerSecond: 50, promptTokensPerSecond: 150, meanAnswerMs: 2000 });
  assert.deepEqual(summarizeShootoutRun({ results: [{ durationMs: 2000, timings: null }] }), { generationTokensPerSecond: null, promptTokensPerSecond: null, meanAnswerMs: 2000 });
});
