import assert from "node:assert/strict";
import test from "node:test";
import { sessionActivity } from "../agent/session-activity.mjs";

test("activity orders real timestamps, limits eight, and rejects invalid or duplicate records", () => {
  const launches = Array.from({ length: 12 }, (_, index) => ({ id: `launch-${index}`, status: "ready", modelPath: `/models/${index}.gguf`, createdAt: `2026-10-01T00:00:${String(index).padStart(2, "0")}Z` }));
  const events = sessionActivity({ launchJobs: [...launches, launches[11], { id: "bad-time", status: "ready", createdAt: "bad" }, { id: "bad-status", status: "imaginary", createdAt: launches[11].createdAt }] });
  assert.equal(events.length, 8);
  assert.equal(events[0].id, "launch:launch-11");
  assert.equal(events[7].id, "launch:launch-4");
  assert.equal(events[0].at, "2026-10-01T00:00:11.000Z");
});

test("activity reports failures and restoration truthfully without exposing private job payloads", () => {
  const createdAt = "2026-10-01T01:00:00Z";
  const state = {
    launchJobs: [{ id: "same", status: "failed", createdAt, modelPath: "/models/Alpha.gguf", error: "PRIVATE_ERROR", config: { apiKey: "PRIVATE_KEY" } }],
    downloadJobs: [{ id: "same", status: "completed", createdAt, filename: "Beta.gguf", url: "PRIVATE_URL", sha256: "PRIVATE_HASH" }],
    benchmarkRuns: [{ id: "bench", status: "completed", createdAt, suiteName: "Math", model: "/models/Alpha.gguf", results: [{ prompt: "PRIVATE_PROMPT", response: "PRIVATE_RESPONSE" }] }, { id: "linked", status: "completed", createdAt, shootoutId: "shootout", suiteName: "Duplicate" }],
    shootoutJobs: [{ id: "shootout", status: "completed_with_errors", createdAt, suiteName: "Math", restored: true, baseline: { secret: "PRIVATE_BASELINE" } }],
    tuningJobs: [{ id: "tuning", status: "restore_failed", createdAt, restored: false, workload: { prompt: "PRIVATE_WORKLOAD" } }],
    healthEvents: [{ id: "health", at: createdAt, kind: "warning", title: "Disk warning", detail: "90% used", logs: [{ message: "PRIVATE_LOG" }] }],
  };
  const before = structuredClone(state);
  const events = sessionActivity(state);
  assert.deepEqual(state, before);
  assert.equal(events.length, 6);
  assert.equal(new Set(events.map((item) => item.id)).size, 6);
  assert.equal(events.find((item) => item.id === "launch:same").kind, "warning");
  assert.equal(events.find((item) => item.id === "download:same").kind, "success");
  assert.match(events.find((item) => item.id === "shootout:shootout").detail, /restored\./);
  assert.equal(events.find((item) => item.id === "shootout:shootout").kind, "warning");
  assert.match(events.find((item) => item.id === "tuning:tuning").detail, /could not be restored/);
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE_|Duplicate/);
  for (const event of events) assert.deepEqual(Object.keys(event), ["id", "at", "kind", "title", "detail", "page"]);
});

test("activity handles empty state and only uses monitoring observations as fallback", () => {
  assert.deepEqual(sessionActivity(), []);
  assert.deepEqual(sessionActivity({ launchJobs: {}, benchmarkRuns: [null] }), []);
  const observation = { id: "observer", at: "2026-10-01T00:00:00Z", kind: "observation", title: "Health monitoring started", detail: "No earlier observations are available." };
  assert.equal(sessionActivity({ healthEvents: [observation] })[0].kind, "info");
  assert.deepEqual(sessionActivity({ healthEvents: [observation], launchJobs: [{ id: "loading", status: "loading", createdAt: "2026-10-01T00:01:00Z", modelPath: "/models/A.gguf" }] }).map((item) => item.id), ["launch:loading"]);
});
