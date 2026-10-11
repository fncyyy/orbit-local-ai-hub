import assert from "node:assert/strict";
import test from "node:test";
import { exportBackup, validateBackup, backupPreview } from "../agent/config-backup.mjs";

const config = { modelDirectories: ["/models"], secret: "DO_NOT_EXPORT", services: [{ command: "private" }] };
const state = { presets: [{ id: "p", name: "Fast", modelPath: "/models/a.gguf", settings: { context: 4096, extra: "--api-key SECRET --cache-type-k q4_0 --mmproj '/models/my projector.gguf'", token: "SECRET" } }], benchmarkSuites: [{ id: "s", name: "Suite", tests: [{ id: "t", category: "Test", prompt: "Hello" }] }], benchmarkRuns: [{ secret: "DO_NOT_EXPORT" }] };
test("backup exports selected settings, preserves safe quoted arguments, excludes credentials and runtime history", () => {
  const { backup, warnings } = exportBackup(config, state);
  assert.doesNotMatch(JSON.stringify(backup), /SECRET|DO_NOT_EXPORT|private|api-key/);
  assert.match(backup.presets[0].settings.extra, /--cache-type-k q4_0 --mmproj '\/models\/my projector.gguf'/);
  assert.equal(warnings.length, 1);
  assert.deepEqual(validateBackup(backup).backup, backup);
  assert.equal(backupPreview(backup, config, state).presets.after, 1);
});
test("backup validation rejects unknown format, invalid directories, duplicate ids, and invalid recording values", () => {
  const { backup } = exportBackup(config, state);
  assert.throws(() => validateBackup({ ...backup, version: 2 }), /version 1/);
  assert.throws(() => validateBackup({ ...backup, modelDirectories: ["relative"] }), /absolute/);
  assert.throws(() => validateBackup({ ...backup, presets: [backup.presets[0], backup.presets[0]] }), /duplicate/);
  assert.throws(() => validateBackup({ ...backup, recording: {} }), /boolean/);
});

test("backup rejects wrong preset types and out-of-range launch settings before restore", () => {
  const { backup } = exportBackup(config, state);
  for (const settings of [{ context: true }, { context: 511 }, { gpuLayers: -2 }, { threads: 1.5 }, { batch: 9000 }, { batch: 64, microBatch: 128 }, { metrics: "false" }, { extra: {} }, { host: "https://example.com" }]) {
    assert.throws(() => validateBackup({ ...backup, presets: [{ ...backup.presets[0], settings }] }), { status: 400 });
  }
  for (const preset of [null, { ...backup.presets[0], modelPath: "relative.gguf" }]) {
    assert.throws(() => validateBackup({ ...backup, presets: [preset] }), { status: 400 });
  }
});
