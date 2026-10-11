import assert from "node:assert/strict";
import test from "node:test";
import { createBenchmarkRunner } from "../agent/benchmark-runner.mjs";

function setup(complete) {
  const state = { benchmarkSuites: [], benchmarkRuns: [] };
  const runner = createBenchmarkRunner({
    store: { load: async () => structuredClone(state), update: async (mutate) => mutate(state) },
    complete,
    identity: async () => ({ name: "Candidate", path: "/models/candidate.gguf", launch: { context: 4096 } }),
    sampleHardware: async () => ({ gpu: [] }),
    settings: () => ({ telemetry: false, capturePrompts: true, captureBackend: true }),
    available: (options) => options.shootoutId === "group",
  });
  return { runner, state };
}

test("internal shootout run persists immutable suite provenance and linked candidate", async () => {
  const h = setup(async () => ({ durationMs: 25, value: { choices: [{ message: { content: "A" }, finish_reason: "stop" }], usage: { completion_tokens: 1 } } }));
  const suite = { id: "suite", name: "Frozen", tests: [{ id: "q1", prompt: "Pick A", scoring: { type: "choice", answer: "A" } }] };
  const result = await h.runner.run({ suiteId: "suite", temperature: 0 }, () => {}, { suiteSnapshot: suite, shootoutId: "group", candidateIndex: 1, expectedModelPath: "/models/candidate.gguf" });
  suite.tests[0].prompt = "Changed";
  assert.equal(result.status, "completed");
  assert.equal(result.shootoutId, "group");
  assert.equal(result.candidateIndex, 1);
  assert.equal(result.suiteSnapshot.tests[0].prompt, "Pick A");
  assert.equal(result.generationPlan[0].primary.temperature, 0);
  assert.match(result.suiteFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(h.state.benchmarkRuns[0].id, result.id);
  await assert.rejects(h.runner.run({ suiteId: "suite" }), /shootout/);
});

test("parent cancellation aborts the live completion and records a cancelled run", async () => {
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const h = setup((_body, signal) => new Promise((_resolve, reject) => {
    entered();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const controller = new AbortController();
  const pending = h.runner.run({ suiteId: "suite" }, () => {}, { suiteSnapshot: { id: "suite", name: "One", tests: [{ id: "q1", prompt: "Hello" }] }, shootoutId: "group", expectedModelPath: "/models/candidate.gguf", signal: controller.signal });
  await started;
  controller.abort(new Error("Cancelled by user"));
  const result = await pending;
  assert.equal(result.status, "cancelled");
  assert.equal(h.state.benchmarkRuns[0].status, "cancelled");
});
