import assert from "node:assert/strict";
import test from "node:test";
import { createSettingsRestore } from "../agent/settings-restore.mjs";

function setup(failSave = false) {
  let config = { modelDirectories: ["old"], secret: "keep" };
  let state = { presets: ["old"], benchmarkSuites: ["old"], benchmarkRuns: ["keep"] };
  let intent = null;
  const restore = createSettingsRestore({ getConfig: () => config, persistConfig: async (next) => { config = next; }, store: { update: async (fn) => { const next = structuredClone(state); await fn(next); if (failSave) throw new Error("Disk full"); state = next; } }, journal: { read: async () => intent, write: async (value) => { intent = value; }, clear: async () => { intent = null; } } });
  return { restore, config: () => config, state: () => state, intent: () => intent, setIntent: (value) => { intent = value; } };
}
const backup = { modelDirectories: ["new"], recording: {}, presets: ["new"], benchmarkSuites: ["new"] };
test("restore replaces only selected collections and preserves secrets/history", async () => {
  const h = setup(); await h.restore.apply(backup);
  assert.deepEqual(h.state().benchmarkRuns, ["keep"]); assert.equal(h.config().secret, "keep");
  assert.deepEqual(h.state().presets, ["new"]); assert.equal(h.intent(), null);
});
test("state-write failure rolls config back without replacing state", async () => {
  const h = setup(true); await assert.rejects(h.restore.apply(backup), /Disk full/);
  assert.deepEqual(h.config().modelDirectories, ["old"]); assert.deepEqual(h.state().presets, ["old"]);
  assert.equal(h.intent(), null); assert.equal(h.restore.busy(), false);
});
test("startup replays a durable restore intent after interruption", async () => {
  const h = setup(); h.setIntent({ backup }); await h.restore.recover();
  assert.deepEqual(h.config().modelDirectories, ["new"]); assert.deepEqual(h.state().presets, ["new"]); assert.equal(h.intent(), null);
});
