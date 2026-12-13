import test from "node:test";
import assert from "node:assert/strict";
import { macMemoryUsed } from "../agent/telemetry.mjs";
import { hostAlerts } from "../app/host-alerts.mjs";

test("Mac memory excludes file cache and counts compressed pages exactly once", () => {
  const stats = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                          120.
Pages wired down:                    100.
File-backed pages:                   400.
Anonymous pages:                     300.
Pages stored in compressor:          200.
Pages occupied by compressor:         80.`;
  assert.equal(macMemoryUsed(stats, 1024 * 16384), 480 * 16384);
  assert.equal(macMemoryUsed(stats, 10), null);
  assert.equal(macMemoryUsed("no data", 1024 * 16384), null);
});

test("Mac alerts follow actual pressure even when most pages are occupied", () => {
  assert.deepEqual(hostAlerts({ memory: { percent: 99, pressure: "normal" } }), []);
  assert.equal(hostAlerts({ memory: { percent: 80, pressure: "warning" } })[0].level, "warning");
  assert.equal(hostAlerts({ memory: { percent: 91, pressure: "critical" } })[0].level, "critical");
});
