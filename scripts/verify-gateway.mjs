// Run on Ubuntu after deployment. Exercises only the already-running model;
// disposable mapping is identical, test key is revoked, and PID must not change.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { launchCapabilities } from "../agent/launch-capabilities.mjs";
import { verificationTarget } from "./verification-target.mjs";
const { base, serviceId, headers: admin } = verificationTarget();
async function api(path, method = "GET", body) {
  const response = await fetch(`${base}${path}`, { method, headers: admin, signal: AbortSignal.timeout(40_000), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const value = await response.json(); assert.ok(response.ok, `${path}: ${response.status} ${value?.error ?? ""}`); return value;
}
const before = (await api("/api/services")).services.find((item) => item.id === serviceId);
assert.ok(before.healthy && before.pid, "A healthy model is required; this check never starts a stopped one");
assert.equal(await api("/api/benchmarks/active"), null);
assert.equal((await api("/api/tuning")).active, null);
assert.equal((await api("/api/shootouts")).active, null);
const embeddings = launchCapabilities(await api("/api/inference/launch-config")).embeddings;
const alias = `verify-${randomUUID().slice(0, 8)}`;
let issued, mapped = false;
try {
  issued = await api("/api/gateway/clients", "POST", { name: "Gateway deployment verification" });
  await api(`/api/gateway/aliases/${alias}`, "PUT", { source: "active" }); mapped = true;
  const headers = { ...admin, authorization: `Bearer ${issued.key}` };
  assert.equal((await fetch(`${base}/v1/models`, { headers: admin })).status, 401);
  const models = await (await fetch(`${base}/v1/models`, { headers })).json();
  assert.ok(models.data.some((item) => item.id === alias));
  const complete = (model, stream = false, text = "Reply with the word GATEWAY_OK.") => fetch(`${base}/v1/chat/completions`, {
    method: "POST", headers, signal: AbortSignal.timeout(120_000), body: JSON.stringify({ model, messages: [{ role: "user", content: text }], max_tokens: 96, stream, chat_template_kwargs: { enable_thinking: false } }),
  });
  if (embeddings) {
    const embed = (model) => fetch(`${base}/v1/embeddings`, {
      method: "POST", headers, signal: AbortSignal.timeout(120_000), body: JSON.stringify({ model, input: "Gateway verification fixture", encoding_format: "float" }),
    });
    await Promise.all(["current", alias, "current", alias].map(async (model) => {
      const response = await embed(model); assert.equal(response.status, 200);
      const value = await response.json(); assert.ok(value.data?.length); assert.ok(value.usage?.prompt_tokens > 0);
    }));
    console.log("Current and saved-alias embeddings, concurrent queue and measured usage passed");
  } else {
    const result = await complete("current"); assert.equal(result.status, 200);
    const value = await result.json(); assert.ok(value.choices.length); assert.ok(value.usage.completion_tokens > 0);
    console.log("Live non-stream completion and measured usage passed");
    const streaming = await complete(alias, true); assert.equal(streaming.status, 200);
    const sse = await streaming.text(); assert.ok(sse.includes("[DONE]")); assert.ok(sse.includes("completion_tokens"));
    console.log("Saved-alias SSE completion and measured usage passed");
    const parallel = [complete("current", false, "Explain a mutex in three sentences."), complete(alias, false, "Explain FIFO ordering in three sentences.")];
    await new Promise((resolve) => setTimeout(resolve, 80));
    const queue = await api("/api/gateway"); assert.ok(queue.active || queue.recentRequests.length >= 2);
    await Promise.all(parallel.map(async (pending) => { const response = await pending; assert.equal(response.status, 200); assert.ok((await response.json()).choices.length); }));
  }
  for (let n = 0; n < 40; n++) { const state = await api("/api/gateway"); if (!state.active && !state.queued.length && state.clients.find((client) => client.id === issued.client.id).stats.completed === 4) break; await new Promise((resolve) => setTimeout(resolve, 100)); }
  const state = await api("/api/gateway"); const client = state.clients.find((item) => item.id === issued.client.id);
  assert.equal(client.stats.completed, 4); assert.equal(client.stats.usageMeasuredRequests, 4);
  assert.ok(!JSON.stringify(state).includes(issued.key)); assert.ok(!JSON.stringify(state).includes("GATEWAY_OK"));
  assert.ok(!JSON.stringify(state).includes("Gateway verification fixture"));
  assert.ok(!JSON.stringify(await api("/api/state")).includes(issued.key));
  const after = (await api("/api/services")).services.find((item) => item.id === serviceId); assert.equal(after.pid, before.pid, "Existing model was not restarted");
  console.log("Concurrent queue, metadata privacy, and unchanged model PID passed");
} finally {
  if (issued) await api(`/api/gateway/clients/${issued.client.id}/revoke`, "POST", {});
  if (mapped) await api(`/api/gateway/aliases/${alias}`, "DELETE");
}
assert.equal((await fetch(`${base}/v1/models`, { headers: { ...admin, authorization: `Bearer ${issued.key}` } })).status, 401);
console.log("Disposable key revoked and mapping removed; no model settings changed");
