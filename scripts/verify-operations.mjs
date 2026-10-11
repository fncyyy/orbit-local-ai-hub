// Text-only smoke test. Uses a healthy existing model, never changes launches.
// Temporary pack is removed and key revoked; labelled reports remain for audit.
import assert from "node:assert/strict";
import { readChatResponse } from "../app/chat-stream.mjs";
import { verificationTarget } from "./verification-target.mjs";
const { base, serviceId, headers: admin } = verificationTarget();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function api(path, method = "GET", body) {
  const response = await fetch(`${base}${path}`, { method, headers: admin, signal: AbortSignal.timeout(40_000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const value = await response.json(); assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(value?.error ?? value)}`); return value;
}
async function settled(id) {
  for (let n = 0; n < 300; n++) { const run = await api(`/api/checks/runs/${id}`); if (run.status !== "running") return run; await pause(1000); }
  throw new Error("Check exceeded five minutes");
}
const before = (await api("/api/services")).services.find((item) => item.id === serviceId);
assert.ok(before.healthy && before.pid, "Healthy running model required; no automatic launch allowed");
const launchBefore = await api("/api/inference/launch-config");
assert.equal(await api("/api/benchmarks/active"), null);
assert.equal((await api("/api/tuning")).active, null);
assert.equal((await api("/api/shootouts")).active, null);
assert.equal((await api("/api/checks")).activeId, null);
const workload = await api("/api/workload"); assert.equal(workload.gateway.active, null); assert.equal(workload.gateway.queued.length, 0);
const idle = await api("/api/inference/idle");
console.log("Scheduler/status available; native idle support:", idle.supported, "configured seconds:", idle.configuredSeconds);
let client, pack, activeRun;
try {
  const request = { messages: [{ role: "user", content: "Reply with exactly ORBIT_OK." }], max_tokens: 512, stream: true, temperature: 0, chat_template_kwargs: { enable_thinking: false } };
  const chat = await fetch(`${base}/api/chat`, { method: "POST", headers: admin, body: JSON.stringify(request), signal: AbortSignal.timeout(120_000) });
  const answer = await readChatResponse(chat); assert.equal(answer.content.trim(), "ORBIT_OK"); assert.ok(answer.usage?.completionTokens > 0);
  console.log("Real text chat/SSE and reported token usage passed");
  const controller = new AbortController(); let observed = false;
  const long = await fetch(`${base}/api/chat`, { method: "POST", headers: admin, signal: controller.signal, body: JSON.stringify({ ...request, max_tokens: 4096, messages: [{ role: "user", content: "List the integers from 1 to 1000, one per line." }] }) });
  await assert.rejects(readChatResponse(long, { signal: controller.signal, onUpdate(value) { if (!observed && value.content) { observed = true; controller.abort(); } } }));
  assert.ok(observed, "Real partial reply required before cancellation");
  for (let n = 0; n < 100; n++) { const queue = await api("/api/workload"); if (!queue.gateway.active && !queue.gateway.queued.length) break; await pause(100); }
  assert.equal((await api("/api/workload")).gateway.active, null);
  console.log("Cancellation aborts real generation and releases GPU ownership");
  client = await api("/api/gateway/clients", "POST", { name: "Operations deployment verification", profile: { defaultAlias: "current", maxOutputTokens: 512, maxPendingRequests: 1 } });
  const headers = { ...admin, authorization: `Bearer ${client.key}` };
  const publicRequest = async (extra) => fetch(`${base}/v1/chat/completions`, { method: "POST", headers, signal: AbortSignal.timeout(120_000), body: JSON.stringify({ ...request, stream: false, ...extra }) });
  assert.equal((await publicRequest({ max_tokens: 513 })).status, 400);
  assert.equal((await publicRequest({ n_predict: -1 })).status, 400);
  const response = await publicRequest({}); assert.equal(response.status, 200); assert.equal((await response.json()).choices[0].message.content.trim(), "ORBIT_OK");
  const updated = await api(`/api/gateway/clients/${client.client.id}/profile`, "PATCH", { maxOutputTokens: 1024, maxPendingRequests: 2 }); assert.equal(updated.client.profile.maxOutputTokens, 1024);
  console.log("App default alias, enforced budget, native bypass protection and profile editing passed");
  activeRun = (await api("/api/checks/start", "POST", { kind: "doctor", alias: "current" })).id;
  const doctor = await settled(activeRun); activeRun = null;
  console.log("Actual compatibility:", doctor.results.map((value) => `${value.name}: ${value.passed ? "PASS" : value.detail}`).join(" | "));
  assert.equal(doctor.results.length, 4); assert.equal(doctor.passed, 4);
  pack = await api("/api/checks/packs", "POST", { name: "Operations deployment verification", fixtures: [
    { name: "Saved streaming request", request, expected: { kind: "exact", text: "ORBIT_OK" } },
    { name: "Saved multi-turn request", request: { ...request, stream: false, messages: [{ role: "user", content: "Remember the code ORBIT_CONTEXT." }, { role: "assistant", content: "I will remember ORBIT_CONTEXT." }, { role: "user", content: "Reply only with the code I asked you to remember." }] }, expected: { kind: "exact", text: "ORBIT_CONTEXT" } },
  ] });
  activeRun = (await api("/api/checks/start", "POST", { packId: pack.id, alias: "current" })).id;
  const run = await settled(activeRun); activeRun = null;
  assert.equal(run.passed, 2); assert.equal(run.status, "completed");
  assert.ok(run.results.every((value) => value.configFingerprint === run.configFingerprint && value.usage?.completionTokens > 0));
  console.log("Saved regression pack, exact config and reported usage passed");
} finally {
  if (activeRun) { await api(`/api/checks/runs/${activeRun}/cancel`, "POST", {}); await settled(activeRun); }
  if (pack) await api(`/api/checks/packs/${pack.id}`, "DELETE");
  if (client) await api(`/api/gateway/clients/${client.client.id}/revoke`, "POST", {});
}
const after = (await api("/api/services")).services.find((item) => item.id === serviceId);
assert.equal(after.pid, before.pid, "Model must not restart during verification");
assert.deepEqual(await api("/api/inference/launch-config"), launchBefore);
console.log("Temporary artifacts cleaned; model PID and full launch/projector configuration unchanged");
