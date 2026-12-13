import assert from "node:assert/strict";
import test from "node:test";
import { createHealthHistory } from "../agent/health-history.mjs";

test("idle health polling loads the persisted baseline only once and still saves subsequent transitions", async () => {
  let reads = 0;
  const state = {};
  const disk = { mount: "/", percent: 40 };
  const monitor = createHealthHistory({
    store: {
      load: async () => { reads++; return structuredClone(state); },
      update: async (fn) => fn(state),
    },
    sample: async () => ({ services: [], disks: [{ ...disk }] }),
  });
  for (let i = 0; i < 12; i++) await monitor.observe();
  disk.percent = 95;
  await monitor.observe();
  assert.equal(reads, 1);
  assert.equal(state.healthEvents[0].kind, "warning");
});

test("health history records transitions, bounded failure logs, recovery, and disk pressure without polling duplicates", async () => {
  const state = {};
  let snapshot = { services: [{ id: "model", name: "Model", state: "running", healthy: true, restartCount: 0, detail: "HTTP 200" }], disks: [{ mount: "/", percent: 50 }] };
  const monitor = createHealthHistory({ store: { load: async () => structuredClone(state), update: async (fn) => fn(state) }, sample: async () => structuredClone(snapshot), logs: async () => Array.from({ length: 40 }, () => ({ at: null, message: "OOM" })) });
  await monitor.observe(); const initial = state.healthEvents.length;
  await monitor.observe(); assert.equal(state.healthEvents.length, initial);
  snapshot.services[0] = { ...snapshot.services[0], state: "failed", healthy: false, detail: "Exited" };
  snapshot.disks[0].percent = 95;
  await monitor.observe();
  assert.equal(state.healthEvents.length, initial + 2);
  assert.equal(state.healthEvents.find((event) => event.serviceId && event.kind === "warning").logs.length, 30);
  snapshot.services[0] = { ...snapshot.services[0], state: "running", healthy: true, restartCount: 1 };
  snapshot.disks[0].percent = 60;
  await monitor.observe();
  assert.ok(state.healthEvents.some((event) => event.title.includes("automatic restart") && event.recovered));
  assert.ok(state.healthEvents.some((event) => event.title.includes("Disk space recovered")));
});

test("monitor restart reports observation gap, not invented crash", async () => {
  const state = { healthObservedAt: "2026-09-01T00:00:00Z", healthEvents: [] };
  const monitor = createHealthHistory({ store: { load: async () => state, update: async (fn) => fn(state) }, sample: async () => ({ services: [], disks: [] }), logs: async () => [] });
  await monitor.observe();
  assert.equal(state.healthEvents[0].kind, "observation");
  assert.match(state.healthEvents[0].detail, /not proof/);
});
