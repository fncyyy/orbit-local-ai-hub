import assert from "node:assert/strict";
import test from "node:test";
import { activeJobs } from "../agent/active-jobs.mjs";

const at = "2026-10-08T10:00:00Z";

test("nothing running yields no jobs, even with finished or stale history", () => {
  assert.deepEqual(activeJobs(), []);
  assert.deepEqual(activeJobs({ benchmarkRuns: [{ id: "old", status: "running", results: [], total: 3 }], downloadJobs: [{ id: "d", status: "completed" }] }, {}), []);
});

test("downloads report byte progress and a cancel path", () => {
  const [job] = activeJobs({ downloadJobs: [{ id: "d 1", status: "downloading", filename: "dir/Qwen.gguf", bytes: 50, totalBytes: 200, createdAt: at, url: "https://secret" }] });
  assert.deepEqual(job, { id: "download:d 1", kind: "download", title: "Model download", detail: "Qwen.gguf", status: "downloading", startedAt: at, page: "Models", progress: { done: 50, total: 200, unit: "bytes" }, cancel: "/api/downloads/d%201/cancel", waiting: false });
  assert.ok(!JSON.stringify(job).includes("secret"));
  assert.equal(activeJobs({ downloadJobs: [{ id: "q", status: "queued", bytes: 0 }] })[0].progress, null);
});

test("runner-owned jobs only appear when their runner reports them active", () => {
  const state = {
    benchmarkRuns: [{ id: "b", status: "running", suiteName: "MMLU", model: "/m/A.gguf", results: [{ answer: "private" }, {}], total: 5, waitingForForeground: true }],
    tuningJobs: [{ id: "t", status: "measuring", configurations: [{}, {}, {}], results: [{ status: "completed" }, { status: "running" }] }],
    shootoutJobs: [{ id: "s", status: "benchmarking", suiteName: "Code", models: [{}, {}], results: [{ status: "completed" }, { status: "benchmarking" }] }],
    checkRuns: [{ id: "c", kind: "doctor", name: "Doctor", status: "running", completed: 1, total: 4 }],
  };
  const jobs = activeJobs(state, { benchmark: "b", tuning: "t", shootout: "s", check: "c", launch: { id: "l", status: "loading", modelPath: "/m/B.gguf", createdAt: at } });
  assert.deepEqual(jobs.map((job) => [job.kind, job.progress && `${job.progress.done}/${job.progress.total} ${job.progress.unit}`, job.cancel]), [
    ["launch", null, null],
    ["shootout", "1/2 models", "/api/shootouts/s/cancel"],
    ["benchmark", "2/5 answers", "/api/benchmarks/b/cancel"],
    ["tuning", "1/3 configurations", "/api/tuning/t/cancel"],
    ["check", "1/4 checks", "/api/checks/runs/c/cancel"],
  ]);
  assert.equal(jobs[2].waiting, true);
  assert.ok(!JSON.stringify(jobs).includes("private"));
});

test("benchmarks inside a shootout are represented by the shootout", () => {
  assert.deepEqual(activeJobs({ benchmarkRuns: [{ id: "b", shootoutId: "s", status: "running", results: [], total: 2 }] }, { benchmark: "b" }), []);
});

test("the jobs endpoint receives a launch ID from the real launch manager", () => {
  const state = { launchJobs: [{ id: "local", status: "loading", modelPath: "/models/new.gguf", createdAt: at }] };
  const [job] = activeJobs(state, { launch: "local" });
  assert.equal(job.detail, "new.gguf");
  assert.equal(job.status, "loading");
  assert.deepEqual(activeJobs(state, { launch: "absent" }), []);
});
