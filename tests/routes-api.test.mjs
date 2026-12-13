import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createConfigHandler, createRecordingHandler } from "../agent/routes/settings.mjs";
import { createInferenceHandler } from "../agent/routes/inference.mjs";
import { createServiceActionHandler } from "../agent/routes/services.mjs";

function responseRecorder() {
  return {
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; },
  };
}

const url = (path) => new URL(path, "http://127.0.0.1");
const current = () => null;
const idleRunner = { current, busy: () => false };

// Factories export handlers without importing server.mjs or constructing real runners.
// Unsupported paths must decline without accessing any injected dependency.
test("every route module exports boolean handlers and preserves the HTTP unknown-route response", async (t) => {
  const modules = await readdir(new URL("../agent/routes/", import.meta.url));
  assert.deepEqual(modules.sort(), ["benchmarks.mjs", "checks.mjs", "gateway-admin.mjs", "inference.mjs", "judge.mjs", "models.mjs", "services.mjs", "session.mjs", "settings.mjs", "tuning.mjs"]);
  for (const filename of modules) {
    const exports = await import(new URL(`../agent/routes/${filename}`, import.meta.url));
    assert.ok(Object.keys(exports).length > 0, filename);
    for (const [name, factory] of Object.entries(exports)) {
      assert.equal(typeof factory, "function", `${filename}:${name}`);
      const handler = factory({});
      assert.equal(typeof handler, "function");
      const response = responseRecorder();
      const result = handler({ method: "GET" }, response, url("/api/unknown-route"));
      assert.ok(result instanceof Promise);
      assert.equal(await result, false, `${filename}:${name}`);
      assert.equal(response.body, undefined);
    }
  }

  const directory = await mkdtemp(join(tmpdir(), "orbit-routes-api-"));
  const reservation = createServer();
  await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port;
  await new Promise((resolve) => reservation.close(resolve));
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify({ modelDirectories: [], services: [], uiTarget: "http://127.0.0.1:1" }));
  const child = spawn(process.execPath, ["agent/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, ORBIT_CONFIG: configPath, ORBIT_STATE: join(directory, "state.json"), ORBIT_GATEWAY_STATE: join(directory, "gateway.json"), ORBIT_PORT: String(port), ORBIT_HOST: "127.0.0.1", ORBIT_REQUIRE_TAILSCALE_IDENTITY: "false", ORBIT_BASIC_AUTH_USER: "fixture", ORBIT_BASIC_AUTH_PASSWORD: "fixture" },
    stdio: "ignore",
  });
  t.after(async () => {
    child.kill("SIGTERM");
    if (child.exitCode === null) await new Promise((resolve) => child.once("exit", resolve));
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;
  const headers = { authorization: `Basic ${Buffer.from("fixture:fixture").toString("base64")}` };
  let ready = false;
  for (let index = 0; index < 100; index++) {
    try { if ((await fetch(`${base}/api/health`, { headers })).ok) { ready = true; break; } } catch { /* Backend starting. */ }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.ok(ready, "fixture backend started");
  assert.equal((await fetch(`${base}/api/unknown-route`)).status, 401);
  for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const response = await fetch(`${base}/api/unknown-route`, { method, headers });
    assert.equal(response.status, 404, method);
    assert.equal(await response.text(), '{"error":"Unknown Orbit API route"}');
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("content-length"), "35");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  }
  const response = await fetch(`${base}/api/health`, { headers });
  assert.equal(response.status, 200, "a handled route must not fall through to the 404");
  assert.equal((await response.json()).ok, true);
});

test("route handlers read changed configuration and recovery flags at the point of use", async () => {
  let config = { recording: { telemetry: true, capturePrompts: true, captureBackend: true } };
  const recording = createRecordingHandler({ getConfig: () => config });
  const response = responseRecorder();
  assert.equal(await recording({ method: "GET" }, response, url("/api/config/recording")), true);
  assert.equal(JSON.parse(response.body).telemetry, true);
  config = { recording: { telemetry: false, capturePrompts: false, captureBackend: false } };
  assert.equal(await recording({ method: "GET" }, response, url("/api/config/recording")), true);
  assert.equal(JSON.parse(response.body).telemetry, false);
  assert.equal(await recording({ method: "DELETE" }, response, url("/api/config/recording")), false);

  const reload = createConfigHandler({ getConfig: () => config, reloadConfig: async () => { config = { recording: { telemetry: true } }; } });
  assert.equal(await reload({ method: "POST" }, response, url("/api/config/reload")), true);
  await recording({ method: "GET" }, response, url("/api/config/recording"));
  assert.equal(JSON.parse(response.body).telemetry, true);

  let recovering = false; let launchPending = false; let gatewayBusy = false;
  const handler = createInferenceHandler({
    getStartupRecovery: () => recovering, getLaunchPending: () => launchPending,
    gpuScheduler: idleRunner, inferenceGateway: { ...idleRunner, busy: () => gatewayBusy }, inferenceChecks: idleRunner,
    settingsRestore: idleRunner, launchJobs: idleRunner, benchmarkRunner: idleRunner,
    tuningRunner: idleRunner, shootoutRunner: idleRunner, judgeRunner: idleRunner,
    selectInferenceService: async () => ({ id: "fixture" }),
  });
  const request = (body) => ({
    method: "POST",
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); },
  });
  const activeUrl = url("/api/inference/active");
  assert.equal(await handler(request(), response, activeUrl), true);
  gatewayBusy = true;
  await assert.rejects(handler(request(), response, activeUrl), { status: 409, code: "inference_busy" });
  assert.equal(await handler(request({ force: true }), response, activeUrl), true);
  gatewayBusy = false; recovering = true;
  await assert.rejects(handler(request({ force: true }), response, activeUrl), { status: 409, message: "Wait for the current launch or restore to finish before switching stacks" });
  recovering = false; launchPending = true;
  await assert.rejects(handler(request({ force: true }), response, activeUrl), { status: 409 });
});

test("service routes publish launchPending during actions and clear it after failures", async () => {
  let pending = false;
  let release;
  const action = new Promise((resolve) => { release = resolve; });
  const handler = createServiceActionHandler({
    isInferenceId: () => true, getLaunchPending: () => pending, setLaunchPending: (value) => { pending = value; },
    benchmarkRunner: idleRunner, tuningRunner: idleRunner, shootoutRunner: idleRunner, judgeRunner: idleRunner,
    serviceAction: async () => { assert.equal(pending, true); await action; throw Object.assign(new Error("Fixture stop failure"), { status: 400 }); },
  });
  const stopped = handler({ method: "POST" }, responseRecorder(), url("/api/services/fixture/stop"));
  assert.equal(pending, true);
  release();
  await assert.rejects(stopped, { status: 400, message: "Fixture stop failure" });
  assert.equal(pending, false);
});
