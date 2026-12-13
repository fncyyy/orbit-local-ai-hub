import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import test from "node:test";

for (const mode of ["tailscale", "basic"]) test(`real backend guards admin, gateway and UI in ${mode} mode`, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "orbit-request-guard-"));
  let child;
  let ui;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const stopped = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await stopped;
    }
    if (ui) await new Promise((resolve) => { ui.closeAllConnections(); ui.close(resolve); });
    await rm(directory, { recursive: true, force: true });
  });
  const bin = join(directory, "bin"); await mkdir(bin);
  for (const command of ["systemctl", "journalctl"]) await writeFile(join(bin, command), "#!/bin/sh\necho fixture-unavailable >&2\nexit 1\n", { mode: 0o700 });
  // The fixture can simulate an externally started stack without real services.
  await writeFile(join(bin, "systemctl"), '#!/bin/sh\nif [ "$3" = "stack-b.service" ] && [ -f "$ORBIT_CONFIG.running" ]; then\n  printf "LoadState=loaded\\nActiveState=active\\nSubState=running\\nMainPID=0\\n"\n  exit 0\nfi\necho fixture-unavailable >&2\nexit 1\n', { mode: 0o700 });
  let rendererHeaders;
  ui = createServer((req, res) => {
    rendererHeaders = req.headers;
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("set-cookie", "fixture=1");
    res.end("fixture UI");
  });
  await new Promise((resolve) => ui.listen(0, "127.0.0.1", resolve));
  const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
  const configPath = join(directory, "config.json");
  await writeFile(configPath, JSON.stringify({ modelDirectories: [], uiTarget: `http://127.0.0.1:${ui.address().port}`, services: [
    { id: "llama-cpp", name: "Fixture", launch: { command: "never-invoked" } },
    { id: "process-fixture", name: "Process fixture", launch: { command: process.execPath, args: ["-e", "console.error('prompt eval time = 1 ms, 3000 tokens per second'); setTimeout(() => {}, 5000)"] } },
    { id: "journal-fixture", name: "Journal fixture", systemd: { unit: "fixture.service" } },
    { id: "stack-a", name: "A", systemd: { unit: "stack-a.service" }, launcher: { configPath: join(directory, "launch.json") } },
    // Orbit follows an externally started stack only once it answers its health check.
    { id: "stack-b", name: "B", systemd: { unit: "stack-b.service" }, health: { url: `http://127.0.0.1:${ui.address().port}/health` }, launcher: { configPath: join(directory, "launch.json") } },
  ] }));
  await writeFile(join(directory, "launch.json"), JSON.stringify({ modelPath: "/fixture/model.gguf", args: [] }));
  child = spawn(process.execPath, ["agent/server.mjs"], { cwd: new URL("..", import.meta.url), env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ORBIT_CONFIG: configPath, ORBIT_STATE: join(directory, "state.json"), ORBIT_GATEWAY_STATE: join(directory, "gateway.json"), ORBIT_PORT: String(port), ORBIT_HOST: "127.0.0.1", ORBIT_ALLOWED_HOSTS: "custom.example", ORBIT_REQUIRE_TAILSCALE_IDENTITY: String(mode === "tailscale"), ORBIT_BASIC_AUTH_USER: "fixture", ORBIT_BASIC_AUTH_PASSWORD: "admin-only" }, stdio: "ignore" });
  const credentials = mode === "tailscale" ? { "tailscale-user-login": "fixture@example.com" } : { authorization: `Basic ${Buffer.from("fixture:admin-only").toString("base64")}` };
  const host = `127.0.0.1:${port}`;
  const call = (path, { method = "GET", headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const outgoing = Object.fromEntries(Object.entries({ host, connection: "close", ...credentials, ...headers }).filter(([, value]) => value !== undefined));
    const req = httpRequest({ hostname: "127.0.0.1", port, path, method, setHost: false, headers: outgoing }, (res) => {
      const chunks = []; res.on("data", (chunk) => chunks.push(chunk)); res.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) });
      });
    });
    req.on("error", reject); req.end(body);
  });
  let ready = false;
  for (let n = 0; n < 100; n++) {
    try { if ((await call("/api/health")).status === 200) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.ok(ready, "fixture backend started");
  let observed = false;
  for (let n = 0; n < 100; n++) {
    if ((await call("/api/health-history")).json().observedAt) { observed = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.ok(observed, "initial independent observer finished before GET audit");
  const mutate = (headers, method = "POST", path = "/api/experiments") => call(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ prompt: "fixture", response: "fixture" }) });
  for (const headers of [{ origin: "https://attacker.example" }, { origin: "null" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: `http://${host}`, "sec-fetch-site": "cross-site" }, { origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" }]) {
    const result = await mutate(headers); assert.equal(result.status, 403); assert.match(result.json().error, /Cross-site/);
  }
  for (const method of ["PUT", "PATCH", "DELETE"]) assert.equal((await mutate({ origin: "null" }, method, "/api/not-a-route")).status, 403);
  assert.equal((await mutate({ origin: `http://${host}`, "sec-fetch-site": "same-origin" })).status, 201);
  assert.equal((await mutate({ "sec-fetch-site": "none" })).status, 201);
  assert.equal((await mutate({})).status, 201);
  assert.equal((await call("/api/services/llama-cpp/stop", { method: "POST" })).status, 200, "installed widget's empty POST remains accepted");
  assert.equal((await call("/api/services/llama-cpp/stop", { method: "POST", headers: { "content-type": "application/json", origin: `http://${host}`, "sec-fetch-site": "same-origin" }, body: "{}" })).status, 200);
  assert.equal((await mutate({ "content-type": "text/plain" })).status, 415);
  assert.equal((await call("/api/services/llama-cpp/stop", { method: "POST", headers: { "sec-fetch-site": "cross-site", "content-type": "application/x-www-form-urlencoded" } })).status, 403, "cross-site empty form is rejected");
  assert.equal((await call("/api/state")).json().experiments.length, 3, "rejected requests do not mutate state");
  for (const allowed of ["orbit.tail.ts.net", "localhost:5180", "127.9.8.7:1234", "[::1]:1234", "100.64.0.1:9472", "[fd7a:115c:a1e0::1]:9472", "custom.example", hostname()]) assert.equal((await call("/api/health", { headers: { host: allowed } })).status, 200, allowed);
  for (const path of ["/api/health", "/api/state", "/v1/models", "/"]) {
    for (const bad of ["attacker.example", ""]) {
      const result = await call(path, { headers: { host: bad, "x-forwarded-host": "localhost" } });
      assert.equal(result.status, 421); assert.match(result.json().error, /Host/);
    }
  }
  // An absent Host must reach Orbit's JSON guard rather than Node's default HTML/empty 400.
  const missing = await call("/api/health", { headers: { host: undefined } });
  assert.equal(missing.status, 421);
  const uiResult = await call("/", { headers: { cookie: "fixture=1", "x-forwarded-for": "192.0.2.1" } });
  assert.equal(uiResult.text, "fixture UI");
  const health = await call("/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.json(), { ok: true });
  for (const key of ["authorization", "cookie", "tailscale-user-login", "x-forwarded-for"]) assert.equal(rendererHeaders[key], undefined);
  for (const key of ["access-control-allow-origin", "set-cookie"]) assert.equal(uiResult.headers[key], undefined);
  for (const result of [uiResult, await call("/api/state"), await call("/v1/models")]) {
    assert.equal(result.headers["x-frame-options"], "DENY");
    assert.match(result.headers["content-security-policy"], /frame-ancestors 'none'/);
    assert.equal(result.headers["x-content-type-options"], "nosniff");
    assert.equal(result.headers["referrer-policy"], "no-referrer");
  }
  assert.equal((await call("/", { method: "POST" })).status, 405);
  const remote = { "x-forwarded-for": "192.0.2.1" };
  assert.equal((await mutate(remote, "POST", "/api/services")).status, 403);
  assert.equal((await call("/api/services/fixture", {method: "DELETE", headers: remote})).status, 403);
  assert.equal((await call("/api/dashboard", {headers: remote})).json().canEditServices, false);
  if (mode === "basic") assert.equal((await call("/api/dashboard")).json().canEditServices, true);
  const serveHeaders = { host: "orbit.tail.ts.net", origin: "https://orbit.tail.ts.net", "sec-fetch-site": "same-origin", "x-forwarded-proto": "https" };
  assert.equal((await mutate(serveHeaders)).status, mode === "tailscale" ? 201 : 403);
  // The only extra gateway change is the Host guard; browser metadata and Basic
  // credentials never substitute for an explicit application bearer key.
  const issued = await call("/api/gateway/clients", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Fixture app" }) });
  assert.equal(issued.status, 201);
  const bearer = { authorization: `Bearer ${issued.json().key}`, origin: "null", "sec-fetch-site": "cross-site" };
  assert.equal((await call("/v1/models")).status, 401);
  assert.equal((await call("/v1/models", { headers: bearer })).status, 200);
  assert.equal((await call("/v1/chat/completions", { method: "POST", headers: bearer, body: "{}" })).status, 400, "gateway metadata is allowed through to body validation without loading a model");
  for (let n = 0; n < 3; n++) {
    const logs = (await call("/api/services/journal-fixture/logs")).json().logs;
    assert.equal(logs.length, 1, "GET journal failures do not append to the log buffer"); assert.match(logs[0].message, /fixture-unavailable/);
  }
  const processFixture = (await call("/api/services/process-fixture/start", { method: "POST" })).json();
  try {
    assert.ok(processFixture.pid > 0);
    const logs = (await call("/api/services/process-fixture/logs")).json().logs;
    assert.equal(logs.find((line) => line.stream === "stderr")?.pid, processFixture.pid, "widget can identify output from the current process");
  } finally {
    await call("/api/services/process-fixture/stop", { method: "POST" });
  }
  for (const action of ["start", "stop", "restart"]) assert.equal((await call(`/api/services/llama-cpp/${action}`)).status, 404, "GET never executes service actions");
  await new Promise((resolve) => setTimeout(resolve, 850)); // Expire the initial service observation cache.
  await writeFile(`${configPath}.running`, "fixture");
  const services = (await call("/api/services")).json().services;
  assert.equal(services.find((service) => service.id === "stack-b").state, "running");
  assert.equal((await call("/api/inference/stacks")).json().activeId, "stack-a", "GET sampling must not select another stack");
  assert.equal((await call("/api/state")).json().activeInferenceServiceId, undefined, "GET sampling must not save another active stack");
  let reconciled = false;
  for (let n = 0; n < 100; n++) {
    if ((await call("/api/state")).json().activeInferenceServiceId === "stack-b") { reconciled = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  assert.ok(reconciled, "independent observer still follows externally started stacks for the UI");
});
