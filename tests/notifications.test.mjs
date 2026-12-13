import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNotifications, notificationUrl } from "../agent/notifications.mjs";
import { exportBackup } from "../agent/config-backup.mjs";

async function fixture(t, handler = (request, response) => response.end("ok"), options = {}) {
  const directory = await mkdtemp(join(tmpdir(), "orbit-notifications-"));
  const server = createServer(handler); await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const path = join(directory, "notifications-private.json");
  const notifications = createNotifications({ path, retryMs: 1, ...options }); await notifications.ready();
  t.after(async () => { await notifications.flush(); notifications.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await rm(directory, { recursive: true, force: true }); });
  return { notifications, path, url: `http://127.0.0.1:${server.address().port}` };
}

test("notification URLs allow HTTP/HTTPS only and reject credentials, fragments, controls and oversized inputs", () => {
  assert.equal(notificationUrl(""), "");
  assert.equal(notificationUrl("https://ntfy.sh/topic?x=1"), "https://ntfy.sh/topic?x=1");
  assert.equal(notificationUrl("http://127.0.0.1:1234/test"), "http://127.0.0.1:1234/test");
  for (const value of ["file:///tmp/out", "ftp://example.com", "javascript:alert(1)", "http://user:pass@host/path", "https://token@host", "https://host/#secret", "https://host/\nabc", "https://host/ a", "https://host/\0", "https://host/" + "x".repeat(2048), null]) assert.throws(() => notificationUrl(value), { status: 400 });
});

test("routes selected events to both destinations with metadata only, masks secrets and excludes them from backup", async (t) => {
  const requests = [];
  const { notifications, url, path } = await fixture(t, async (request, response) => {
    let body = ""; for await (const chunk of request) body += chunk;
    requests.push({ path: request.url, title: request.headers.title, authorization: request.headers.authorization, contentType: request.headers["content-type"], body }); response.end("ok");
  });
  await notifications.configure({ ntfyUrl: `${url}/private-topic`, ntfyToken: "TOP_SECRET", webhookUrl: `${url}/webhook?token=HOOK_SECRET`, events: ["jobFailed"] });
  assert.equal(notifications.notify({ type: "jobFinished", key: "a" }), false);
  assert.equal(notifications.notify({ type: "jobFailed", key: "a", kind: "check", status: "failed", prompt: "PRIVATE_PROMPT", answer: "PRIVATE_ANSWER", error: "SECRET_ERROR" }), true);
  await notifications.flush(); assert.equal(requests.length, 2);
  assert.equal(requests[0].authorization, "Bearer TOP_SECRET"); assert.equal(requests[1].authorization, undefined);
  assert.equal(requests[0].title, "Orbit: Background job failed");
  assert.match(requests[0].body, /^Job: check\nStatus: failed\nAt: /); assert.doesNotMatch(requests[0].body, /[{}]/);
  assert.match(requests[1].contentType, /application\/json/);
  const body = JSON.parse(requests[1].body); assert.equal(body.jobKind, "check"); assert.equal(body.status, "failed");
  assert.doesNotMatch(JSON.stringify(requests.map((item) => item.body)), /PRIVATE_|SECRET_ERROR/);
  const publicState = await notifications.publicState();
  assert.equal(publicState.ntfyToken, "••••••"); assert.equal(publicState.webhookUrl, "••••••"); assert.equal(publicState.lastDelivery.status, "delivered");
  assert.doesNotMatch(JSON.stringify(publicState), /TOP_SECRET|HOOK_SECRET|private-topic/);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.match(await readFile(path, "utf8"), /TOP_SECRET/);
  const backup = exportBackup({ modelDirectories: [], notifications: { ntfyToken: "TOP_SECRET", webhookUrl: "HOOK_SECRET" } }, { presets: [], benchmarkSuites: [], notifications: { webhookUrl: "HOOK_SECRET" } });
  assert.doesNotMatch(JSON.stringify(backup), /TOP_SECRET|HOOK_SECRET|notifications/);
  await notifications.configure({ events: ["jobFinished"] }); assert.equal((await notifications.publicState()).ntfyUrl, "••••••");
  await notifications.configure({ ntfyToken: "", webhookUrl: "" }); assert.equal((await notifications.publicState()).ntfyToken, "");
  await assert.rejects(notifications.configure({ gpuMinutes: 0 }), { status: 400 });
  await assert.rejects(notifications.configure({ events: ["unknown"] }), { status: 400 });
  await assert.rejects(notifications.configure({ ntfyToken: "secret\r\nInjected" }), { status: 400 });
});

test("dedupe is synchronous, rate-limited per key, and survives restart", async (t) => {
  let deliveries = 0; let now = 1000;
  const { notifications, url, path } = await fixture(t, (request, response) => { deliveries++; response.end("ok"); }, { now: () => now });
  await notifications.configure({ webhookUrl: url, events: ["serviceCrash"] });
  assert.equal(notifications.notify({ type: "serviceCrash", key: "model" }), true);
  assert.equal(notifications.notify({ type: "serviceCrash", key: "model" }), false);
  assert.equal(notifications.notify({ type: "serviceCrash", key: "another" }), true);
  await notifications.flush(); assert.equal(deliveries, 2);
  const restart = createNotifications({ path, now: () => now, retryMs: 1 }); await restart.ready();
  assert.equal(restart.notify({ type: "serviceCrash", key: "model" }), false);
  now += 15 * 60000; assert.equal(restart.notify({ type: "serviceCrash", key: "model" }), true);
  await restart.flush(); restart.close(); assert.equal(deliveries, 3);
});

test("test deliveries bypass event selection; delivery failure retries once and records sanitized status", async (t) => {
  let attempts = 0;
  const { notifications, url } = await fixture(t, (request, response) => { attempts++; response.writeHead(503); response.end("PRIVATE_RESPONSE"); });
  await assert.rejects(notifications.test(), /Save/);
  await notifications.configure({ webhookUrl: `${url}/SECRET_PATH`, events: [] });
  assert.deepEqual(await notifications.test(), { queued: true });
  await notifications.flush(); assert.equal(attempts, 2);
  const result = (await notifications.publicState()).lastDelivery;
  assert.equal(result.status, "failed"); assert.equal(result.results[0].error, "HTTP 503");
  assert.doesNotMatch(JSON.stringify(result), /SECRET_PATH|PRIVATE_RESPONSE/);
  assert.deepEqual(await notifications.test(), { queued: false }, "double clicks are ignored");
});

test("Send test can be repeated after a few seconds while real events keep the 15-minute dedupe", async (t) => {
  let now = 1_000_000;
  const { notifications, url } = await fixture(t, (request, response) => response.end("ok"), { now: () => now });
  await notifications.configure({ webhookUrl: `${url}/hook`, events: ["jobFailed"] });
  assert.deepEqual(await notifications.test(), { queued: true });
  now += 11_000;
  assert.deepEqual(await notifications.test(), { queued: true });
  assert.equal(notifications.notify({ type: "jobFailed", key: "job" }), true);
  now += 11_000;
  assert.equal(notifications.notify({ type: "jobFailed", key: "job" }), false);
  await notifications.flush();
});

test("timeouts and redirects fail without exposing or forwarding credentials", async (t) => {
  let forwarded = 0;
  const { notifications, url } = await fixture(t, (request, response) => {
    if (request.url === "/stolen") forwarded++;
    if (request.url === "/redirect") { response.writeHead(302, { location: "/stolen" }); response.end(); }
  }, { timeoutMs: 20 });
  await notifications.configure({ ntfyUrl: `${url}/redirect`, ntfyToken: "TOP_SECRET" });
  await notifications.test(); await notifications.flush(); assert.equal((await notifications.publicState()).lastDelivery.status, "failed");
  assert.equal(forwarded, 0);
  await notifications.configure({ ntfyUrl: `${url}/hang` });
  notifications.notify({ type: "test", key: "other" }); await notifications.flush();
  assert.equal((await notifications.publicState()).lastDelivery.results[0].error, "Connection failed or timed out");
});

test("sustained GPU heat needs contiguous observations; missing values, gaps and recovery reset duration", async (t) => {
  let deliveries = 0; let now = 60000;
  const { notifications, url } = await fixture(t, (request, response) => { deliveries++; response.end("ok"); }, { now: () => now });
  await notifications.configure({ webhookUrl: url, events: ["gpuTemperature"], gpuTemperatureC: 80, gpuMinutes: 2 });
  const sample = (temperature, gap = false) => { notifications.observeTelemetry({ at: now, gap, values: { gpuTemperatureC: temperature } }); now += 60000; };
  sample(90); sample(90); sample(null); sample(90); sample(90); sample(90, true);
  await notifications.flush(); assert.equal(deliveries, 0);
  sample(90); sample(90); await notifications.flush(); assert.equal(deliveries, 1);
  sample(90); await notifications.flush(); assert.equal(deliveries, 1);
  now += 16 * 60000; sample(90); sample(90); sample(80); sample(90); sample(90);
  await notifications.flush(); assert.equal(deliveries, 1);
  sample(90); await notifications.flush(); assert.equal(deliveries, 2);
});

test("ntfy tokens stay bound to the saved topic and require HTTPS outside loopback", async t => {
  const { notifications, path } = await fixture(t);
  await notifications.configure({ntfyUrl: "https://notify.example.test/topic", ntfyToken: "fixture"});
  await notifications.configure({events: ["jobFailed"]});
  assert.equal((await notifications.publicState()).ntfyToken, "••••••");
  const changed = await notifications.configure({ntfyUrl: "https://other.example.test/topic"});
  assert.equal(changed.ntfyToken, "");
  assert.equal(JSON.parse(await readFile(path, "utf8")).ntfyToken, "");
  await assert.rejects(notifications.configure({ntfyUrl: "http://notify.example.test/topic", ntfyToken: "fixture"}), /HTTPS/);
  const replacement = await notifications.configure({ntfyUrl: "https://other.example.test/topic2", ntfyToken: "replacement"});
  assert.equal(replacement.ntfyToken, "••••••");
  assert.equal((await notifications.configure({ntfyUrl: ""})).ntfyToken, "");
});
