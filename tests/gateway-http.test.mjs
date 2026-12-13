import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGatewayHandler, createUsageInspector, forwardGatewayResponse, validateGatewayClientExecution } from "../agent/gateway-http.mjs";
import { createGatewayRegistry } from "../agent/gateway-registry.mjs";
import { createInferenceGateway } from "../agent/inference-gateway.mjs";
import { createGatewayModelLoader, createGatewayLaunchTransition, gatewayPresetConfig } from "../agent/gateway-launch.mjs";

async function listen(server) { await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); return `http://127.0.0.1:${server.address().port}`; }
async function close(server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
async function setup(t, upstreamHandler, options = {}) {
  const upstream = createServer(upstreamHandler ?? ((req, res) => { req.resume(); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "fixture" }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 2 } })); }));
  const target = await listen(upstream);
  const directory = await mkdtemp(join(tmpdir(), "orbit-gateway-http-"));
  const registry = createGatewayRegistry(join(directory, "private.json"));
  const { client, key } = await registry.createClient({ name: "Fixture client" });
  const responses = new WeakMap();
  let prepared = 0;
  const gateway = createInferenceGateway({
    prepare: async (item) => { await validateGatewayClientExecution({ registry, ...item }); await options.beforePrepare?.(item); prepared++; return { modelPath: "/fixtures/model.gguf", upstreamModel: "actual-model", loadMs: 0 }; },
    forward: async (item) => { await validateGatewayClientExecution({ registry, ...item }); return forwardGatewayResponse({ ...item, response: responses.get(item.body).response, target: `${target}/v1/chat/completions` }); },
    record: registry.recordRequest,
    ...(options.available ? { available: options.available } : {}),
    ...(options.queueTimeoutMs ? { queueTimeoutMs: options.queueTimeoutMs } : {}),
  });
  const handler = createGatewayHandler({ registry, gateway, readBody: async (req) => { let body = ""; for await (const chunk of req) body += chunk; return JSON.parse(body || "{}"); }, tailscaleAllowed: (req) => req.headers["tailscale-user-login"] === "fixture", forwardResponses: responses });
  const server = createServer((req, res) => void handler(req, res, new URL(req.url, "http://localhost")));
  const base = await listen(server);
  t.after(async () => { await close(server); await gateway.close(); await close(upstream); await rm(directory, { recursive: true, force: true }); });
  const headers = { "content-type": "application/json", authorization: `Bearer ${key}`, "tailscale-user-login": "fixture" };
  const call = (body, extra = {}) => fetch(`${base}/v1/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), ...extra });
  return { base, registry, gateway, client, key, headers, call, prepared: () => prepared };
}

async function waitFor(check) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Fixture condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("gateway auth, supported models, alias validation, non-stream responses and usage", async (t) => {
  const env = await setup(t);
  assert.equal((await fetch(`${env.base}/v1/models`)).status, 401);
  assert.equal((await fetch(`${env.base}/v1/models`, { headers: { authorization: env.headers.authorization } })).status, 401);
  const models = await (await fetch(`${env.base}/v1/models`, { headers: env.headers })).json();
  assert.deepEqual(models.data.map((item) => item.id), ["current"]);
  assert.equal((await env.call({ model: "missing", messages: [{ role: "user", content: "secret" }] })).status, 404);
  assert.equal(env.prepared(), 0, "unknown model never loads a fallback");
  assert.equal((await env.call({ model: "current", messages: [], stream: true })).status, 400);
  const result = await env.call({ model: "current", messages: [{ role: "user", content: "PROMPT_PRIVATE" }], tools: [{ hidden: "TOOL_PRIVATE" }], stream: false });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).choices[0].message.content, "fixture");
  await new Promise((resolve) => setTimeout(resolve, 25));
  const state = await env.registry.publicState();
  assert.equal(state.clients[0].stats.completionTokens, 2);
  assert.equal(state.clients[0].stats.usageMeasuredRequests, 1);
  assert.ok(!JSON.stringify(state).includes("PROMPT_PRIVATE"));
  assert.ok(!JSON.stringify(state).includes("TOOL_PRIVATE"));
  assert.ok(!JSON.stringify(state).includes(env.key));
  await env.registry.revokeClient(env.client.id);
  assert.equal((await env.call({ model: "current", messages: [{ role: "user", content: "hi" }] })).status, 401);
});

test("streaming preserves split SSE bytes, captures measured usage, and holds lease until EOF", async (t) => {
  let sentDone;
  const done = new Promise((resolve) => { sentDone = resolve; });
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let received;
  const env = await setup(t, async (req, res) => {
    let text = ""; for await (const chunk of req) text += chunk; received = JSON.parse(text);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"choices":[{"delta":{"content":"hé');
    res.write('llo"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: {"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n');
    res.write("data: [DONE]\n\n"); sentDone();
    await gate; res.end();
  });
  await env.registry.updateClientProfile(env.client.id, { maxPendingRequests: 1 });
  const response = await env.call({ model: "current", messages: [{ role: "user", content: "hi" }], stream: true });
  await done;
  assert.equal(env.gateway.busy(), true, "DONE is not actual upstream EOF");
  assert.equal(received.model, "actual-model");
  assert.equal(received.stream_options.include_usage, true);
  assert.equal((await env.call({ messages: [{ role: "user", content: "parallel" }] })).status, 429, "an SSE response reserves app capacity until upstream EOF, not just DONE");
  release();
  const text = await response.text();
  assert.ok(text.includes("héllo")); assert.ok(text.includes("[DONE]"));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(env.gateway.busy(), false);
  const state = await env.registry.publicState();
  assert.equal(state.clients[0].stats.promptTokens, 9);
  assert.equal(state.clients[0].stats.completionTokens, 4);
});

test("truncated upstream streaming records failure, not a successful answer", async (t) => {
  const env = await setup(t, (req, res) => { req.resume(); res.writeHead(200, { "content-type": "text/event-stream" }); res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'); });
  const result = await env.call({ model: "current", messages: [{ role: "user", content: "hi" }], stream: true });
  assert.ok((await result.text()).includes("upstream_incomplete_stream"));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal((await env.registry.publicState()).clients[0].stats.failed, 1);
});

test("invalid SSE outcomes are recorded as failures and expose only safe gateway errors", async (t) => {
  const examples = [
    ['data: {"error":{"message":"PROVIDER_PRIVATE"}}\n\ndata: [DONE]\n\n', "upstream_error"],
    ['data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: [DONE]\n\n', "upstream_incomplete_stream"],
    ['data: {broken\n\ndata: [DONE]\n\n', "upstream_invalid_response"],
    ['data: {"choices":[{"finish_reason":"error"}]}\n\ndata: [DONE]\n\n', "upstream_incomplete_stream"],
  ];
  for (const [frames, code] of examples) {
    await t.test(code, async (child) => {
      const env = await setup(child, (req, res) => { req.resume(); res.writeHead(200, { "content-type": "text/event-stream" }); res.end(frames); });
      const result = await env.call({ messages: [{ role: "user", content: "harmless fixture" }], stream: true });
      const forwarded = await result.text();
      assert.ok(forwarded.includes(code));
      assert.ok(!forwarded.includes("PROVIDER_PRIVATE"));
      const state = await env.registry.publicState();
      assert.equal(state.clients[0].stats.completed, 0);
      assert.equal(state.clients[0].stats.failed, 1);
      assert.equal(state.recentRequests[0].errorCode, code);
    });
  }
});

test("usage inspector handles UTF-8 byte boundaries and unavailable usage", () => {
  const bytes = Buffer.from('data: {"choices":[{"delta":{"content":"é"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  const inspector = createUsageInspector();
  for (const byte of bytes) inspector.push(Uint8Array.of(byte));
  assert.deepEqual(inspector.finish(), { usage: undefined, done: true });
});

test("usage inspector accepts CRLF, multiline JSON, comments and all complete transport finish reasons", () => {
  for (const reason of ["stop", "length", "tool_calls", "function_call"]) {
    const bytes = Buffer.from(`: harmless keepalive\r\nevent: message\r\ndata: {"choices":[\r\ndata: {"index":0,"delta":{"content":"PRIVATE_é"},"finish_reason":"${reason}"}]}\r\n\r\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\r\n\r\ndata: [DONE]\r\n\r\n`);
    const inspector = createUsageInspector();
    for (const byte of bytes) inspector.push(Uint8Array.of(byte));
    const result = inspector.finish();
    assert.deepEqual(result, { done: true, usage: { promptTokens: 3, completionTokens: 2 } });
    assert.ok(!JSON.stringify(result).includes("PRIVATE"));
  }
});

test("usage inspector validates every requested completion and rejects data after DONE", () => {
  const incomplete = createUsageInspector({ expectedChoices: 2 });
  assert.throws(() => incomplete.push(Buffer.from('data: {"choices":[{"index":0,"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')), { code: "upstream_incomplete_stream" });
  const complete = createUsageInspector({ expectedChoices: 2 });
  complete.push(Buffer.from('data: {"choices":[{"index":0,"finish_reason":"stop"},{"index":1,"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'));
  assert.equal(complete.finish().done, true);
  assert.throws(() => complete.push(Buffer.from('data: {"choices":[]}\n\n')), { code: "upstream_invalid_response" });
  for (const expectedChoices of [0, -1, 1.5, "2", 131073]) assert.throws(() => createUsageInspector({ expectedChoices }), { status: 400 });
});

test("usage inspector bounds complete and partial frames in bytes and rejects malformed UTF-8", () => {
  for (const suffix of ["", "\n\n"]) {
    const inspector = createUsageInspector();
    const bytes = Buffer.from(`data: {"text":"${"é".repeat(1024 * 1024)}"}${suffix}`);
    assert.throws(() => inspector.push(bytes), { code: "upstream_invalid_response" });
  }
  const invalid = createUsageInspector();
  assert.throws(() => invalid.push(Uint8Array.of(0xff)), { code: "upstream_invalid_response" });
  for (const data of ["null", "[]", '{"choices":{}}', '{"choices":[null]}', '{"choices":[{"index":-1,"finish_reason":"stop"}]}', '{"choices":[{"finish_reason":"error"}]}']) {
    assert.throws(() => createUsageInspector().push(Buffer.from(`data: ${data}\n\n`)), { status: 502 });
  }
});

test("app default alias and uncapped replies preserve explicit client options", async (t) => {
  const received = [];
  const env = await setup(t, async (req, res) => {
    let encoded = ""; for await (const chunk of req) encoded += chunk;
    received.push(JSON.parse(encoded));
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "fixture" }, finish_reason: "stop" }] }));
  });
  await env.registry.saveAlias({ name: "quality", config: { modelPath: "/fixtures/quality.gguf", args: [] } });
  await env.registry.updateClientProfile(env.client.id, { defaultAlias: "quality", maxPendingRequests: 2 });
  const messages = [{ role: "user", content: "profile fixture" }];
  assert.equal((await env.call({ messages })).status, 200);
  assert.equal(received[0].max_tokens, undefined);
  assert.equal((await env.registry.publicState()).recentRequests[0].alias, "quality");
  assert.equal((await env.call({ messages, model: "current", max_tokens: 64 })).status, 200);
  assert.equal(received[1].max_tokens, 64);
  assert.equal((await env.registry.publicState()).recentRequests[0].alias, "current", "an explicit model is not replaced by the default");
  assert.equal((await env.call({ messages, max_completion_tokens: 32 })).status, 200);
  assert.equal(received[2].max_completion_tokens, undefined);
  assert.equal(received[2].max_tokens, 32, "equivalent completion limit normalizes exactly for llama.cpp compatibility");
  assert.equal((await env.call({ messages, n: 2 })).status, 200);
  assert.equal(received[3].max_tokens, undefined);
  for (const fields of [{max_tokens:0}, {max_tokens:null}, {max_tokens:1.5}, {n:0}, {max_tokens:64,max_completion_tokens:64}, {n_predict:-3}, {max_tokens:64,n_predict:128}]) {
    const response = await env.call({ messages, ...fields });
    assert.equal(response.status, 400);
  }
  assert.equal(received.length, 4, "invalid budgets never reach the model server");
  assert.equal((await env.call({ messages, n_predict: 48 })).status, 200);
  assert.equal(received[4].max_tokens, 48);
  assert.equal(received[4].n_predict, 48, "native n_predict is preserved");
  for (const fields of [{max_tokens:234567}, {n_predict:-1}, {max_completion_tokens:500000}]) {
    assert.equal((await env.call({messages,...fields})).status,200);
    assert.equal(received.at(-1).max_tokens,Object.values(fields)[0]);
  }
});

test("per-app pending limits reserve atomically across queued and running requests and leave other apps independent", async (t) => {
  let available = false;
  const env = await setup(t, undefined, { available: () => available });
  await env.registry.updateClientProfile(env.client.id, { maxPendingRequests: 1 });
  const second = await env.registry.createClient({ name: "Another app", profile: { maxPendingRequests: 1 } });
  const body = { messages: [{ role: "user", content: "limit fixture" }] };
  const first = env.call(body);
  await waitFor(() => env.gateway.status().queued.length === 1);
  const rejected = await Promise.all(Array.from({ length: 8 }, () => env.call(body)));
  assert.ok(rejected.every((response) => response.status === 429));
  assert.equal((await rejected[0].json()).error.code, "client_queue_limit");
  assert.equal(env.gateway.status().queued.length, 1);
  const other = env.call(body, { headers: { ...env.headers, authorization: `Bearer ${second.key}` } });
  await waitFor(() => env.gateway.status().queued.length === 2);
  available = true;
  assert.equal((await first).status, 200);
  assert.equal((await other).status, 200);
  await waitFor(() => !env.gateway.busy());
  assert.equal((await env.call(body)).status, 200, "capacity is released after successful completion");
});

test("disconnect during loading retains the app reservation until model cleanup really settles", async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let entered = false, firstPrepare = true;
  const env = await setup(t, undefined, { beforePrepare: async () => { if (firstPrepare) { firstPrepare = false; entered = true; await gate; } } });
  t.after(() => release());
  await env.registry.updateClientProfile(env.client.id, { maxPendingRequests: 1 });
  const body = { messages: [{ role: "user", content: "cancellation fixture" }] };
  const controller = new AbortController();
  const first = env.call(body, { signal: controller.signal }).catch(() => undefined);
  await waitFor(() => entered);
  controller.abort(); await first;
  assert.equal((await env.call(body)).status, 429, "socket abort is not a settled model load");
  release();
  await waitFor(() => !env.gateway.busy());
  assert.equal((await env.call(body)).status, 200);
});

test("queued credentials and aliases are revalidated before any model preparation", async (t) => {
  for (const change of ["revoke", "delete-alias"]) {
    await t.test(change, async (child) => {
      let available = false;
      const env = await setup(child, undefined, { available: () => available });
      await env.registry.saveAlias({ name: "quality", config: { modelPath: "/fixtures/quality.gguf", args: [] } });
      const response = env.call({ model: "quality", messages: [{ role: "user", content: "queued fixture" }], max_tokens: 64 });
      await waitFor(() => env.gateway.status().queued.length === 1);
      if (change === "revoke") await env.registry.revokeClient(env.client.id);
      if (change === "delete-alias") await env.registry.removeAlias("quality");
      available = true;
      const result = await response;
      assert.equal(result.status, { revoke: 401, "delete-alias": 404 }[change]);
      assert.equal(env.prepared(), 0);
    });
  }
});

test("queue timeout and upstream errors both release per-app reservations", async (t) => {
  let available = false, rejectUpstream = true;
  const env = await setup(t, (req, res) => { req.resume(); res.writeHead(rejectUpstream ? 500 : 200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { content: "fixture" }, finish_reason: "stop" }] })); }, { available: () => available, queueTimeoutMs: 40 });
  await env.registry.updateClientProfile(env.client.id, { maxPendingRequests: 1 });
  const body = { messages: [{ role: "user", content: "failure fixture" }] };
  const timedOut = await env.call(body);
  assert.equal(timedOut.status, 503);
  assert.equal((await timedOut.json()).error.code, "gateway_queue_timeout");
  available = true;
  assert.equal((await env.call(body)).status, 502);
  rejectUpstream = false;
  assert.equal((await env.call(body)).status, 200);
});

test("revocation during model loading is rechecked before upstream generation", async (t) => {
  let release, entered = false, forwarded = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const env = await setup(t, (req, res) => { forwarded++; req.resume(); res.end(JSON.stringify({ choices: [{ message: { content: "must not generate" } }] })); }, { beforePrepare: async () => { entered = true; await gate; } });
  t.after(() => release());
  const pending = env.call({ messages: [{ role: "user", content: "load fixture" }] });
  await waitFor(() => entered);
  await env.registry.revokeClient(env.client.id);
  release();
  assert.equal((await pending).status, 401);
  assert.equal(forwarded, 0);
});

function loaderFixture(overrides = {}) {
  const events = [];
  const desired = { modelPath: "/models/quality.gguf", args: ["--model", "/models/quality.gguf"] };
  let runtime = { healthy: true, model: { path: "/models/current.gguf", alias: "actual-current" } };
  const loader = createGatewayModelLoader({
    getLaunchState: async () => ({ service: {}, value: desired }), getAlias: async (name) => name === "quality" ? { config: desired } : null,
    inspectRuntime: async () => runtime, matchesRunningConfig: async () => false,
    validateConfig: async () => events.push("validate"), waitForIdle: async () => events.push("idle"),
    launchConfig: async () => { events.push("launch"); runtime = { healthy: true, model: { path: desired.modelPath, alias: "actual-quality" } }; },
    waitModelIdentity: async () => { events.push("verify"); return runtime; }, ...overrides,
  });
  return { loader, events, desired };
}

test("current reuses healthy runtime, unknown aliases fail, explicit switch validates and waits", async () => {
  const { loader, events } = loaderFixture();
  const signal = new AbortController().signal;
  assert.equal((await loader({ alias: "current", signal })).upstreamModel, "actual-current");
  assert.deepEqual(events, []);
  await assert.rejects(loader({ alias: "absent", signal }), { code: "model_not_found" });
  assert.equal((await loader({ alias: "quality", signal })).upstreamModel, "actual-quality");
  assert.deepEqual(events, ["validate", "idle", "launch", "verify"]);
});

test("matching alias does not restart; unsafe switching fails before any mutation", async () => {
  const signal = new AbortController().signal;
  const matched = loaderFixture({ inspectRuntime: async () => ({ healthy: true, model: { path: "/models/quality.gguf", alias: "actual-quality" } }), matchesRunningConfig: async () => true });
  await matched.loader({ alias: "quality", signal }); assert.deepEqual(matched.events, []);
  const unsafe = loaderFixture({ waitForIdle: async () => { throw new Error("busy"); } });
  await assert.rejects(unsafe.loader({ alias: "quality", signal }), /busy/);
  assert.deepEqual(unsafe.events, ["validate"]);
});

test("cancellation during launch finishes transition before releasing its callback", async () => {
  const controller = new AbortController(); let finished = false;
  const { loader } = loaderFixture({ launchConfig: async () => { controller.abort(); await new Promise((resolve) => setTimeout(resolve, 10)); finished = true; } });
  await assert.rejects(loader({ alias: "quality", signal: controller.signal }));
  assert.equal(finished, true);
});

test("failed alias launch restores a verified running model, but never boots a stopped baseline", async () => {
  for (const healthy of [true, false]) {
    const events = []; let verification = 0;
    const transition = createGatewayLaunchTransition({
      inspectBaseline: async () => ({ healthy, matches: true }),
      writeConfig: async (_, value) => events.push(`write:${value.modelPath}`), restart: async () => events.push("restart"), stop: async () => events.push("stop"),
      verify: async (_, modelPath) => { events.push(`verify:${modelPath}`); if (!verification++) throw new Error("load failed"); }, remember: async () => events.push("remember"),
    });
    await assert.rejects(transition({ modelPath: "new" }, { pathname: "fixture", value: { modelPath: "old" }, service: {} }), { code: "model_load_failed" });
    assert.deepEqual(events, healthy ? ["write:new", "restart", "verify:new", "write:old", "restart", "verify:old"] : ["write:new", "restart", "verify:new", "write:old", "stop"]);
  }
});

test("unverified baselines are never mutated and failed rollback is explicit", async () => {
  let writes = 0;
  const transition = createGatewayLaunchTransition({ inspectBaseline: async () => ({ healthy: true, matches: false }), writeConfig: async () => { writes++; } });
  await assert.rejects(transition({}, {}), { code: "model_baseline_unverified" }); assert.equal(writes, 0);
  const failed = createGatewayLaunchTransition({ inspectBaseline: async () => ({ healthy: true, matches: true }), writeConfig: async () => {}, restart: async () => { throw new Error("failed restart"); } });
  await assert.rejects(failed({ modelPath: "new" }, { value: { modelPath: "old" } }), { code: "model_rollback_failed" });
});

test("partial presets for another model do not inherit the old projector or alias", () => {
  const current = { executable: "/fixture/llama-server", workingDirectory: "/fixture", modelPath: "/models/old.gguf", context: 4096, gpuLayers: 32, threads: 8, batch: 512, microBatch: 128, host: "0.0.0.0", extraArgs: ["--mmproj", "/models/old-projector.gguf", "--alias=old", "--cache-type-k", "q8_0"] };
  const preset = { modelPath: "/models/new.gguf", settings: { context: 8192 } };
  const value = gatewayPresetConfig(preset, current, 1234);
  assert.deepEqual(value.extraArgs, ["--cache-type-k", "q8_0"]);
  assert.equal(value.context, 8192); assert.equal(value.host, "0.0.0.0");
  assert.deepEqual(gatewayPresetConfig({ ...preset, settings: { extra: "--alias new --mmproj /models/new-projector.gguf" } }, current, 1234).extraArgs, ["--alias", "new", "--mmproj", "/models/new-projector.gguf"]);
});

test("an alias captured on another stack launches that stack with the serving stack as rollback context", async () => {
  const signal = new AbortController().signal;
  const active = { service: { id: "llama-cpp" }, value: { modelPath: "/models/qwen.gguf", args: [] } };
  const bonsai = { service: { id: "bonsai-llama-cpp" }, value: { modelPath: "/models/bonsai.gguf", args: [] } };
  const desired = { modelPath: "/models/bonsai.gguf", args: ["--model", "/models/bonsai.gguf"] };
  const calls = [];
  let runtime = { healthy: true, model: { path: "/models/qwen.gguf", alias: "qwen" } };
  const loader = createGatewayModelLoader({
    getLaunchState: async (id) => id === "bonsai-llama-cpp" ? bonsai : active,
    getAlias: async () => ({ config: desired, serviceId: "bonsai-llama-cpp" }),
    inspectRuntime: async () => runtime, matchesRunningConfig: async () => false,
    validateConfig: async (_value, state) => calls.push(["validate", state.service.id]),
    waitForIdle: async (service) => calls.push(["idle", service.id]),
    launchConfig: async (_value, target, previous) => { calls.push(["launch", target.service.id, previous.service.id]); runtime = { healthy: true, model: { path: desired.modelPath, alias: "bonsai" } }; },
    waitModelIdentity: async () => runtime,
  });
  assert.equal((await loader({ alias: "bonsai", signal })).upstreamModel, "bonsai");
  assert.deepEqual(calls, [["validate", "bonsai-llama-cpp"], ["idle", "llama-cpp"], ["launch", "bonsai-llama-cpp", "llama-cpp"]]);
});

test("the gateway never replays a prompt across an upstream redirect", async t => {
  const paths = [];
  const env = await setup(t, (req,res) => {
    paths.push(req.url);
    req.resume();
    if (req.url === "/other") return res.end();
    res.writeHead(307, {location: "/other"}).end();
  });
  const result = await env.call({model: "current", messages:[{role:"user", content:"fixture"}]});
  assert.equal(result.status,502);
  assert.deepEqual(paths, ["/v1/chat/completions"]);
});
