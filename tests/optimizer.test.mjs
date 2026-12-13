import test from "node:test";
import assert from "node:assert/strict";
import { createPerformanceTuning } from "../agent/performance-tuning.mjs";
import { inspectMachine, rank, scoreTrial, proposals, extendSearch } from "../agent/optimizer.mjs";
import { createLlamaLaunchConfig } from "../agent/inference-launch.mjs";
import { createTuningHandler } from "../agent/routes/tuning.mjs";
import { collectCheckedCompletion } from "../agent/checked-completion.mjs";

const model = {
  executable: "/bin/llama",
  workingDirectory: "/models",
  modelPath: "/models/sample.gguf",
  context: 4096,
  batch: 512,
  microBatch: 128,
  gpuLayers: -1,
  threads: 4,
  parallel: 2,
  extraArgs: ["--jinja"],
};
const build = (body) => createLlamaLaunchConfig(body, model, 1234);
const base = build(model);
const machine = {
  gpu: [{ name: "Fixture", memoryTotalMiB: 16384 }],
  power: true,
  baselineId: "v1",
  signature: "m1",
  cores: 12,
  freeMiB: 8000,
  availableRam: 8e9,
  sizeBytes: 4e9,
  trainedContext: 8192,
  metadata: { architecture: "llama", headCountKv: 8, headCount: 32, blockCount: 32, keyLength: 128, valueLength: 128 },
};
function row(index, speed, efficiency, context) {
  return {
    index,
    status: "completed",
    qualityPassed: true,
    samples: [0, 1].map(() => ({ timings: { predicted_per_second: speed } })),
    metrics: { generationTokensPerSecond: speed, tokensPerJoule: efficiency },
    config: { context },
  };
}
test("ranking uses the 95% threshold, rejects failed checks and requires complete power samples", () => {
  const results = [row(0, 100, 0.3, 8192), row(1, 95, 0.4, 4096), row(2, 94, 0.5, 16384), { ...row(3, 105, 1, 32768), qualityPassed: false }];
  for (const [goal, index] of Object.entries({ speed: 0, efficiency: 2, balanced: 1, context: 2 })) assert.equal(rank(results, goal).index, index);
  const sample = { durationMs: 2000, joules: 500, firstTokenMs: 100, usage: { completion_tokens: 100 } };
  assert.deepEqual(scoreTrial([sample, sample]), { tokensPerJoule: 0.2, meanPowerW: 250, firstTokenMs: 100 });
  assert.equal(scoreTrial([sample, { ...sample, joules: null }]).tokensPerJoule, null);
  assert.equal(rank([row(0, 100, null, 2048)], "efficiency"), undefined);
});
test("context trials respect trained context, reject excessive VRAM and retain extra arguments", async () => {
  const job = { configurations: [base], baseline: { config: base }, profile: "context", skipped: [] };
  const candidates = proposals(base, machine, "context");
  assert.ok(candidates.some((c) => c.context === 8192));
  assert.ok(candidates.every((c) => c.context <= 8192 && c.extraArgs.includes("--jinja")));
  await extendSearch(job, { ...machine, freeMiB: 0, gpu: [{ memoryTotalMiB: 64 }] }, build, new AbortController().signal);
  assert.equal(job.configurations.length, 1);
  assert.ok(job.skipped.some((detail) => detail.includes("VRAM")));
});
function fixture(options = {}) {
  const state = {},
    launches = [];
  const store = { load: async () => structuredClone(state), update: async (fn) => fn(state) };
  const runner = createPerformanceTuning({
    store,
    available: () => true,
    inspect: async () => machine,
    baseline: async () => ({ config: base, model: "sample" }),
    prepare: build,
    launch: async (config) => launches.push(config),
    hardware: async () => ({ gpu: [{ powerDrawW: 100, temperatureC: 61, memoryUsedMiB: 4096 }] }),
    stream: async (body) => {
      const speed = launches.at(-1).threads === 8 ? 75 : 50;
      return {
        durationMs: 1,
        firstTokenMs: 1,
        value: {
          choices: [
            {
              finish_reason: "stop",
              message: { content: body.messages[0].content.includes("23 + 19") ? "42" : "A test reply that contains sufficient text to complete the trial." },
            },
          ],
          timings: { predicted_per_second: speed, prompt_per_second: 200 },
          usage: { completion_tokens: 80 },
        },
      };
    },
    ...options,
  });
  return { runner, store, launches, job: () => state.tuningJobs[0] };
}
const request = { profile: "speed", confirmRestart: true, baselineId: "v1" };
async function run(h) {
  await h.runner.start(request);
  while (h.runner.current()) await new Promise((resolve) => setImmediate(resolve));
  return h.job();
}
test("automatic tuning measures and refines the winner, then restores without applying it", async () => {
  const h = fixture();
  const job = await run(h);
  assert.equal(job.restored, true);
  assert.deepEqual(h.launches.at(-1), base);
  assert.equal(job.configurations.length, 6);
  assert.equal(job.results[4].config.threads, 8);
  assert.equal(job.results[job.recommendedIndex].metrics.generationTokensPerSecond, 75);
  assert.equal(job.results[0].samples.length, 2);
  assert.equal(job.results[0].peakTemperatureC, 61);
  const handler = createTuningHandler({
    store: h.store,
    inspectTuning: async () => ({ ...machine, baselineId: "v2" }),
    launchJobs: { start: () => assert.fail("stale launch") },
  });
  const req = {
    method: "POST",
    headers: { "content-type": "application/json" },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify({ index: job.recommendedIndex }));
    },
  };
  await assert.rejects(handler(req, {}, new URL("http://localhost/api/tuning/" + job.id + "/apply")), { status: 409 });
});
test("stale plans, missing consent, unmetered efficiency and failed quality checks cannot change the launch", async () => {
  const h = fixture({ inspect: async () => ({ ...machine, power: false }) });
  for (const diff of [{ baselineId: "old" }, { confirmRestart: false }, { profile: "balanced" }, { profile: "unknown" }])
    await assert.rejects(h.runner.start({ ...request, ...diff }));
  assert.equal(h.launches.length, 0);
  const failed = await run(fixture({ stream: async () => ({ durationMs: 1, value: { choices: [{ message: { content: "99" } }] } }) }));
  assert.equal(failed.status, "failed");
  assert.equal(failed.restored, true);
  assert.equal(failed.recommendedIndex, undefined);
});
test("a failed restore suppresses the automatic winner", async () => {
  let h;
  h = fixture({
    launch: async (c) => {
      if (c === base && h.launches.length) throw Error("restore failed");
      h.launches.push(c);
    },
  });
  const job = await run(h);
  assert.equal(job.status, "restore_failed");
  assert.equal(job.recommendedIndex, undefined);
});
test("streamed llama.cpp timings survive usage-only final frames", async () => {
  const frames = [
    { choices: [{ delta: { content: "42" } }] },
    { choices: [{ finish_reason: "stop" }], timings: { predicted_per_second: 22 } },
    { usage: { completion_tokens: 1 } },
  ];
  const raw = frames.map((f) => "data: " + JSON.stringify(f) + "\n\n").join("") + "data: [DONE]\n\n";
  const result = await collectCheckedCompletion({
    body: { stream: true },
    signal: new AbortController().signal,
    prepared: {},
    fetchImpl: async () => new Response(raw, { headers: { "content-type": "text/event-stream" } }),
  });
  assert.equal(result.value.timings.predicted_per_second, 22);
  assert.equal(result.value.usage.completion_tokens, 1);
  assert.ok(result.firstTokenMs >= 0);
});

test("a driver mismatch blocks inspection before proposing any restarts", async () => {
  const gpu = { unavailable: true, reason: "NVIDIA driver/library version mismatch." };
  await assert.rejects(inspectMachine({}, { gpu }), { status: 409, message: gpu.reason });
});
