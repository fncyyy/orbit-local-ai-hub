import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("judge administrative routes require auth, return saved opinions and handle invalid admission/cancel", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "orbit-judge-api-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify({ modelDirectories: [], services: [], uiTarget: "http://127.0.0.1:1" }));
  const statePath = join(directory, "state.json");
  await writeFile(statePath, JSON.stringify({ version: 4, benchmarkRuns: [], judgeJobs: [{ id: "saved", status: "completed", runIds: ["left", "right"], pairs: [{ prompt: "private prompt" }], records: [{ rawOutput: "private output" }], baseline: { config: { args: ["private args"] } } }] }));
  const child = spawn(process.execPath, ["agent/server.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, ORBIT_CONFIG: configPath, ORBIT_STATE: statePath, ORBIT_GATEWAY_STATE: join(directory, "gateway.json"), ORBIT_PORT: String(port), ORBIT_HOST: "127.0.0.1", ORBIT_REQUIRE_TAILSCALE_IDENTITY: "false", ORBIT_BASIC_AUTH_USER: "fixture", ORBIT_BASIC_AUTH_PASSWORD: "admin-only" }, stdio: "ignore" });
  t.after(async () => { child.kill("SIGTERM"); if (child.exitCode === null) await new Promise((resolve) => child.once("exit", resolve)); });
  const base = `http://127.0.0.1:${port}`;
  for (let n = 0; n < 80; n++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* Startup */ } await new Promise((resolve) => setTimeout(resolve, 20)); }
  const headers = { authorization: `Basic ${Buffer.from("fixture:admin-only").toString("base64")}`, "content-type": "application/json" };
  for (const [path, method] of [["/api/judge", "GET"], ["/api/judge/options", "GET"], ["/api/judge/saved", "GET"], ["/api/judge/start", "POST"], ["/api/judge/saved/cancel", "POST"]]) assert.equal((await fetch(base + path, { method })).status, 401);
  const listed = await (await fetch(`${base}/api/judge`, { headers })).json();
  assert.equal(listed.jobs[0].id, "saved"); assert.equal(listed.activeId, null); assert.ok(listed.defaultRubric.includes("correct"));
  assert.ok(!JSON.stringify(listed).includes("private"));
  const detail = await (await fetch(`${base}/api/judge/saved`, { headers })).json(); assert.equal(detail.records[0].rawOutput, "private output");
  assert.equal((await fetch(`${base}/api/judge/missing`, { headers })).status, 404);
  assert.equal((await fetch(`${base}/api/judge/saved/cancel`, { method: "POST", headers, body: "{}" })).status, 409);
  assert.equal((await fetch(`${base}/api/judge/start`, { method: "POST", headers, body: JSON.stringify({ runIds: ["missing", "missing"] }) })).status, 400);
  assert.equal((await fetch(`${base}/api/judge/start`, { method: "POST", headers, body: JSON.stringify({ runIds: ["left", "right"] }) })).status, 404);
});
