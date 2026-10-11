import assert from "node:assert/strict";
import test from "node:test";
import { activeJobTitle, finishedSince, readNotificationPreference, writeNotificationPreference } from "../app/job-notifications.mjs";

const event = (id, kind, title) => ({ id, at: "2026-10-08T10:00:00Z", kind, title, detail: "", page: "Results" });

test("first observation is a silent baseline", () => {
  const { seen, fresh } = finishedSince(null, [event("benchmark:a", "success", "Benchmark: completed")]);
  assert.deepEqual(fresh, []);
  assert.equal(seen.get("benchmark:a"), "Benchmark: completed");
});

test("a job finishing after the baseline notifies once", () => {
  let state = finishedSince(null, [event("benchmark:a", "info", "Benchmark: running")]);
  state = finishedSince(state.seen, [event("benchmark:a", "success", "Benchmark: completed")]);
  assert.deepEqual(state.fresh.map((item) => item.id), ["benchmark:a"]);
  state = finishedSince(state.seen, [event("benchmark:a", "success", "Benchmark: completed")]);
  assert.deepEqual(state.fresh, []);
});

test("new failures notify, while new running or cancelled jobs do not", () => {
  const { fresh } = finishedSince(new Map(), [event("launch:b", "warning", "Model launch: failed"), event("download:c", "info", "Model download: downloading"), event("tuning:d", "info", "Performance tuning: cancelled")]);
  assert.deepEqual(fresh.map((item) => item.id), ["launch:b"]);
});

test("active job title ignores finished and cancelled events", () => {
  assert.equal(activeJobTitle([event("a", "info", "Performance tuning: cancelled"), event("b", "info", "Model download: downloading")]), "Model download: downloading");
  assert.equal(activeJobTitle([event("a", "success", "Benchmark: completed")]), null);
});

test("preference persists and tolerates missing storage", () => {
  const values = new Map();
  const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  assert.equal(readNotificationPreference(storage), false);
  writeNotificationPreference(storage, true);
  assert.equal(readNotificationPreference(storage), true);
  assert.equal(readNotificationPreference(null), false);
  writeNotificationPreference(null, true);
});
