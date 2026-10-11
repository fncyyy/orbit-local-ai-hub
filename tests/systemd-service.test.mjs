import assert from "node:assert/strict";
import test from "node:test";
import { parseSystemdShow, requireUserServiceUnit } from "../agent/systemd-service.mjs";

test("accepts only explicit user service unit names", () => {
  assert.equal(requireUserServiceUnit("orbit-llama-cpp.service"), "orbit-llama-cpp.service");
  assert.throws(() => requireUserServiceUnit("../../system.service"), /allow-listed/);
  assert.throws(() => requireUserServiceUnit("orbit.target"), /allow-listed/);
});

test("parses systemd state without trusting health alone", () => {
  const state = parseSystemdShow("LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=2689290\nExecMainStartTimestamp=Tue 2026-08-25 15:26:16 CEST\nExecMainStartTimestampMonotonic=58276498\n");
  assert.equal(state.active, true);
  assert.equal(state.pid, 2689290);
  assert.equal(state.startedAt, null);
  assert.equal(state.startMonotonicSeconds, 58.276498);
});

test("treats systemd's auto-restart loop as a failed launch", () => {
  const state = parseSystemdShow("LoadState=loaded\nActiveState=activating\nSubState=auto-restart\nMainPID=0\nNRestarts=3\nExecMainCode=1\nExecMainStatus=1\nResult=exit-code\n");

  assert.equal(state.active, false);
  assert.equal(state.failed, true);
  assert.equal(state.restartCount, 3);
  assert.equal(state.execMainStatus, 1);
  assert.equal(state.result, "exit-code");
});
