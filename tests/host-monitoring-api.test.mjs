import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("backend history and notification APIs use private files and never poll a sleeping model", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "orbit-host-api-"));
  const upstreamRequests = []; const deliveries = [];
  const upstream = createServer(async (request, response) => {
    upstreamRequests.push(request.url);
    if (request.url === "/topic") {
      let body = ""; for await (const chunk of request) body += chunk;
      deliveries.push(body); response.end("ok"); return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ is_sleeping: true, model_path: "/fake/model.gguf" }));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const upstreamUrl = `http://127.0.0.1:${upstream.address().port}`;
  const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify({ modelDirectories: [], services: [{ id: "llama-cpp", name: "Sleeping fixture", managed: false, health: { url: `${upstreamUrl}/health` } }], inference: { chatUrl: `${upstreamUrl}/v1/chat/completions`, idleSeconds: 30 }, uiTarget: "http://127.0.0.1:1" }));
  const child = spawn(process.execPath, ["agent/server.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, ORBIT_CONFIG: configPath, ORBIT_STATE: join(directory, "state.json"), ORBIT_GATEWAY_STATE: join(directory, "gateway.json"), ORBIT_PORT: String(port), ORBIT_HOST: "127.0.0.1", ORBIT_REQUIRE_TAILSCALE_IDENTITY: "false", ORBIT_BASIC_AUTH_USER: "fixture", ORBIT_BASIC_AUTH_PASSWORD: "fixture" }, stdio: "ignore" });
  t.after(async () => {
    child.kill("SIGTERM"); if (child.exitCode === null) await new Promise((resolve) => child.once("exit", resolve));
    upstream.closeAllConnections(); await new Promise((resolve) => upstream.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  for (let index = 0; index < 100; index++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* Backend starting. */ } await new Promise((resolve) => setTimeout(resolve, 30)); }
  const headers = { authorization: `Basic ${Buffer.from("fixture:fixture").toString("base64")}`, "content-type": "application/json" };
  assert.equal((await fetch(`${base}/api/telemetry/history`)).status, 401);
  for (const range of ["1h", "6h", "24h", "7d"]) {
    const response = await fetch(`${base}/api/telemetry/history?range=${range}`, { headers }); assert.equal(response.status, 200);
    const history = await response.json(); assert.ok(history.points.length <= 360);
    assert.equal(history.points.at(-1).values.generationTokensPerSecond.avg, null);
  }
  assert.equal((await fetch(`${base}/api/telemetry/history?range=wrong`, { headers })).status, 400);
  assert.ok(upstreamRequests.length > 0); assert.ok(upstreamRequests.every((path) => path === "/health"), "No props, slots, metrics or completion polling from history");
  for (let index = 0; index < 100; index++) { try { await stat(join(directory, "state.sqlite")); break; } catch { await new Promise((resolve) => setTimeout(resolve, 30)); } }
  assert.equal((await stat(join(directory, "state.sqlite"))).mode & 0o777, 0o600);
  const configured = await fetch(`${base}/api/settings/notifications`, { method: "PATCH", headers, body: JSON.stringify({ ntfyUrl: `${upstreamUrl}/topic`, ntfyToken: "PRIVATE_TOKEN", events: ["jobFinished"] }) });
  assert.equal(configured.status, 200); assert.doesNotMatch(JSON.stringify(await configured.json()), /PRIVATE_TOKEN|\/topic/);
  const sent = await fetch(`${base}/api/settings/notifications/test`, { method: "POST", headers, body: "{}" }); assert.equal(sent.status, 202); assert.equal((await sent.json()).queued, true);
  let state;
  for (let index = 0; index < 100; index++) { state = await (await fetch(`${base}/api/settings/notifications`, { headers })).json(); if (state.lastDelivery) break; await new Promise((resolve) => setTimeout(resolve, 20)); }
  assert.equal(state.lastDelivery.status, "delivered"); assert.equal(deliveries.length, 1);
  assert.equal((await stat(join(directory, "notifications-private.json"))).mode & 0o777, 0o600);
  assert.match(await readFile(join(directory, "notifications-private.json"), "utf8"), /PRIVATE_TOKEN/);
  const invalid = await fetch(`${base}/api/settings/notifications`, { method: "PATCH", headers, body: JSON.stringify({ webhookUrl: "http://secret@localhost" }) }); assert.equal(invalid.status, 400);
});
