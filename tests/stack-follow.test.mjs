import assert from "node:assert/strict";
import test from "node:test";
import { createStackFollower } from "../agent/stack-follow.mjs";

const serving = (id, startedAt = "t1") => ({ id, state: "running", healthy: true, startedAt });
const crashing = (id, startedAt) => ({ id, state: "running", healthy: false, startedAt });
const stopped = (id) => ({ id, state: "stopped", healthy: false, startedAt: null });

test("a stack that keeps serving never takes back a selection made elsewhere", () => {
  const follow = createStackFollower();
  assert.equal(follow([serving("tq"), stopped("ai")], { selectedId: "tq" }), null);
  for (let tick = 0; tick < 5; tick++)
    assert.equal(follow([serving("tq"), stopped("ai")], { selectedId: "ai" }), null);
});

test("a crash-looping stack is never followed, however often it restarts", () => {
  const follow = createStackFollower();
  follow([stopped("tq"), stopped("ai")], { selectedId: "ai" });
  for (let restart = 0; restart < 5; restart++) {
    assert.equal(follow([crashing("tq", `r${restart}`), stopped("ai")], { selectedId: "ai" }), null);
    assert.equal(follow([{ id: "tq", state: "failed", healthy: false }, stopped("ai")], { selectedId: "ai" }), null);
  }
});

test("a missed health check under load does not count as a new run", () => {
  const follow = createStackFollower();
  follow([serving("tq")], { selectedId: "tq" });
  follow([crashing("tq", "t1")], { selectedId: "ai" });
  assert.equal(follow([serving("tq", "t1")], { selectedId: "ai" }), null);
});

test("a stack started outside Orbit is followed once it serves, exactly once", () => {
  const follow = createStackFollower();
  follow([stopped("tq"), stopped("ai")], { selectedId: "ai" });
  assert.equal(follow([serving("tq", "t2"), stopped("ai")], { selectedId: "ai" }), "tq");
  assert.equal(follow([serving("tq", "t2"), stopped("ai")], { selectedId: "ai" }), null);
  // Stopped and started again: a new run is followed again.
  follow([stopped("tq")], { selectedId: "ai" });
  assert.equal(follow([serving("tq", "t3")], { selectedId: "ai" }), "tq");
});

test("boot adopts the only serving stack only when nothing is selected", () => {
  assert.equal(createStackFollower()([serving("tq")], { selectedId: null }), "tq");
  assert.equal(createStackFollower()([serving("tq")], { selectedId: "ai" }), null);
});

test("busy launches and several serving stacks keep the selection", () => {
  const follow = createStackFollower();
  follow([stopped("tq"), stopped("ai")], { selectedId: "ai" });
  assert.equal(follow([serving("tq", "t2")], { selectedId: "ai", busy: true }), null);
  assert.equal(follow([serving("tq", "t2")], { selectedId: "ai" }), null);
  const other = createStackFollower();
  other([], { selectedId: "x" });
  assert.equal(other([serving("tq"), serving("ai")], { selectedId: "x" }), null);
});
