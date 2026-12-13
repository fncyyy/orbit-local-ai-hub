import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEnergyMeter, accumulate } from "../agent/energy.mjs";

const midnight = Date.parse("2026-11-30T23:00:00Z");
const point = (minutes, gpuPowerW, gap = false) => ({ at: midnight + minutes * 60000, values: { gpuPowerW }, gap });
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "orbit-energy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "meter.json");
}

test("GPU integration excludes missing cards, restarts and gaps without counting retries twice", () => {
  const state = { days: {} };
  const points = [point(0, 100), point(1, 140), point(2, null), point(3, 240), point(4, 240, true), point(6, 200)];
  accumulate(state, points);
  accumulate(state, points);
  assert.deepEqual(state.days, { "2026-12-01": { minutes: 1, kWh: 0.002 } });
});
test("Prague calendar month totals survive price edits and recovery from overlapping history", async (t) => {
  const path = await fixture(t);
  const samples = [point(-1, 600), point(0, 600), point(1, 600)];
  const meter = await createEnergyMeter(path, samples, () => midnight + 86400000);
  assert.equal(meter.summary().month.kWh, 0.01);
  assert.equal(meter.summary().today.kWh, null);
  assert.equal(meter.summary().month.cost, null);
  await Promise.all([meter.setPrice(5), meter.observe(point(2, 600))]);
  const reopened = await createEnergyMeter(path, samples, () => midnight + 86400000);
  assert.deepEqual(reopened.summary().month, { kWh: 0.02, cost: 0.1, minutes: 2 });
  assert.equal((await reopened.setPrice(0)).month.cost, 0);
  assert.equal((await reopened.setPrice(null)).month.cost, null);
  for (const price of [-1, Infinity, "4", undefined]) await assert.rejects(reopened.setPrice(price), { status: 400 });
});
