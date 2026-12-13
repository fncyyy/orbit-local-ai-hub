import assert from "node:assert/strict";
import test from "node:test";
import { documentTitle } from "../app/live-status.mjs";

const base = { connected: true, running: false, processRunning: false };

test("tab title reflects disconnection, jobs, running model, loading and stopped states", () => {
  assert.equal(documentTitle({ ...base, connected: false, activeJob: "Benchmark: running" }), "⚠ Disconnected · Orbit");
  assert.equal(documentTitle({ ...base, running: true, activeJob: "Model download: downloading" }), "⏳ Model download: downloading · Orbit");
  assert.equal(documentTitle({ ...base, running: true, model: "/models/Qwen3-32B-Q4_K_M.gguf", tokensPerSecond: 41.6 }), "● Qwen3-32B-Q4_K_M · 42 tok/s · Orbit");
  assert.equal(documentTitle({ ...base, running: true, model: "fast", tokensPerSecond: null }), "● fast · Orbit");
  assert.equal(documentTitle({ ...base, processRunning: true, model: null }), "◌ Loading model · Orbit");
  assert.equal(documentTitle({ ...base, sleeping: true, model: "/m/A.gguf" }), "☾ A sleeping · Orbit");
  assert.equal(documentTitle(base), "○ No model running · Orbit");
});

test("long model names are shortened", () => {
  const title = documentTitle({ ...base, running: true, model: `/m/${"x".repeat(80)}.gguf` });
  assert.ok(title.length < 50);
  assert.match(title, /…/);
});
