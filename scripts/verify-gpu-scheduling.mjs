// Live checkpoint smoke test: two disposable benchmark answers plus foreground
// chat. Preserves the already-running model/config, removes its temporary suite.
import assert from "node:assert/strict";
import { verificationTarget } from "./verification-target.mjs";
const { base, serviceId, headers } = verificationTarget();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function api(path, method = "GET", body) {
  const response = await fetch(base + path, { method, headers, signal: AbortSignal.timeout(120_000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const value = await response.json(); assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(value?.error ?? value)}`); return value;
}
const before = (await api("/api/services")).services.find((value) => value.id === serviceId);
assert.ok(before.healthy && before.pid, "Healthy running model required; this check never starts a stopped model");
const launch = await api("/api/inference/launch-config");
assert.equal(await api("/api/benchmarks/active"), null);
assert.equal((await api("/api/tuning")).active, null);
assert.equal((await api("/api/shootouts")).active, null);
assert.equal((await api("/api/checks")).activeId, null);
assert.equal((await api("/api/workload")).scheduler.active, null);
let suite, pending;
try {
  suite = await api("/api/benchmark-suites", "POST", { name: "GPU checkpoint deployment verification", description: "Disposable workflow verification, not a model quality benchmark", generation: { reasoning: "off" }, tests: [
    { prompt: "List the integers from 1 to 100, one per line. Nothing else.", category: "Scheduler verification" },
    { prompt: "Reply with exactly BENCH_OK.", category: "Scheduler verification", scoring: { kind: "exact", answer: "BENCH_OK" } },
  ] });
  pending = api("/api/benchmarks/run", "POST", { suiteId: suite.id, temperature: 0 });
  // Attach an error observer immediately while polling the independent state API.
  void pending.catch(() => {});
  let backgroundSeen = false;
  for (let n = 0; n < 100; n++) { const state = await api("/api/workload"); if (state.scheduler.active?.priority === "background") { backgroundSeen = true; break; } await pause(50); }
  assert.ok(backgroundSeen, "Benchmark must own the background GPU lease");
  await pause(300);
  const blocked = await fetch(base + "/api/config/reload", { method: "POST", headers, body: "{}" }); assert.equal(blocked.status, 409);
  const reply = await api("/api/chat", "POST", { messages: [{ role: "user", content: "Reply with exactly FOREGROUND_OK." }], stream: false, temperature: 0, max_tokens: 512, chat_template_kwargs: { enable_thinking: false } });
  const foregroundFinished = Date.now(); assert.equal(reply.choices[0].message.content.trim(), "FOREGROUND_OK");
  const run = await pending; pending = null;
  assert.equal(run.status, "completed"); assert.equal(run.results.length, 2); assert.ok(run.scheduling.resumes >= 1);
  assert.ok(foregroundFinished <= Date.parse(run.finishedAt), "Foreground request must finish before background's remaining answers");
  console.log("Real foreground chat served at a safe benchmark checkpoint; background resumed and recorded both answers");
} finally {
  if (pending) { const active = await api("/api/benchmarks/active"); if (active) await api(`/api/benchmarks/${active.id}/cancel`, "POST", {}); await pending.catch(() => {}); }
  if (suite) await api(`/api/benchmark-suites/${suite.id}`, "DELETE");
}
assert.equal((await api("/api/services")).services.find((value) => value.id === serviceId).pid, before.pid);
assert.deepEqual(await api("/api/inference/launch-config"), launch);
console.log("Temporary suite removed; model PID and exact launch/projector configuration unchanged");
