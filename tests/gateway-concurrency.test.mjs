import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createInferenceGateway } from "../agent/inference-gateway.mjs";
import { createGatewayHandler, forwardGatewayResponse, validateGatewayClientExecution } from "../agent/gateway-http.mjs";
import { createGatewayModelLoader, createGatewayLaunchTransition } from "../agent/gateway-launch.mjs";
import { createGatewayRegistry } from "../agent/gateway-registry.mjs";
import { createGpuScheduler } from "../agent/gpu-scheduler.mjs";
import { keepTimerFixtureAlive } from "./helpers/timer-fixture.mjs";

keepTimerFixtureAlive();

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
async function until(check) {
  const deadline = Date.now() + 3000;
  while (!await check()) { if (Date.now() > deadline) throw new Error("Fixture wait timed out"); await tick(); }
}
async function listen(server) { await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); return `http://127.0.0.1:${server.address().port}`; }
async function close(server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }

async function fixture(t, { slots = 2, embeddings = true, failSwitch = false, ...limits } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "orbit-concurrency-"));
  const pathname = join(directory, "gateway.json");
  const registry = createGatewayRegistry(pathname);
  const issued = await registry.createClient({ name: "Fixture", profile: { maxPendingRequests: 4 } });
  const config = (name) => ({ executable: "/fixture/llama-server", workingDirectory: "/fixture", modelPath: `/fixture/${name}.gguf`, args: ["--model", `/fixture/${name}.gguf`, "-np", String(slots), ...(embeddings ? ["--embeddings"] : [])] });
  let loaded = config("a");
  const service = { id: "fixture" };
  await registry.saveAlias({ name: "same", serviceId: service.id, config: loaded });
  await registry.saveAlias({ name: "other", serviceId: service.id, config: config("b") });
  const responses = new WeakMap();
  const calls = [];
  const switches = [];
  const answer = (call) => {
    if (call.res.writableEnded || call.res.destroyed) return;
    call.res.setHeader("content-type", "application/json");
    const value = call.path === "/v1/embeddings"
      ? { object: "list", data: [{ object: "embedding", index: 0, embedding: [0.25, -0.5] }], usage: { prompt_tokens: 7, total_tokens: 7 } }
      : { choices: [{ message: { content: "ANSWER_PRIVATE" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } };
    if (call.body.fixture_missing_usage) delete value.usage;
    if (call.body.encoding_format === "base64") value.data[0].embedding = "P4AAAA==";
    call.res.end(JSON.stringify(value));
  };
  const upstream = createServer(async (req, res) => {
    let text = ""; for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    const call = { body, path: req.url, res, disconnected: false };
    calls.push(call);
    res.once("close", () => { call.disconnected = true; });
    if (body.fixture_disabled) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "Embeddings are disabled. Enable --embeddings. PROVIDER_PRIVATE" } })); }
    else if (!body.fixture_hold) answer(call);
  });
  const upstreamBase = await listen(upstream);
  const runtime = () => ({ healthy: true, model: { path: loaded.modelPath, alias: loaded.modelPath } });
  const transition = createGatewayLaunchTransition({
    inspectBaseline: async () => ({ healthy: true, matches: true }),
    writeConfig: async (_, next) => { loaded = next; switches.push(next.modelPath); },
    restart: async () => {}, stop: async () => {}, remember: async () => {},
    verify: async () => { if (failSwitch && loaded.modelPath === "/fixture/b.gguf") throw new Error("fixture load failure"); },
  });
  const loader = createGatewayModelLoader({
    getLaunchState: async () => ({ service, value: loaded, pathname: "fixture" }), getAlias: registry.getAlias,
    inspectRuntime: async () => runtime(), matchesRunningConfig: async (_, next) => JSON.stringify(next.args) === JSON.stringify(loaded.args),
    validateConfig: async () => {}, waitForIdle: async () => { assert.ok(calls.every((call) => call.disconnected || call.res.writableEnded), "switch must wait for every upstream EOF"); },
    launchConfig: transition, waitModelIdentity: async () => runtime(),
  });
  const scheduler = createGpuScheduler();
  const gateway = createInferenceGateway({ scheduler, ...limits, canShare: loader.canShare,
    prepare: async (item) => { await validateGatewayClientExecution({ registry, ...item }); return loader(item); },
    forward: async (item) => {
      await validateGatewayClientExecution({ registry, ...item });
      return forwardGatewayResponse({ ...item, response: responses.get(item.body).response, target: `${upstreamBase}/v1/${item.endpoint === "embeddings" ? "embeddings" : "chat/completions"}` });
    }, record: registry.recordRequest,
  });
  const handler = createGatewayHandler({ registry, gateway, forwardResponses: responses, tailscaleAllowed: () => true,
    readBody: async (req) => {
      let text = ""; for await (const chunk of req) { text += chunk; if (Buffer.byteLength(text) > 4096) throw Object.assign(new Error("Request body too large"), { status: 413 }); }
      return JSON.parse(text);
    },
  });
  const server = createServer((req, res) => void handler(req, res, new URL(req.url, "http://fixture")));
  const base = await listen(server);
  const headers = { "content-type": "application/json", authorization: `Bearer ${issued.key}` };
  const request = (body = {}, options = {}) => fetch(`${base}/v1/${options.endpoint === "embeddings" ? "embeddings" : "chat/completions"}`, { method: "POST", headers, body: JSON.stringify(options.endpoint === "embeddings" ? { input: "INPUT_PRIVATE", ...body } : { messages: [{ role: "user", content: "PROMPT_PRIVATE" }], ...body }), ...options });
  t.after(async () => { calls.forEach(answer); await close(server); await gateway.close(); await close(upstream); scheduler.close(); await rm(directory, { recursive: true, force: true }); });
  return { gateway, scheduler, registry, issued, pathname, calls, switches, answer, request, loaded: () => loaded };
}

test("N=2 forwards two requests, queues the third, and shares captured aliases with current", async (t) => {
  const env = await fixture(t);
  const one = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1);
  const two = env.request({ model: "same", fixture_hold: true });
  const three = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 2 && env.gateway.status().queued.length === 1);
  assert.equal(env.gateway.status().running.length, 2);
  assert.equal(env.scheduler.status().active.priority, "foreground");
  env.answer(env.calls[0]); assert.equal((await one).status, 200);
  await until(() => env.calls.length === 3);
  assert.equal(env.gateway.status().running.length, 2);
  assert.deepEqual(env.switches, []);
  env.calls.forEach(env.answer);
  assert.equal((await two).status, 200); assert.equal((await three).status, 200);
  await until(() => !env.gateway.busy());
  assert.equal(env.scheduler.busy(), false);
});

test("N=1 preserves single-request admission", async (t) => {
  const env = await fixture(t, { slots: 1 });
  const one = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1);
  const two = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1 && env.gateway.status().queued.length === 1);
  env.answer(env.calls[0]); await one;
  await until(() => env.calls.length === 2);
  env.answer(env.calls[1]); await two;
});

test("a switch waits for both requests to drain and later matching requests cannot jump it", async (t) => {
  const env = await fixture(t);
  const one = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1);
  const two = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 2);
  const switched = env.request({ model: "other", fixture_hold: true });
  await until(() => env.gateway.status().queued.length === 1);
  const later = env.request({ model: "same", fixture_hold: true });
  await until(() => env.gateway.status().queued.length === 2);
  env.answer(env.calls[0]); await one;
  await until(() => env.gateway.status().running.length === 1);
  await tick(); assert.equal(env.calls.length, 2); assert.deepEqual(env.switches, []);
  env.answer(env.calls[1]); await two;
  await until(() => env.calls.length === 3);
  assert.equal(env.calls[2].body.model, "/fixture/b.gguf");
  assert.equal(env.gateway.status().queued[0].alias, "same");
  env.answer(env.calls[2]); await switched;
  await until(() => env.calls.length === 4);
  assert.equal(env.calls[3].body.model, "/fixture/a.gguf");
  env.answer(env.calls[3]); await later;
  assert.deepEqual(env.switches, ["/fixture/b.gguf", "/fixture/a.gguf"]);
});

test("cancelling one concurrent HTTP client releases its slot while the sibling remains leased", async (t) => {
  const env = await fixture(t);
  const controller = new AbortController();
  const cancelled = assert.rejects(env.request({ fixture_hold: true }, { signal: controller.signal }));
  const sibling = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 2);
  const third = env.request({ fixture_hold: true });
  await until(() => env.gateway.status().queued.length === 1);
  controller.abort(); await cancelled;
  await until(() => env.calls.length === 3);
  assert.equal(env.gateway.status().running.length, 2);
  assert.equal(env.scheduler.status().active.priority, "foreground");
  env.calls.forEach(env.answer); await sibling; await third;
  await until(async () => (await env.registry.publicState()).clients[0].stats.requests === 3);
  assert.equal((await env.registry.publicState()).clients[0].stats.cancelled, 1);
});

test("per-app limits count both concurrent requests and reservations from the queue", async (t) => {
  const env = await fixture(t);
  await env.registry.updateClientProfile(env.issued.client.id, { maxPendingRequests: 2 });
  const one = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1);
  const two = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 2);
  const overBudget = await env.request({ max_tokens: 5000 });
  assert.equal(overBudget.status, 400); assert.equal((await overBudget.json()).error.code, "client_output_limit");
  const rejected = await env.request(); assert.equal(rejected.status, 429); assert.equal((await rejected.json()).error.code, "client_queue_limit");
  const other = await env.registry.createClient({ name: "Independent", profile: { maxPendingRequests: 1 } });
  const options = { headers: { "content-type": "application/json", authorization: `Bearer ${other.key}` } };
  const queued = env.request({ fixture_hold: true }, options);
  await until(() => env.gateway.status().queued.length === 1);
  assert.equal((await env.request({}, options)).status, 429);
  env.answer(env.calls[0]); await one;
  await until(() => env.calls.length === 3);
  env.calls.forEach(env.answer); await two; await queued;
});

test("failed switch rolls back after drain and the next queued request uses the restored model", async (t) => {
  const env = await fixture(t, { failSwitch: true });
  const one = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1);
  const two = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 2);
  const failed = env.request({ model: "other" });
  await until(() => env.gateway.status().queued.length === 1);
  const next = env.request({ model: "same" });
  env.calls.forEach(env.answer); await one; await two;
  const failure = await failed; assert.equal(failure.status, 502); assert.equal((await failure.json()).error.code, "model_load_failed");
  assert.equal((await next).status, 200);
  assert.deepEqual(env.switches, ["/fixture/b.gguf", "/fixture/a.gguf"]);
  assert.equal(env.calls[2].body.model, "/fixture/a.gguf");
});

test("background GPU work waits for every concurrent request and cannot join the foreground lease", async (t) => {
  const env = await fixture(t);
  const one = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1);
  const two = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 2);
  let acquired = false;
  const background = env.scheduler.acquireBackground({ kind: "benchmark" }).then((lease) => { acquired = true; return lease; });
  env.answer(env.calls[0]); await one;
  await until(() => env.gateway.status().running.length === 1);
  assert.equal(acquired, false);
  env.answer(env.calls[1]); await two;
  const lease = await background;
  assert.equal(env.scheduler.status().active.priority, "background");
  const next = env.request();
  await until(() => env.scheduler.status().foregroundQueued === 1);
  assert.equal(env.calls.length, 2);
  lease.release(); assert.equal((await next).status, 200);
});

test("embeddings share slots, resolve aliases, forward only the requested payload and record metadata usage", async (t) => {
  const env = await fixture(t);
  const chat = env.request({ fixture_hold: true });
  await until(() => env.calls.length === 1);
  const response = await env.request({ model: "same", input: ["INPUT_PRIVATE", "SECOND_PRIVATE"], encoding_format: "float" }, { endpoint: "embeddings" });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data[0].embedding, [0.25, -0.5]);
  const call = env.calls[1];
  assert.equal(call.path, "/v1/embeddings"); assert.equal(call.body.model, "/fixture/a.gguf");
  assert.deepEqual(call.body.input, ["INPUT_PRIVATE", "SECOND_PRIVATE"]);
  assert.equal(call.body.max_tokens, undefined);
  assert.equal(call.body.encoding_format, "float");
  await until(async () => (await env.registry.publicState()).clients[0].stats.requests === 1);
  const state = await env.registry.publicState();
  assert.deepEqual(state.recentRequests[0].usage, { promptTokens: 7, completionTokens: 0 });
  const stored = await readFile(env.pathname, "utf8");
  for (const content of ["INPUT_PRIVATE", "SECOND_PRIVATE", "PROMPT_PRIVATE", '"embedding":', "ANSWER_PRIVATE", env.issued.key]) assert.equal(stored.includes(content), false);
  assert.equal(env.gateway.busy(), true);
  env.answer(env.calls[0]); await chat;
});

test("embeddings errors are OpenAI style for disabled launches, upstream disablement and invalid auth/input", async (t) => {
  await t.test("disabled launch never reaches upstream", async (t) => {
    const env = await fixture(t, { embeddings: false });
    const response = await env.request({}, { endpoint: "embeddings" });
    assert.equal(response.status, 400);
    const error = (await response.json()).error;
    assert.equal(error.code, "embeddings_disabled"); assert.match(error.message, /Inference.*--embedding/);
    assert.equal(env.calls.length, 0);
  });
  await t.test("upstream disabled error does not expose provider content", async (t) => {
    const env = await fixture(t);
    const response = await env.request({ fixture_disabled: true }, { endpoint: "embeddings" });
    assert.equal(response.status, 400); const error = (await response.json()).error;
    assert.equal(error.code, "embeddings_disabled"); assert.equal(error.message.includes("PROVIDER_PRIVATE"), false);
  });
  await t.test("auth, defaults, input validation, and body limit", async (t) => {
    const env = await fixture(t);
    assert.equal((await env.request({}, { endpoint: "embeddings", headers: { "content-type": "application/json" } })).status, 401);
    assert.equal(env.calls.length, 0);
    await env.registry.updateClientProfile(env.issued.client.id, { defaultAlias: "same" });
    assert.equal((await env.request({}, { endpoint: "embeddings" })).status, 200);
    for (const input of [[], "", ["ok", 2], [-1], [[1], []]]) assert.equal((await env.request({ input }, { endpoint: "embeddings" })).status, 400);
    assert.equal((await env.request({ stream: true }, { endpoint: "embeddings" })).status, 400);
    assert.equal((await env.request({ input: "x".repeat(5000) }, { endpoint: "embeddings" })).status, 413);
    const switched = await env.request({ model: "other", input: [1, 2, 3] }, { endpoint: "embeddings" });
    assert.equal(switched.status, 200); assert.equal(env.calls.at(-1).body.model, "/fixture/b.gguf");
  });
});

test("concurrent active deadlines keep cancelled callbacks leased until they settle", async () => {
  const scheduler = createGpuScheduler();
  const gates = [];
  const signals = [];
  const records = [];
  const gateway = createInferenceGateway({ scheduler, requestTimeoutMs: 25, canShare: () => true,
    prepare: async () => ({ slots: 2 }),
    forward: ({ body, signal }) => {
      signals.push(signal);
      if (body.immediate) return {};
      return new Promise((resolve) => gates.push(resolve));
    }, record: async (meta) => records.push(meta),
  });
  const client = { id: "deadline", name: "Deadline fixture" };
  const submit = (body = {}) => gateway.submit({ client, alias: "current", body });
  try {
    const one = assert.rejects(submit(), { code: "gateway_request_timeout" });
    const two = assert.rejects(submit(), { code: "gateway_request_timeout" });
    await until(() => signals.length === 2);
    const third = submit({ immediate: true });
    await until(() => signals.every((signal) => signal.aborted));
    assert.equal(gateway.status().running.length, 2);
    assert.equal(gateway.status().queued.length, 1);
    assert.equal(scheduler.status().active.priority, "foreground");
    gates[0](); await one; await third;
    assert.equal(gateway.status().running.length, 1);
    assert.equal(scheduler.busy(), true);
    gates[1](); await two;
    assert.equal(scheduler.busy(), false);
    assert.equal(records.filter((entry) => entry.errorCode === "gateway_request_timeout").length, 2);
  } finally { gates.forEach((resolve) => resolve()); await gateway.close(); scheduler.close(); }
});

test("queue timeout under N=2 removes only the waiting request and shutdown awaits both active callbacks", async () => {
  const scheduler = createGpuScheduler();
  const gates = [];
  const signals = [];
  const gateway = createInferenceGateway({ scheduler, queueTimeoutMs: 25, canShare: () => true,
    prepare: async () => ({ slots: 2 }), forward: ({ signal }) => { signals.push(signal); return new Promise((resolve) => gates.push(resolve)); },
  });
  const client = { id: "shutdown", name: "Shutdown fixture" };
  const submit = () => gateway.submit({ client, alias: "current", body: {} });
  const one = assert.rejects(submit(), { code: "gateway_closed" });
  const two = assert.rejects(submit(), { code: "gateway_closed" });
  try {
    await until(() => signals.length === 2);
    const queued = assert.rejects(submit(), { code: "gateway_queue_timeout" });
    await queued;
    assert.equal(gateway.status().running.length, 2);
    assert.equal(signals.some((signal) => signal.aborted), false);
    let finished = false;
    const closing = gateway.close().then(() => { finished = true; });
    assert.ok(signals.every((signal) => signal.aborted));
    gates[0](); await one;
    assert.equal(finished, false); assert.equal(scheduler.busy(), true);
    gates[1](); await two; await closing;
    assert.equal(scheduler.busy(), false);
  } finally { gates.forEach((resolve) => resolve()); await gateway.close(); scheduler.close(); }
});


test("embeddings preserve base64 responses and do not invent missing usage", async (t) => {
  const env = await fixture(t);
  const response = await env.request({ encoding_format: "base64", fixture_missing_usage: true }, { endpoint: "embeddings" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data[0].embedding, "P4AAAA==");
  await until(async () => (await env.registry.publicState()).clients[0].stats.requests === 1);
  const state = await env.registry.publicState();
  assert.equal(state.recentRequests[0].usage, undefined);
  assert.equal(state.clients[0].stats.usageMeasuredRequests, 0);
});
