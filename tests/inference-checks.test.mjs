import assert from "node:assert/strict";
import test from "node:test";
import { compatibilityFixtures, createInferenceChecks, evaluateCheck, validateCheckPack } from "../agent/inference-checks.mjs";
import { collectCheckedCompletion, validateOrbitChatBody } from "../agent/checked-completion.mjs";
import { launchIdleSeconds, mayPollSlots, validateIdleSeconds, withIdlePolicy } from "../agent/idle-policy.mjs";
import { buildInferenceRuntimeStatus, createInferenceRuntimeTracker } from "../agent/inference-runtime.mjs";

const fixture = { name: "Exact text", request: { messages: [{ role: "user", content: "A real workflow task" }], max_tokens: 4096 }, expected: { kind: "exact", text: "OK" } };
const completion = (content = "OK", finish_reason = "stop") => ({ value: { model: "real-runtime-name", choices: [{ message: { content }, finish_reason }], usage: { prompt_tokens: 7, completion_tokens: 2 } }, modelPath: "/models/fixture.gguf", configFingerprint: "actual-config", durationMs: 14, firstTokenMs: 4, usage: { promptTokens: 7, completionTokens: 2 } });
function memoryStore(initial = {}) { let state = structuredClone(initial); return { load: async () => structuredClone(state), update: async (mutate) => mutate(state) }; }
const delay = (ms = 2) => new Promise((resolve) => setTimeout(resolve, ms));
async function finished(checks, id) { for (let n = 0; n < 100; n++) { const run = await checks.getRun(id); if (run.status !== "running") return run; await delay(); } throw new Error("Check did not finish"); }
function runner(store, complete = async () => completion()) { return createInferenceChecks({ store, complete, describe: async () => ({ modelPath: "/models/fixture.gguf", configFingerprint: "actual-config", config: { modelPath: "/models/fixture.gguf", args: ["--ctx-size", "4096"] } }) }); }

test("personal packs validate real chat fixtures, deterministic rules, bounds and unique identities", () => {
  const pack = validateCheckPack({ name: "Daily work", fixtures: [fixture] });
  assert.equal(pack.fixtures[0].request.max_tokens, 4096);
  assert.equal(pack.fixtures[0].id, "check-1");
  for (const value of [{ name: "", fixtures: [fixture] }, { name: "Pack", fixtures: [] }, { name: "Pack", fixtures: [{ ...fixture, maxLatencyMs: 0 }] }, { name: "Pack", fixtures: [{ ...fixture, expected: { kind: "model_judge" } }] }, { name: "Pack", fixtures: [{ ...fixture, id: "same" }, { ...fixture, id: "same" }] }]) assert.throws(() => validateCheckPack(value), { status: 400 });
});

test("checks require complete answers, semantic JSON equality, valid tool JSON, and actual latency", () => {
  assert.equal(evaluateCheck(fixture, completion("OK")).passed, true);
  assert.equal(evaluateCheck(fixture, completion("OK", "length")).passed, false);
  assert.equal(evaluateCheck(fixture, completion("", "stop")).passed, false);
  assert.equal(evaluateCheck({ expected: { kind: "json", value: { a: 1, b: 2 } } }, completion('{"b":2,"a":1}')).passed, true);
  assert.equal(evaluateCheck({ expected: { kind: "json", value: { a: 1 } } }, completion("not JSON")).passed, false);
  const tool = { expected: { kind: "tool", name: "probe", arguments: { x: 1 } } };
  const answer = completion(); answer.value.choices[0].message.tool_calls = [{ type: "function", function: { name: "probe", arguments: '{"x":1}' } }];
  assert.equal(evaluateCheck(tool, answer).passed, true);
  answer.value.choices[0].message.tool_calls[0].function.arguments = "malformed";
  assert.equal(evaluateCheck(tool, answer).passed, false);
  assert.equal(evaluateCheck({ ...fixture, maxLatencyMs: 10 }, completion()).passed, false);
});

test("personal check jobs freeze configuration, persist all outcomes, and keep old reports after deletion", async () => {
  const store = memoryStore(); const requests = [];
  const checks = runner(store, async (request) => { requests.push(request); return completion(); });
  const pack = await checks.savePack({ name: "My work", fixtures: [fixture, { ...fixture, name: "Second" }] });
  const started = await checks.start({ packId: pack.id });
  const run = await finished(checks, started.id);
  assert.equal(run.status, "completed"); assert.equal(run.passed, 2);
  assert.equal(run.results.length, 2); assert.equal(run.results[0].usage.completionTokens, 2);
  assert.deepEqual(requests[0].desiredConfig, requests[1].desiredConfig);
  const summary = await checks.state(); assert.equal(summary.packs[0].checkCount, 2); assert.equal(summary.packs[0].fixtures, undefined); assert.equal(summary.runs[0].results[0].response, undefined);
  await checks.deletePack(pack.id);
  assert.equal((await checks.state()).packs.length, 0); assert.equal((await checks.getRun(run.id)).results[0].response, "OK");
});

test("doctor actually submits protocol fixtures and explicitly excludes images and tool execution", async () => {
  const fixtures = compatibilityFixtures();
  assert.equal(fixtures.length, 4); assert.ok(fixtures.some((value) => value.request.stream)); assert.ok(fixtures.some((value) => value.request.tools));
  assert.ok(!JSON.stringify(fixtures).includes("image_url"));
  const store = memoryStore(); const requests = [];
  const checks = runner(store, async (request) => { requests.push(request); return completion("ORBIT_OK"); });
  const started = await checks.start({ kind: "doctor" }); const run = await finished(checks, started.id);
  assert.equal(requests.length, 4); assert.equal(run.status, "failed", "incorrect stream/JSON/tool responses cannot certify compatibility");
  assert.equal(run.untested[0].name, "Vision");
});

test("check cancellation aborts the actual live request and prevents editing/deleting an active pack", async () => {
  const store = memoryStore(); let seenSignal;
  const checks = runner(store, ({ signal }) => new Promise((resolve, reject) => { seenSignal = signal; signal.addEventListener("abort", () => reject(signal.reason), { once: true }); }));
  const pack = await checks.savePack({ name: "Pack", fixtures: [fixture] });
  const started = await checks.start({ packId: pack.id });
  for (let n = 0; !seenSignal && n < 100; n++) await delay();
  await assert.rejects(checks.start({ packId: pack.id }), { status: 409 });
  await assert.rejects(checks.savePack({ name: "Changed", fixtures: [fixture] }, pack.id), { status: 409 });
  await assert.rejects(checks.deletePack(pack.id), { status: 409 });
  checks.cancel(started.id);
  assert.equal(seenSignal.aborted, true); assert.equal((await finished(checks, started.id)).status, "cancelled");
});

test("failed checks retain actionable details and continue later fixtures; restart recovery does not re-run them", async () => {
  const store = memoryStore(); let count = 0;
  const checks = runner(store, async () => { if (!count++) throw new Error("Template rejected structured JSON"); return completion(); });
  const pack = await checks.savePack({ name: "Pack", fixtures: [fixture, { ...fixture, name: "Second" }] });
  const run = await finished(checks, (await checks.start({ packId: pack.id })).id);
  assert.equal(run.status, "failed"); assert.equal(run.passed, 1); assert.match(run.results[0].detail, /Template/);
  await store.update((state) => state.checkRuns.push({ id: "interrupted", status: "running", results: [] }));
  await checks.recover(); assert.equal((await checks.getRun("interrupted")).status, "interrupted"); assert.equal(count, 2);
});

test("pack edits and deletion are blocked during asynchronous run admission", async () => {
  const store = memoryStore(); let admit;
  const checks = createInferenceChecks({ store, complete: async () => completion(), describe: () => new Promise((resolve) => { admit = resolve; }) });
  const pack = await checks.savePack({ name: "Reserved pack", fixtures: [fixture] });
  const pending = checks.start({ packId: pack.id });
  await assert.rejects(checks.savePack({ name: "Changed", fixtures: [fixture] }, pack.id), { status: 409 });
  await assert.rejects(checks.deletePack(pack.id), { status: 409 });
  admit({ modelPath: "/models/fixture.gguf", configFingerprint: "actual-config", config: {} });
  const run = await finished(checks, (await pending).id);
  assert.equal(run.status, "completed");
});

test("internal chat is text-only and budgets cannot be bypassed by n, native fields, or incompatible limits", () => {
  for (const extra of [{ n: 2 }, { n: -1 }, { n_predict: -1 }, { max_tokens: 32, n_predict: 64 }]) assert.throws(() => validateOrbitChatBody({ ...fixture.request, ...extra }));
  assert.throws(() => validateOrbitChatBody({ ...fixture.request, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:never-send" } }] }] }), /text-only/);
  assert.equal(validateOrbitChatBody({ ...fixture.request, max_tokens: 128 }).max_tokens, 128);
});

test("checked streaming handles actual split UTF8, protocol markers, reasoning, usage and timing", async () => {
  const text = 'data: {"model":"model-from-server","choices":[{"delta":{"reasoning_content":"Think"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"héllo"},"finish_reason":"stop"}]}\r\n\r\ndata: {"usage":{"prompt_tokens":7,"completion_tokens":2}}\r\n\r\ndata: [DONE]\r\n\r\n';
  const bytes = Buffer.from(text);
  const stream = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  const result = await collectCheckedCompletion({ body: { ...fixture.request, stream: true }, prepared: { upstreamModel: "actual", modelPath: "/models/actual.gguf" }, signal: new AbortController().signal, target: "http://127.0.0.1:1", fetchImpl: async () => new Response(stream, { headers: { "content-type": "text/event-stream" } }) });
  assert.equal(result.value.choices[0].message.content, "héllo"); assert.equal(result.value.choices[0].message.reasoning_content, "Think"); assert.deepEqual(result.usage, { promptTokens: 7, completionTokens: 2 }); assert.ok(result.firstTokenMs >= 0);
});

test("checked completions reject protocol errors and partial output rather than fabricating successful timings", async () => {
  for (const text of ['data: {broken\n\n', 'data: {"error":{"message":"failed"}}\n\n', 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\ndata: [DONE]\n\n']) await assert.rejects(collectCheckedCompletion({ body: { ...fixture.request, stream: true }, prepared: { upstreamModel: "actual" }, signal: new AbortController().signal, target: "http://127.0.0.1:1", fetchImpl: async () => new Response(text, { headers: { "content-type": "text/event-stream" } }) }));
});

test("idle policy is opt-in, replaces duplicates without changing other args, and polling cannot wake sleepers", () => {
  const config = { args: ["--model", "/x.gguf", "--sleep-idle-seconds=60", "--sleep-idle-seconds", "90"], extraArgs: ["--sleep-idle-seconds", "90", "--jinja"] };
  assert.equal(withIdlePolicy(config, undefined), config);
  const next = withIdlePolicy(config, 900); assert.equal(launchIdleSeconds(next), 900); assert.equal(next.args.filter((value) => value.includes("sleep-idle")).length, 1); assert.deepEqual(next.extraArgs, ["--jinja", "--sleep-idle-seconds", "900"]);
  assert.equal(launchIdleSeconds(withIdlePolicy(next, 0)), 0);
  for (const seconds of [-1, 1, 29, 86401, NaN]) assert.throws(() => validateIdleSeconds(seconds));
  assert.equal(mayPollSlots({ props: { is_sleeping: true }, active: true, sleepEnabled: true }), false);
  assert.equal(mayPollSlots({ props: {}, active: false, sleepEnabled: true }), false);
  assert.equal(mayPollSlots({ props: {}, active: true, sleepEnabled: true }), true);
  assert.equal(mayPollSlots({ props: {}, active: false, sleepEnabled: false }), true);
});

test("sleep clears cached throughput and suppressed telemetry stays unknown, not fabricated zero", () => {
  const props = { model_path: "/models/a.gguf", model_alias: "Model", total_slots: 2, default_generation_settings: { n_ctx: 4096 } };
  const sleeping = buildInferenceRuntimeStatus({ props: { ...props, is_sleeping: true }, service: { healthy: true }, metricsSuppressed: true });
  assert.equal(sleeping.sleeping, true); assert.equal(sleeping.context.totalTokens, 8192); assert.equal(sleeping.context.measured, true); assert.equal(sleeping.requests.active, 0);
  const unknown = buildInferenceRuntimeStatus({ props, service: { healthy: true }, metricsSuppressed: true });
  assert.equal(unknown.context.measured, false); assert.equal(unknown.requests.active, null);
  const track = createInferenceRuntimeTracker(); track({ ...unknown, throughput: { tokensPerSecond: 50 } });
  assert.equal(track(sleeping).throughput.tokensPerSecond, null);
});
