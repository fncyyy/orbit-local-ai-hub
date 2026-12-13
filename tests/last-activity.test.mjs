import assert from "node:assert/strict";
import test from "node:test";
import { relativeLastActivity, requestActivityLabel } from "../app/last-activity.mjs";

const now = Date.parse("2026-10-10T12:00:00.000Z");
const ago = (ms) => new Date(now - ms).toISOString();

test("describes the last generation relative to now", () => {
  assert.equal(relativeLastActivity(null, now), "no generation seen since Orbit started");
  assert.equal(relativeLastActivity("garbage", now), "no generation seen since Orbit started");
  assert.equal(relativeLastActivity(ago(-5_000), now), "no generation seen since Orbit started");
  assert.equal(relativeLastActivity(ago(59_999), now), "last generation just now");
  assert.equal(relativeLastActivity(ago(60_000), now), "last generation 1m ago");
  assert.equal(relativeLastActivity(ago(59 * 60_000), now), "last generation 59m ago");
  assert.equal(relativeLastActivity(ago(125 * 60_000), now), "last generation 2h 5m ago");
  assert.equal(relativeLastActivity(ago(49 * 3_600_000), now), "last generation 2d ago");
});

test("labels the requests detail as live, idle, or asleep", () => {
  const runtime = { healthy: true, requests: { active: 0, lastActivityAt: ago(25 * 60_000) } };
  assert.equal(requestActivityLabel(runtime, now), "last generation 25m ago");
  assert.equal(requestActivityLabel({ ...runtime, requests: { ...runtime.requests, active: 2 } }, now), "generating now");
  assert.equal(requestActivityLabel({ ...runtime, sleeping: true }, now), "asleep · last generation 25m ago");
  assert.equal(requestActivityLabel({ healthy: false, requests: { active: null } }, now), "");
  assert.equal(requestActivityLabel(null, now), "");
});
