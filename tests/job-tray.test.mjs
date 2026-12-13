import assert from "node:assert/strict";
import test from "node:test";
import { elapsedSince, jobLabel, progressPercent, progressText, statusText } from "../app/job-format.mjs";
import { TOAST_LIMIT, dismissToast, pushToast, toastDuration } from "../app/toasts.mjs";

const job = (extra) => ({ id: "x", kind: "benchmark", title: "Benchmark", detail: "", status: "running", page: "Benchmarks", progress: null, cancel: null, waiting: false, ...extra });

test("job progress formats counts and bytes", () => {
  const download = job({ title: "Model download", progress: { done: 1.5 * 1024 ** 3, total: 4 * 1024 ** 3, unit: "bytes" } });
  assert.equal(progressText(download), "1.5 GB of 4.0 GB");
  assert.equal(progressPercent(download), 37.5);
  assert.equal(jobLabel(download), "Model download · 37%");
  const benchmark = job({ progress: { done: 3, total: 50, unit: "answers" } });
  assert.equal(progressText(benchmark), "3 of 50 answers");
  assert.equal(jobLabel(benchmark), "Benchmark · 3/50");
  assert.equal(progressText(job()), null);
  assert.equal(progressPercent(job()), null);
});

test("jobs without progress show their status, including foreground waits", () => {
  assert.equal(jobLabel(job({ title: "Model launch", status: "loading" })), "Model launch: loading");
  assert.equal(jobLabel(job({ waiting: true })), "Benchmark: waiting");
  assert.equal(statusText(job({ status: "completed_with_errors" })), "Completed with errors");
  assert.equal(statusText(job({ waiting: true })), "Paused");
});

test("elapsed time is compact", () => {
  const now = Date.parse("2026-10-08T12:00:00Z");
  assert.equal(elapsedSince("2026-10-08T11:59:15Z", now), "45s");
  assert.equal(elapsedSince("2026-10-08T11:57:50Z", now), "2m 10s");
  assert.equal(elapsedSince("2026-10-08T09:30:00Z", now), "2h 30m");
  assert.equal(elapsedSince("nope", now), null);
});

test("toasts dedupe repeated messages and keep only the newest few", () => {
  let toasts = [];
  for (let index = 0; index < TOAST_LIMIT + 2; index++) toasts = pushToast(toasts, { id: String(index), message: `m${index}` });
  assert.deepEqual(toasts.map((item) => item.message), ["m2", "m3", "m4"]);
  toasts = pushToast(toasts, { id: "again", message: "m2" });
  assert.deepEqual(toasts.map((item) => item.id), ["3", "4", "again"]);
  assert.deepEqual(dismissToast(toasts, "4").map((item) => item.id), ["3", "again"]);
});

test("errors, actions and long messages stay visible longer, within a cap", () => {
  const plain = toastDuration({ message: "Saved" });
  assert.ok(toastDuration({ message: "Saved", tone: "error" }) > plain);
  assert.ok(toastDuration({ message: "Saved", action: { label: "View", run() {} } }) > plain);
  assert.ok(toastDuration({ message: "x".repeat(200) }) > plain);
  assert.equal(toastDuration({ message: "x".repeat(5000), tone: "error" }), 15_000);
});
