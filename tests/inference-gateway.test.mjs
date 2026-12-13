import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createInferenceGateway } from "../agent/inference-gateway.mjs";
import { keepTimerFixtureAlive } from "./helpers/timer-fixture.mjs";

keepTimerFixtureAlive();

const client = { id: "client-test", name: "Coding client" };
const body = { messages: [{ role: "user", content: "private prompt" }] };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((fulfilled, rejected) => { resolve = fulfilled; reject = rejected; });
  return { promise, resolve, reject };
}

async function until(condition, deadlineMs = 1000) {
  const deadline = Date.now() + deadlineMs;
  while (!condition() && Date.now() < deadline) await delay(2);
  assert.ok(condition(), "Condition did not become true before deadline");
}

function harness(options = {}) {
  const records = [];
  const gateway = createInferenceGateway({
    prepare: async () => ({ modelPath: "/models/test.gguf" }),
    forward: async () => ({ usage: { promptTokens: 3, completionTokens: 5 } }),
    record: async (meta) => records.push(meta),
    ...options,
  });
  const submit = (alias = "current", extra = {}) => gateway.submit({ client, alias, body, ...extra });
  return { gateway, submit, records };
}

test("gateway holds one lease and forwards requests in FIFO order", async () => {
  const gates = [deferred(), deferred(), deferred()];
  const order = [];
  const { gateway, submit, records } = harness({
    forward: async ({ alias }) => { const index = order.length; order.push(alias); await gates[index].promise; return { usage: { promptTokens: 3, completionTokens: 5 } }; },
  });
  const requests = [submit("fast"), submit("quality"), submit("vision")];
  await until(() => order.length === 1);
  assert.equal(gateway.busy(), true);
  assert.deepEqual(gateway.status().queued.map((entry) => entry.alias), ["quality", "vision"]);
  gates[0].resolve();
  await until(() => order.length === 2);
  gates[1].resolve();
  await until(() => order.length === 3);
  gates[2].resolve();
  await Promise.all(requests);
  assert.deepEqual(order, ["fast", "quality", "vision"]);
  assert.equal(gateway.busy(), false);
  assert.deepEqual(records.map((entry) => entry.status), ["completed", "completed", "completed"]);
  assert.ok(records.every((entry) => entry.modelPath === "/models/test.gguf" && entry.queueMs >= 0 && entry.durationMs >= entry.queueMs));
  await gateway.close();
});

test("maintenance blocks acquisition, then resumes FIFO after a short availability poll", async () => {
  let available = false;
  let calls = 0;
  const { gateway, submit } = harness({ available: () => available, forward: async () => { calls += 1; return {}; } });
  const first = submit("fast");
  const second = submit("quality");
  assert.equal(gateway.busy(), false);
  assert.equal(gateway.status().queued.length, 2);
  await delay(20);
  assert.equal(calls, 0);
  available = true;
  await Promise.all([first, second]);
  assert.equal(calls, 2);
  await gateway.close();
});

test("availability exceptions fail closed instead of acquiring a lease", async () => {
  let calls = 0;
  const { gateway, submit, records } = harness({ available: () => { throw new Error("unsafe provider state"); }, queueTimeoutMs: 25, forward: async () => { calls += 1; } });
  const request = assert.rejects(submit(), (error) => error.statusCode === 503 && error.code === "gateway_queue_timeout");
  await delay(40);
  await request;
  assert.equal(calls, 0);
  assert.equal(gateway.busy(), false);
  assert.equal(records[0].errorCode, "gateway_queue_timeout");
  await gateway.close();
});

test("queue capacity excludes the active request and excess submissions are recorded", async () => {
  const gate = deferred();
  const { gateway, submit, records } = harness({ maxQueued: 1, forward: async () => { await gate.promise; return {}; } });
  const active = submit();
  const queued = submit("fast");
  await assert.rejects(submit("quality"), (error) => error.statusCode === 503 && error.code === "gateway_queue_full");
  assert.equal(gateway.status().queued.length, 1);
  assert.equal(records.filter((entry) => entry.errorCode === "gateway_queue_full").length, 1);
  gate.resolve();
  await Promise.all([active, queued]);
  assert.equal(records.length, 3);
  await gateway.close();
});

test("queued deadlines remove waiting bodies without disturbing active generation", async () => {
  const gate = deferred();
  const { gateway, submit, records } = harness({ queueTimeoutMs: 25, forward: async () => { await gate.promise; return {}; } });
  const active = submit();
  const queued = assert.rejects(submit("fast"), (error) => error.code === "gateway_queue_timeout");
  await delay(40);
  await queued;
  assert.equal(gateway.busy(), true);
  assert.equal(gateway.status().queued.length, 0);
  assert.equal(records[0].status, "failed");
  gate.resolve();
  await active;
  await gateway.close();
});

test("active timeout aborts forwarding but retains its lease until callback settles", async () => {
  const gate = deferred();
  let firstSignal;
  const order = [];
  const { gateway, submit, records } = harness({
    requestTimeoutMs: 25,
    forward: async ({ alias, signal }) => {
      order.push(alias);
      if (alias === "current") { firstSignal = signal; await gate.promise; }
      return {};
    },
  });
  const timedOut = assert.rejects(submit(), (error) => error.statusCode === 504 && error.code === "gateway_request_timeout");
  const next = submit("fast");
  await delay(40);
  assert.equal(firstSignal.aborted, true);
  assert.equal(gateway.busy(), true);
  assert.deepEqual(order, ["current"]);
  assert.equal(records.length, 0);
  gate.resolve();
  await timedOut;
  await next;
  assert.deepEqual(order, ["current", "fast"]);
  assert.equal(records[0].errorCode, "gateway_request_timeout");
  await gateway.close();
});

test("active timeout during preparation finishes rollback before releasing or forwarding", async () => {
  const health = deferred();
  let prepSignal;
  const forwarded = [];
  const { gateway, submit, records } = harness({
    requestTimeoutMs: 25,
    prepare: async ({ alias, signal }) => {
      if (alias === "current") { prepSignal = signal; await health.promise; }
      return { modelPath: "/models/test.gguf" };
    },
    forward: async ({ alias }) => { forwarded.push(alias); return {}; },
  });
  const timedOut = assert.rejects(submit(), { code: "gateway_request_timeout" });
  const next = submit("fast");
  await delay(40);
  assert.equal(prepSignal.aborted, true);
  assert.equal(gateway.busy(), true);
  assert.equal(gateway.status().active.status, "loading");
  assert.deepEqual(forwarded, []);
  health.resolve();
  await timedOut;
  await next;
  assert.deepEqual(forwarded, ["fast"]);
  assert.equal(records[0].status, "failed");
  await gateway.close();
});

test("queued and already-aborted cancellations are removed and recorded exactly once", async () => {
  const gate = deferred();
  const { gateway, submit, records } = harness({ forward: async () => { await gate.promise; return {}; } });
  const active = submit();
  const controller = new AbortController();
  const queued = assert.rejects(submit("fast", { signal: controller.signal }), (error) => error.statusCode === 499 && error.code === "gateway_cancelled");
  controller.abort(new Error("private client cancellation"));
  controller.abort();
  await queued;
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(submit("quality", { signal: aborted.signal }), { code: "gateway_cancelled" });
  assert.equal(gateway.status().queued.length, 0);
  assert.equal(records.filter((entry) => entry.status === "cancelled").length, 2);
  assert.equal(JSON.stringify(records).includes("private client cancellation"), false);
  gate.resolve();
  await active;
  await gateway.close();
});

test("client cancellation aborts active generation but does not release a still-running callback", async () => {
  const gate = deferred();
  const controller = new AbortController();
  const order = [];
  let firstSignal;
  const { gateway, submit } = harness({ forward: async ({ alias, signal }) => {
    order.push(alias);
    if (alias === "current") { firstSignal = signal; await gate.promise; }
    return {};
  } });
  const cancelled = assert.rejects(submit("current", { signal: controller.signal }), { code: "gateway_cancelled" });
  const next = submit("fast");
  await until(() => firstSignal != null);
  controller.abort();
  await delay(10);
  assert.equal(firstSignal.aborted, true);
  assert.equal(gateway.busy(), true);
  assert.deepEqual(order, ["current"]);
  gate.resolve();
  await cancelled;
  await next;
  assert.deepEqual(order, ["current", "fast"]);
  await gateway.close();
});

test("status and persistence expose metadata only, preserve HTTP body identity, and omit unknown usage", async () => {
  const gate = deferred();
  const observed = [];
  const input = { messages: [{ role: "user", content: "private original prompt" }], token: "private provider key" };
  const { gateway, submit, records } = harness({ prepare: async ({ body: inputBody }) => {
    observed.push(inputBody);
    await gate.promise;
    return { modelPath: "/models/test.gguf", loadMs: 0 };
  }, forward: async () => ({ providerRaw: "private output", usage: { promptTokens: 3 } }) });
  const active = submit("current", { body: input, client: { ...client, key: "private client key" } });
  const queued = submit("fast");
  const status = gateway.status();
  status.active.alias = "modified";
  status.queued[0].clientName = "modified";
  assert.equal(gateway.status().active.alias, "current");
  assert.equal(gateway.status().queued[0].clientName, client.name);
  assert.equal(JSON.stringify(gateway.status()).includes("private"), false);
  gate.resolve();
  await Promise.all([active, queued]);
  assert.equal(observed[0], input);
  assert.equal(records[0].loadMs, 0);
  assert.equal(records[0].usage, undefined);
  assert.equal(JSON.stringify(records).includes("private"), false);
  await gateway.close();
});

test("callback errors are machine-coded, do not leak provider messages to the audit trail, and recover FIFO", async () => {
  const { gateway, submit, records } = harness({ prepare: async ({ alias }) => {
    if (alias === "fast") throw Object.assign(new Error("private bad prompt"), { status: 400, code: "invalid_alias_config" });
    return { modelPath: "/models/test.gguf" };
  } });
  await assert.rejects(submit("fast"), (error) => error.statusCode === 400 && error.status === 400 && error.code === "invalid_alias_config");
  await submit("quality");
  assert.deepEqual(records.map((entry) => entry.status), ["failed", "completed"]);
  assert.equal(records[0].errorCode, "invalid_alias_config");
  assert.equal(JSON.stringify(records).includes("private bad prompt"), false);
  await gateway.close();
});

test("recording failures do not change delivered responses or wedge subsequent requests", async () => {
  let writes = 0;
  const originalError = console.error;
  const logs = [];
  console.error = (...values) => logs.push(values);
  const { gateway, submit } = harness({ record: async () => { writes += 1; throw new Error("private persistence path"); } });
  try {
    const results = await Promise.all([submit(), submit("fast")]);
    assert.equal(results.length, 2);
    assert.equal(writes, 2);
    assert.equal(gateway.busy(), false);
    assert.equal(logs.length, 2);
    assert.equal(JSON.stringify(logs).includes("private persistence path"), false);
    await gateway.close();
  } finally { console.error = originalError; }
});

test("close rejects queued and future work, aborts active work, and waits for its callback", async () => {
  const gate = deferred();
  let firstSignal;
  const { gateway, submit, records } = harness({ forward: async ({ signal }) => { firstSignal = signal; await gate.promise; return {}; } });
  const active = assert.rejects(submit(), { code: "gateway_closed", statusCode: 503 });
  const queued = assert.rejects(submit("fast"), { code: "gateway_closed" });
  await until(() => firstSignal != null);
  let closed = false;
  const closing = gateway.close();
  assert.equal(gateway.close(), closing);
  void closing.then(() => { closed = true; });
  await queued;
  await assert.rejects(submit("quality"), { code: "gateway_closed" });
  await delay(10);
  assert.equal(firstSignal.aborted, true);
  assert.equal(gateway.busy(), true);
  assert.equal(closed, false);
  gate.resolve();
  await active;
  await closing;
  assert.equal(closed, true);
  assert.equal(gateway.busy(), false);
  assert.equal(records.length, 3);
  assert.ok(records.every((entry) => entry.status === "cancelled"));
});

test("gateway constructor and invalid submissions fail without storing request data", async () => {
  assert.throws(() => createInferenceGateway({}), /prepare/);
  assert.throws(() => createInferenceGateway({ prepare: () => {}, forward: () => {}, maxQueued: 0 }), /maxQueued/);
  const { gateway, records } = harness();
  await assert.rejects(gateway.submit({ client, alias: "Invalid", body }), { code: "invalid_gateway_request", statusCode: 400 });
  await assert.rejects(gateway.submit({ client, alias: "current", body: [] }), { code: "invalid_gateway_request" });
  assert.equal(records.length, 0);
  await gateway.close();
});
