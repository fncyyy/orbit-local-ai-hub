import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("real backend separates app keys from Basic administration and persists revocation", async (t) => {
  const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
  const directory = await mkdtemp(join(tmpdir(), "orbit-gateway-server-"));
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify({ modelDirectories: [], services: [], uiTarget: "http://127.0.0.1:1" }));
  const child = spawn(process.execPath, ["agent/server.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, ORBIT_CONFIG: configPath, ORBIT_STATE: join(directory, "state.json"), ORBIT_GATEWAY_STATE: join(directory, "gateway.json"), ORBIT_PORT: String(port), ORBIT_HOST: "127.0.0.1", ORBIT_REQUIRE_TAILSCALE_IDENTITY: "false", ORBIT_BASIC_AUTH_USER: "fixture", ORBIT_BASIC_AUTH_PASSWORD: "admin-only" }, stdio: "ignore" });
  t.after(async () => { child.kill("SIGTERM"); if (child.exitCode === null) await new Promise((resolve) => child.once("exit", resolve)); });
  const base = `http://127.0.0.1:${port}`;
  for (let n = 0; n < 60; n++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* Startup */ } await new Promise((resolve) => setTimeout(resolve, 30)); }
  const headers = { authorization: `Basic ${Buffer.from("fixture:admin-only").toString("base64")}`, "content-type": "application/json" };
  let created;
  for (let attempt = 0; attempt < 60; attempt++) {
    created = await fetch(`${base}/api/gateway/clients`, { method: "POST", headers, body: JSON.stringify({ name: "Fixture app" }) });
    if (created.status !== 503) break; // Listening can precede interrupted-job recovery.
    await created.arrayBuffer();
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(created.status, 201); const issued = await created.json();
  const bearer = { authorization: `Bearer ${issued.key}` };
  assert.equal((await fetch(`${base}/api/state`, { headers: bearer })).status, 401);
  assert.equal((await fetch(`${base}/v1/embeddings`, { method: "POST", headers, body: JSON.stringify({ model: "current", input: "fixture" }) })).status, 401, "embeddings requires an app key");
  assert.equal((await fetch(`${base}/v1/models`, { headers })).status, 401, "admin Basic auth is not an app key");
  assert.equal((await fetch(`${base}/v1/models`, { headers: bearer })).status, 200);
  const oversized = await fetch(`${base}/v1/embeddings`, { method: "POST", headers: { ...bearer, "content-type": "application/json" }, body: JSON.stringify({ model: "current", input: "x".repeat(2 * 1024 * 1024) }) });
  assert.equal(oversized.status, 413, "embeddings uses the existing production body-size limit");
  const status = await (await fetch(`${base}/api/gateway`, { headers })).json();
  assert.equal(status.limits.maxQueued, 16); assert.equal(status.aliases[0].name, "current"); assert.equal(status.active, null);
  assert.ok(!JSON.stringify(status).includes(issued.key));
  const presets = await (await fetch(`${base}/api/presets`, { headers })).json(); assert.ok(Array.isArray(presets.presets));
  assert.equal((await fetch(`${base}/api/gateway/aliases/current`, { method: "DELETE", headers })).status, 400);
  const revoked = await fetch(`${base}/api/gateway/clients/${issued.client.id}/revoke`, { method: "POST", headers }); assert.equal(revoked.status, 200);
  assert.equal((await fetch(`${base}/v1/models`, { headers: bearer })).status, 401);
});
