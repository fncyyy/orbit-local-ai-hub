import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore } from "../agent/store.mjs";
import { createGpuScheduler } from "../agent/gpu-scheduler.mjs";
import { createGatewayModelLoader } from "../agent/gateway-launch.mjs";
import { createJudgeCompletion } from "../agent/judge-completion.mjs";
import { createJudgeRunner, alignedJudgePairs } from "../agent/judge-runner.mjs";
import { DEFAULT_JUDGE_RUBRIC, parseJudgeVerdict } from "../agent/judge-verdict.mjs";
import { activeJobs } from "../agent/active-jobs.mjs";
import { sessionActivity } from "../agent/session-activity.mjs";
import { finishedSince } from "../app/job-notifications.mjs";

const delay = (ms = 2) => new Promise((resolve) => setTimeout(resolve, ms));
const verdict = (winner, reason = "Correct and helpful") => JSON.stringify({ winner, confidence: 0.9, reason });
const config = { modelPath: "/fake/baseline.gguf", args: ["--model", "/fake/baseline.gguf"], executable: "/fake/llama", context: 4096 };
const judgeConfig = { ...config, modelPath: "/fake/judge.gguf", args: ["--model", "/fake/judge.gguf"] };
const fixtureRuns = () => ["left", "right"].map((id, index) => ({ id, status: "completed", suiteId: "same", suiteName: "Fixture", model: id, score: index ? 0 : 100, results: [0, 1, 2, 3].map((n) => ({ testId: `q${n}`, prompt: `Task ${n}`, response: index ? `Right ${n}` : `Left ${n}`, score: index ? 0 : 100 })) }));
function memoryStore(state) { return { load: async () => structuredClone(state), update: async (fn) => fn(state) }; }
async function finished(runner, id) {
  for (let n = 0; n < 500; n++) { const job = await runner.get(id); if (!runner.current()) return job; await delay(4); }
  throw new Error("Judge did not settle");
}

async function harness(t, respond = (body) => verdict(JSON.parse(body.messages[1].content).answerA.startsWith("Left") ? "A" : "B"), { switching = false, restoreFailure = false, state: initial } = {}) {
  const requests = [], transitions = [];
  const upstream = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks)); requests.push(body);
    const output = await respond(body, requests.length, request, response);
    if (output === undefined) return;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ choices: [{ message: { content: output }, finish_reason: "stop" }], usage: { prompt_tokens: 32, completion_tokens: 16 } }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const state = initial ?? { benchmarkRuns: fixtureRuns(), shootoutJobs: [], judgeJobs: [] };
  const originalRuns = structuredClone(state.benchmarkRuns);
  const store = memoryStore(state);
  const scheduler = createGpuScheduler();
  t.after(() => scheduler.close());
  let current = structuredClone(config);
  const targetConfig = switching ? judgeConfig : config;
  const loader = createGatewayModelLoader({
    getLaunchState: async () => ({ value: current, service: { id: "fake" } }), getAlias: async () => ({ config: targetConfig }),
    desiredConfig: () => targetConfig, inspectRuntime: async () => ({ healthy: true, model: { path: current.modelPath, alias: "fake-runtime" } }),
    matchesRunningConfig: async (_service, desired) => current.modelPath === desired.modelPath,
    validateConfig: async () => {}, waitForIdle: async () => {},
    launchConfig: async (desired) => { assert.equal(scheduler.status().active.kind, "judge"); transitions.push(desired.modelPath); current = structuredClone(desired); },
    waitModelIdentity: async () => ({ model: { path: current.modelPath, alias: "fake-runtime" } }),
  });
  const description = { modelPath: targetConfig.modelPath, configFingerprint: "fingerprint", switchRequired: switching, config: targetConfig, baseline: { config: structuredClone(config), serviceId: "fake" } };
  const complete = createJudgeCompletion({ prepare: async (item) => { assert.equal(scheduler.status().active.kind, "judge", "loader and checked completion share the background lease"); return { ...await loader(item), configFingerprint: "fingerprint" }; }, target: () => `http://127.0.0.1:${upstream.address().port}/v1/chat/completions` });
  const restores = [];
  const restore = async (baseline) => { assert.ok(scheduler.busy()); restores.push(structuredClone(baseline)); if (restoreFailure) throw new Error("Fake restoration failure"); current = structuredClone(baseline.config); };
  const runner = createJudgeRunner({ store, scheduler, describe: async () => structuredClone(description), complete, restore });
  t.after(() => runner.close());
  return { state, originalRuns, store, runner, scheduler, description, requests, restores, transitions, complete, restore };
}

test("fake judge swaps orders, distinguishes agreement/inconsistency/ties/errors and retains immutable provenance", async (t) => {
  const outputs = [verdict("A", 'A has a literal "}" and is correct'), `\`\`\`json\n${verdict("B")}\n\`\`\` trailing text`, verdict("A"), verdict("A"), verdict("tie"), verdict("tie"), "not JSON", verdict("B")];
  const h = await harness(t, (_body, count) => outputs[count - 1]);
  const started = await h.runner.start({ runIds: ["left", "right"] });
  started.pairs[0].answerA = "attempted mutation";
  const job = await finished(h.runner, started.id);
  assert.equal(job.status, "completed_with_errors");
  assert.deepEqual(job.results.map((pair) => pair.outcome), ["A", "inconsistent", "tie", "error"]);
  assert.deepEqual(job.totals, { winsA: 1, winsB: 0, ties: 2, inconsistent: 1, errors: 1 });
  assert.equal(job.records.length, 8);
  for (let i = 0; i < h.requests.length; i += 2) {
    const ab = JSON.parse(h.requests[i].messages[1].content), ba = JSON.parse(h.requests[i + 1].messages[1].content);
    assert.equal(ab.answerA, ba.answerB); assert.equal(ab.answerB, ba.answerA);
    assert.equal(h.requests[i].temperature, 0); assert.equal(h.requests[i].max_tokens, undefined);
    assert.equal(h.requests[i].model, "fake-runtime", "checked path resolves the upstream identity");
  }
  assert.equal(job.records[0].rubric, DEFAULT_JUDGE_RUBRIC);
  assert.equal(job.records[0].rubricId, "correctness-helpfulness");
  assert.equal(job.records[0].rubricVersion, 1); assert.equal(job.records[0].templateVersion, 1);
  assert.deepEqual(job.records[0].runIds, ["left", "right"]); assert.deepEqual(job.records[0].promptIds, ["q0", "q0"]);
  assert.equal(job.records[1].order, "BA"); assert.equal(job.records[1].passNumber, 2);
  assert.equal(job.records[0].modelPath, config.modelPath); assert.equal(job.records[0].configFingerprint, "fingerprint");
  assert.equal(job.records[6].rawOutput, "not JSON"); assert.equal(job.records[6].verdict, null);
  assert.ok(job.records.every((pass) => pass.createdAt && pass.finishedAt && pass.durationMs >= 0));
  assert.equal(job.restored, true); assert.equal(h.restores.length, 1);
  assert.deepEqual(h.state.benchmarkRuns, h.originalRuns, "deterministic scores and raw generations never change");
  const summaries = await h.runner.state(); assert.equal(summaries.jobs[0].records, undefined); assert.equal(summaries.jobs[0].pairs, undefined);
  const before = structuredClone(job.records); await h.runner.recover(); assert.deepEqual((await h.runner.get(job.id)).records, before);
});

test("strict JSON parser accepts fences/trailing text but never guesses, coerces or repairs verdicts", () => {
  assert.equal(parseJudgeVerdict(`\`\`\`json\n${verdict("tie")}\n\`\`\` Done`).winner, "tie");
  for (const raw of ["A wins", `Explanation first ${verdict("A")}`, '{"winner":"A"}', '{"winner":"A","confidence":"0.9","reason":"Good"}', '{"winner":"C","confidence":0.9,"reason":"Good"}', '{"winner":"A","confidence":1.1,"reason":"Good"}', '{"winner":"A","confidence":0.9,"reason":""}', '{"winner":"A","confidence":0.9,"reason":"Good","score":100}', '{"winner":"A","confidence":0.9,"reason":"Good",}']) assert.throws(() => parseJudgeVerdict(raw));
});

test("switching requires explicit confirmation of the pinned fingerprint and restores on success", async (t) => {
  const h = await harness(t, undefined, { switching: true });
  for (const options of [{}, { confirmSwitch: true }, { confirmSwitch: true, confirmFingerprint: "stale" }]) await assert.rejects(h.runner.start({ runIds: ["left", "right"], alias: "judge", ...options }), { status: 409 });
  assert.deepEqual(h.transitions, []); assert.equal(h.state.judgeJobs.length, 0);
  const job = await finished(h.runner, (await h.runner.start({ runIds: ["left", "right"], alias: "judge", rubric: "Check correctness only", confirmSwitch: true, confirmFingerprint: "fingerprint" })).id);
  assert.equal(job.status, "completed"); assert.deepEqual(h.transitions, [judgeConfig.modelPath]);
  assert.match(job.rubricId, /^custom-[a-f0-9]{64}$/); assert.equal(job.records[0].rubric, "Check correctness only");
  assert.deepEqual(h.restores[0].config, config);
});

test("foreground inference waits for checked response EOF, then runs between judge passes", async (t) => {
  let entered, release;
  const ready = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const h = await harness(t, async (_body, count) => { if (count === 1) { entered(); await gate; } return verdict(count % 2 ? "A" : "B"); });
  const started = await h.runner.start({ runIds: ["left", "right"] });
  await ready;
  let foregroundEntered = false;
  const foreground = h.scheduler.acquireForeground({ id: "chat" }).then(async (lease) => {
    foregroundEntered = true; assert.equal(h.requests.length, 1);
    const state = await h.runner.get(started.id); assert.equal(state.waitingForForeground, true);
    lease.release();
  });
  await delay(10); assert.equal(foregroundEntered, false);
  release(); await foreground;
  const job = await finished(h.runner, started.id);
  assert.equal(job.status, "completed"); assert.equal(h.requests.length, 8);
});

test("cancel aborts a real fake-upstream request, retains completed passes and restores before releasing GPU", async (t) => {
  let entered;
  const ready = new Promise((resolve) => { entered = resolve; });
  const h = await harness(t, (_body, count) => { if (count === 2) { entered(); return undefined; } return verdict("A"); });
  const started = await h.runner.start({ runIds: ["left", "right"] }); await ready;
  await assert.rejects(h.runner.start({ runIds: ["left", "right"] }), { status: 409 });
  const before = (await h.runner.get(started.id)).records[0];
  h.runner.cancel(started.id);
  const job = await finished(h.runner, started.id);
  assert.equal(job.status, "cancelled"); assert.equal(job.completed, 2); assert.equal(h.requests.length, 2);
  assert.deepEqual(job.records[0], before); assert.equal(job.records[1].status, "cancelled");
  assert.equal(job.restored, true); assert.equal(h.scheduler.busy(), false);
  assert.deepEqual(h.state.benchmarkRuns, h.originalRuns);
});

test("cancel while yielded reacquires a cleanup lease before restoring", async (t) => {
  let entered, release;
  const ready = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const h = await harness(t, async () => { entered(); await gate; return verdict("A"); });
  const started = await h.runner.start({ runIds: ["left", "right"] }); await ready;
  const foreground = h.scheduler.acquireForeground({ id: "chat" }); release();
  const lease = await foreground;
  for (let n = 0; n < 100 && !(await h.runner.get(started.id)).waitingForForeground; n++) await delay();
  h.runner.cancel(started.id); await delay(10);
  assert.equal(h.restores.length, 0); assert.equal(h.scheduler.status().active.id, "chat");
  lease.release();
  assert.equal((await finished(h.runner, started.id)).status, "cancelled"); assert.equal(h.restores.length, 1);
});

test("restart interrupts unfinished jobs, retains passes and restores the persisted baseline without new generations", async (t) => {
  const record = { id: "immutable-pass", order: "AB", rawOutput: verdict("A"), verdict: { winner: "A", confidence: 0.9, reason: "Good" }, status: "completed" };
  const state = { benchmarkRuns: fixtureRuns(), shootoutJobs: [], judgeJobs: ["preparing", "running", "restoring"].map((status, index) => ({ id: `old-${index}`, status, baseline: { config, serviceId: "fake" }, records: [record], results: [], completed: 1, total: 2 })) };
  const h = await harness(t, undefined, { state }); await h.runner.recover();
  assert.equal(h.requests.length, 0); assert.equal(h.restores.length, 3);
  assert.ok(state.judgeJobs.every((job) => job.status === "interrupted" && job.restored && job.finishedAt));
  assert.ok(state.judgeJobs.every((job) => JSON.stringify(job.records[0]) === JSON.stringify(record)));
  assert.deepEqual(state.benchmarkRuns, h.originalRuns);
  await h.runner.recover(); assert.equal(h.restores.length, 3);
});

test("restoration failures are durable and reported separately from opinions", async (t) => {
  const h = await harness(t, undefined, { restoreFailure: true });
  const job = await finished(h.runner, (await h.runner.start({ runIds: ["left", "right"] })).id);
  assert.equal(job.status, "restore_failed"); assert.equal(job.restored, false); assert.match(job.restoreError, /restoration/);
  assert.equal(job.totals.winsA, 4); assert.equal(h.scheduler.busy(), false);
});

test("migrates version 4 state without changing runs, deleted suites or other job collections", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "orbit-judge-migration-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "state.json");
  const old = { version: 4, benchmarkSuites: [], benchmarkRuns: fixtureRuns(), shootoutJobs: [{ id: "s" }], checkRuns: [{ id: "c" }], tuningJobs: [{ id: "t" }] };
  await writeFile(path, JSON.stringify(old)); const store = createStore(path); const next = await store.load();
  assert.equal(next.version, 5); assert.deepEqual(next.judgeJobs, []);
  for (const key of ["benchmarkSuites", "benchmarkRuns", "shootoutJobs", "checkRuns", "tuningJobs"]) assert.deepEqual(next[key], old[key]);
  await store.update((state) => state.judgeJobs.push({ id: "judge", records: ["saved"] }));
  assert.equal((await store.load()).judgeJobs[0].records[0], "saved");
});

test("alignment uses identical prompt/id pairs, rejects unavailable recording and links completed shootout candidates", () => {
  const state = { benchmarkRuns: fixtureRuns(), shootoutJobs: [{ id: "shootout", status: "completed", results: [{ index: 0, runId: "left" }, { index: 2, runId: "right" }] }] };
  assert.equal(alignedJudgePairs(state, { shootoutId: "shootout", candidateIndexes: [0, 2] }).pairs.length, 4);
  assert.throws(() => alignedJudgePairs(state, { shootoutId: "shootout", candidateIndexes: [0, 0] }));
  state.benchmarkRuns[1].results[0].prompt = "Changed";
  const paired = alignedJudgePairs(state, { runIds: ["left", "right"] }); assert.equal(paired.pairs.length, 3); assert.equal(paired.unmatched, 2);
  state.benchmarkRuns[1].results.forEach((answer) => { answer.captureOmitted = true; });
  assert.throws(() => alignedJudgePairs(state, { runIds: ["left", "right"] }), /recorded prompts/);
  state.benchmarkRuns[1].status = "running"; assert.throws(() => alignedJudgePairs(state, { runIds: ["left", "right"] }), /completed/);
});

test("judge tray and finished-notification events expose metadata, never judge inputs or outputs", () => {
  const job = { id: "j", status: "running", alias: "quality", createdAt: "2026-10-11T10:00:00Z", completed: 1, total: 2, waitingForForeground: true, rubric: "private-rubric", records: [{ rawOutput: "private-output" }], pairs: [{ prompt: "private-prompt" }] };
  const state = { judgeJobs: [job] };
  const tray = activeJobs(state, { judge: "j" }); assert.equal(tray[0].kind, "judge"); assert.deepEqual(tray[0].progress, { done: 1, total: 2, unit: "passes" }); assert.equal(tray[0].cancel, "/api/judge/j/cancel"); assert.equal(tray[0].waiting, true);
  const baseline = finishedSince(null, sessionActivity(state)).seen;
  job.status = "completed"; job.restored = true; job.finishedAt = "2026-10-11T10:01:00Z";
  const notifications = finishedSince(baseline, sessionActivity(state)); assert.equal(notifications.fresh.length, 1); assert.equal(notifications.fresh[0].page, "Results");
  assert.ok(!JSON.stringify([tray, notifications.fresh]).includes("private-"));
});

test("checked path refuses model/config drift before sending any judge prompt", async () => {
  let fetched = false;
  const complete = createJudgeCompletion({ prepare: async () => ({ modelPath: "/wrong.gguf", configFingerprint: "wrong" }), target: () => "http://127.0.0.1:1", fetchImpl: async () => { fetched = true; throw new Error("Must not fetch"); } });
  await assert.rejects(complete({ body: {}, signal: new AbortController().signal, description: { modelPath: config.modelPath, configFingerprint: "fingerprint" } }), /changed/);
  assert.equal(fetched, false);
});

test("finished-job retention is bounded without evicting unfinished recovery records", async (t) => {
  const state = { benchmarkRuns: fixtureRuns(), shootoutJobs: [], judgeJobs: [ { id: "recover-later", status: "running", baseline: { config, serviceId: "fake" } }, ...Array.from({ length: 20 }, (_, index) => ({ id: `finished-${index}`, status: "completed", records: [{ rawOutput: "kept" }] })) ] };
  const h = await harness(t, undefined, { state });
  const job = await finished(h.runner, (await h.runner.start({ runIds: ["left", "right"] })).id);
  assert.equal(job.status, "completed");
  assert.equal(state.judgeJobs.filter((job) => job.status === "completed").length, 20);
  assert.ok(state.judgeJobs.some((job) => job.id === "recover-later"));
  assert.ok(!state.judgeJobs.some((job) => job.id === "finished-19"));
});

test("length stops and oversized judge output remain errors even if their JSON prefix is valid", async (t) => {
  const h = await harness(t, () => `${verdict("A")} ${"x".repeat(33000)}`);
  const job = await finished(h.runner, (await h.runner.start({ runIds: ["left", "right"] })).id);
  assert.equal(job.status, "completed_with_errors"); assert.equal(job.totals.errors, 4);
  assert.ok(job.records.every((pass) => pass.verdict === null && pass.rawOutputTruncated && pass.rawOutput.length === 32000));
  const state = { benchmarkRuns: fixtureRuns(), shootoutJobs: [], judgeJobs: [] };
  const scheduler = createGpuScheduler(); t.after(() => scheduler.close());
  const runner = createJudgeRunner({ store: memoryStore(state), scheduler, describe: async () => h.description, restore: async () => {}, complete: async () => ({ value: { choices: [{ message: { content: verdict("A") }, finish_reason: "length" }] }, durationMs: 1 }) });
  const truncated = await finished(runner, (await runner.start({ runIds: ["left", "right"] })).id);
  assert.ok(truncated.records.every((pass) => pass.verdict === null && /truncated/.test(pass.error)));
});
