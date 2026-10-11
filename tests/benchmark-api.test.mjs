import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

const projectRoot = resolve(new URL("..", import.meta.url).pathname);

function listen(server) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (error) => {
      server.off("listening", onListening);
      rejectListen(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolveListen(server.address().port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(0, "127.0.0.1");
  });
}

function closeServer(server) {
  if (!server) return Promise.resolve();
  return new Promise((resolveClose) => {
    server.close(() => resolveClose());
    server.closeAllConnections?.();
  });
}

async function reservePort() {
  const reservation = createServer();
  const port = await listen(reservation);
  await closeServer(reservation);
  return port;
}

function jsonResponse(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function requestJson(base, pathname, init = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...init,
    headers: { "content-type": "application/json", connection: "close", ...(init.headers ?? {}) },
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

function authHeaders(identity) {
  return { "tailscale-user-login": identity };
}

async function stopProcess(child) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  child.kill("SIGTERM");
  await Promise.race([exited, delay(500)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

async function waitForBackend(child, base) {
  const output = [];
  child.stdout.on("data", (chunk) => output.push(String(chunk)));
  child.stderr.on("data", (chunk) => output.push(String(chunk)));
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Orbit backend exited during startup: ${output.join("")}`);
    try {
      const response = await fetch(`${base}/api/health`, { headers: { connection: "close" } });
      if (response.ok) return;
    } catch {
      // The child may still be binding its listener.
    }
    await delay(25);
  }
  throw new Error(`Orbit backend did not become ready: ${output.join("")}`);
}

async function waitForRun(base, headers, predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { response, body } = await requestJson(base, "/api/state", { headers });
    assert.equal(response.status, 200);
    const run = body.benchmarkRuns?.[0];
    if (run && predicate(run)) return run;
    await delay(40);
  }
  throw new Error("Timed out waiting for benchmark state");
}

async function waitUntil(predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  throw new Error("Timed out waiting for integration condition");
}

test("benchmark HTTP API enforces auth and persists/cancels an active run", async () => {
  const directory = await mkdtemp(join(os.tmpdir(), "orbit-benchmark-api-"));
  const statePath = join(directory, "state.json");
  const configPath = join(directory, "config.json");
  const modelDirectory = join(directory, "models");
  await mkdir(modelDirectory);
  await writeFile(join(directory, "same-name.gguf"), "GGUF-test-root");
  await writeFile(join(modelDirectory, "same-name.gguf"), "GGUF-test-child");
  await writeFile(statePath, `${JSON.stringify({
    version: 3,
    presets: [],
    experiments: [],
    benchmarkSuites: [],
    benchmarkRuns: [],
  })}\n`);

  let releaseGeneration;
  const generationGate = new Promise((resolveGeneration) => { releaseGeneration = resolveGeneration; });
  let completionRequests = 0;
  const mock = createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/health") return jsonResponse(response, 200, { ok: true });
    if (request.method === "GET" && url.pathname === "/props") {
      return jsonResponse(response, 200, {
        model_alias: "Mock Qwen 7B",
        model_path: "/models/mock-qwen.gguf",
        model_ftype: "Q4_K_M",
        total_slots: 1,
        default_generation_settings: { n_ctx: 4096 },
      });
    }
    if (request.method === "GET" && url.pathname === "/slots") return jsonResponse(response, 200, []);
    if (request.method === "GET" && url.pathname === "/metrics") {
      response.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
      response.end("llamacpp:predicted_tokens_seconds 42\nllamacpp:requests_processing 1\n");
      return;
    }
    if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
      completionRequests += 1;
      request.resume();
      let aborted = false;
      request.once("aborted", () => { aborted = true; });
      await generationGate;
      if (aborted || response.destroyed || response.writableEnded) return;
      return jsonResponse(response, 200, {
        choices: [{ message: { content: "A" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      });
    }
    return jsonResponse(response, 404, { error: "Mock endpoint not found" });
  });

  let backend;
  try {
    const mockPort = await listen(mock);
    const mockBase = `http://127.0.0.1:${mockPort}`;
    await writeFile(configPath, `${JSON.stringify({
      uiTarget: "http://127.0.0.1:9",
      modelDirectories: [directory, modelDirectory],
      recording: { telemetry: true, capturePrompts: true, captureBackend: true },
      inference: { chatUrl: `${mockBase}/v1/chat/completions`, timeoutMs: 10_000 },
      services: [{
        id: "llama-cpp",
        name: "Mock llama.cpp",
        type: "Inference",
        managed: false,
        port: mockPort,
        // The suite starts many processes concurrently; a short loopback
        // deadline can mark this healthy mock unavailable before assertions.
        health: { url: `${mockBase}/health`, timeoutMs: 5_000 },
      }],
    })}\n`);

    const backendPort = await reservePort();
    const backendBase = `http://127.0.0.1:${backendPort}`;
    backend = spawn(process.execPath, [join(projectRoot, "agent/server.mjs")], {
      cwd: projectRoot,
      env: {
        ...process.env,
        ORBIT_CONFIG: configPath,
        ORBIT_STATE: statePath,
        ORBIT_HOST: "127.0.0.1",
        ORBIT_PORT: String(backendPort),
        ORBIT_REQUIRE_TAILSCALE_IDENTITY: "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForBackend(backend, backendBase);

    const unauthenticated = await requestJson(backendBase, "/api/dashboard");
    assert.equal(unauthenticated.response.status, 401);
    assert.equal(unauthenticated.body.error, "Orbit authentication is required");

    const aliceHeaders = authHeaders("alice@example.test");
    const bobHeaders = authHeaders("bob@example.test");
    const scanned = await requestJson(backendBase, "/api/models", { headers: aliceHeaders });
    assert.equal(scanned.response.status, 200);
    assert.equal(scanned.body.models.length, 2, "overlapping roots must not duplicate files, while equal filenames at different paths remain distinct");
    assert.equal(new Set(scanned.body.models.map((model) => model.id)).size, 2);
    const aliceDashboard = await requestJson(backendBase, "/api/dashboard", { headers: aliceHeaders });
    const bobDashboard = await requestJson(backendBase, "/api/dashboard", { headers: bobHeaders });
    assert.equal(aliceDashboard.response.status, 200);
    assert.equal(bobDashboard.response.status, 200);
    assert.equal(aliceDashboard.body.system.identity, "alice@example.test");
    assert.equal(bobDashboard.body.system.identity, "bob@example.test");
    assert.equal(aliceDashboard.body.system.sampledAt, bobDashboard.body.system.sampledAt);
    assert.equal(aliceDashboard.body.runtime.model.alias, "Mock Qwen 7B");
    assert.equal(bobDashboard.body.runtime.model.alias, "Mock Qwen 7B");

    const recording = { telemetry: false, capturePrompts: false, captureBackend: false };
    const patchedRecording = await requestJson(backendBase, "/api/config/recording", {
      method: "PATCH",
      headers: aliceHeaders,
      body: JSON.stringify(recording),
    });
    assert.equal(patchedRecording.response.status, 200);
    assert.deepEqual(patchedRecording.body, recording);
    const loadedRecording = await requestJson(backendBase, "/api/config/recording", { headers: bobHeaders });
    assert.deepEqual(loadedRecording.body, recording);
    assert.deepEqual(JSON.parse(await readFile(configPath, "utf8")).recording, recording);
    const emptyShootouts = await requestJson(backendBase, "/api/shootouts", { headers: aliceHeaders });
    assert.equal(emptyShootouts.response.status, 200);
    assert.deepEqual(emptyShootouts.body, { active: null, jobs: [] });
    const invalidShootout = await requestJson(backendBase, "/api/shootouts", { method: "POST", headers: aliceHeaders, body: JSON.stringify({ suiteId: "suite", models: ["/models/one.gguf"] }) });
    assert.equal(invalidShootout.response.status, 400);
    const unrecordedShootout = await requestJson(backendBase, "/api/shootouts", { method: "POST", headers: aliceHeaders, body: JSON.stringify({ suiteId: "suite", models: ["/models/one.gguf", "/models/two.gguf"] }) });
    assert.equal(unrecordedShootout.response.status, 409);
    assert.match(unrecordedShootout.body.error, /Enable prompt and backend recording/);

    const missing = await requestJson(backendBase, "/api/benchmarks/start", {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({ suiteId: "does-not-exist" }),
    });
    assert.equal(missing.response.status, 404);
    assert.match(missing.body.error, /No benchmark suite is available/);

    const suitePayload = {
      name: "Slow integration suite",
      description: "A suite used by the HTTP regression test",
      generation: { maxTokens: 4096, reasoning: "off" },
      tests: [
        { id: "slow-one", category: "Integration", prompt: "Choose A for the first question.", scoring: { type: "choice", answer: "A" } },
        { id: "slow-two", category: "Integration", prompt: "Choose A for the second question.", scoring: { type: "choice", answer: "A" } },
      ],
    };
    const createdSuite = await requestJson(backendBase, "/api/benchmark-suites", {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify(suitePayload),
    });
    assert.equal(createdSuite.response.status, 201);
    assert.equal(createdSuite.body.tests.length, 2);
    const stateAfterSuite = await requestJson(backendBase, "/api/state", { headers: bobHeaders });
    assert.equal(stateAfterSuite.response.status, 200);
    assert.ok(stateAfterSuite.body.benchmarkSuites.some((suite) => suite.id === createdSuite.body.id));

    const startPromise = requestJson(backendBase, "/api/benchmarks/start", {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({ suiteId: createdSuite.body.id }),
    });
    const started = await startPromise;
    assert.equal(started.response.status, 202);
    assert.equal(typeof started.body.id, "string");
    await waitUntil(() => completionRequests === 1);
    assert.equal(completionRequests, 1);

    const savedWhileRunning = await waitForRun(backendBase, bobHeaders, (run) => run.id === started.body.id && run.status === "running");
    assert.equal(savedWhileRunning.results.length, 0);
    const active = await requestJson(backendBase, "/api/benchmarks/active", { headers: bobHeaders });
    assert.equal(active.response.status, 200);
    assert.deepEqual(active.body, { id: started.body.id, suiteId: createdSuite.body.id });
    const tray = await requestJson(backendBase, "/api/jobs", { headers: bobHeaders });
    assert.equal(tray.response.status, 200);
    assert.deepEqual(tray.body.jobs.map(({ id, kind, progress, cancel }) => ({ id, kind, progress, cancel })), [{ id: `benchmark:${started.body.id}`, kind: "benchmark", progress: { done: 0, total: 2, unit: "answers" }, cancel: `/api/benchmarks/${started.body.id}/cancel` }]);

    const secondStart = await requestJson(backendBase, "/api/benchmarks/start", {
      method: "POST",
      headers: bobHeaders,
      body: JSON.stringify({ suiteId: createdSuite.body.id }),
    });
    assert.equal(secondStart.response.status, 409);
    assert.match(secondStart.body.error, /already running/);

    const cancelled = await requestJson(backendBase, `/api/benchmarks/${encodeURIComponent(started.body.id)}/cancel`, {
      method: "POST",
      headers: aliceHeaders,
    });
    assert.equal(cancelled.response.status, 200);
    assert.deepEqual(cancelled.body, { ok: true });
    const savedCancelled = await waitForRun(backendBase, bobHeaders, (run) => run.id === started.body.id && run.status === "cancelled");
    assert.equal(savedCancelled.results.length, 0);
    const noLongerActive = await requestJson(backendBase, "/api/benchmarks/active", { headers: aliceHeaders });
    assert.equal(noLongerActive.response.status, 200);
    assert.equal(noLongerActive.body, null);
    assert.deepEqual((await requestJson(backendBase, "/api/jobs", { headers: aliceHeaders })).body.jobs, []);
    const workspace = await requestJson(backendBase, "/api/benchmarks/workspace", { headers: aliceHeaders });
    assert.equal(workspace.response.status, 200);
    assert.equal(workspace.body.benchmarkRuns[0].id, started.body.id);
    assert.equal(workspace.body.benchmarkRuns[0].resultCount, 0);
    assert.deepEqual(workspace.body.benchmarkRuns[0].results, []);
    const details = await requestJson(backendBase, `/api/benchmarks/runs/${started.body.id}`, { headers: aliceHeaders });
    assert.equal(details.response.status, 200);
    assert.equal(details.body.status, "cancelled");
    assert.deepEqual(details.body.recording, recording);
    const exported = await requestJson(backendBase, "/api/settings/backup", { headers: aliceHeaders });
    assert.equal(exported.response.status, 200);
    assert.equal(exported.body.backup.format, "orbit-settings");
    assert.equal(exported.body.backup.benchmarkRuns, undefined);
    const backup = exported.body.backup;
    const previewRestore = () => requestJson(backendBase, "/api/settings/restore-preview", { method: "POST", headers: aliceHeaders, body: JSON.stringify(backup) });
    const preview = await previewRestore();
    assert.equal(preview.response.status, 200);
    await requestJson(backendBase, "/api/presets", { method: "POST", headers: aliceHeaders, body: JSON.stringify({ name: "Temporary", modelPath: "/models/a.gguf", settings: { context: 4096 } }) });
    const stale = await requestJson(backendBase, "/api/settings/restore", { method: "POST", headers: aliceHeaders, body: JSON.stringify({ token: preview.body.token }) });
    assert.equal(stale.response.status, 409);
    const fresh = await previewRestore();
    const restored = await requestJson(backendBase, "/api/settings/restore", { method: "POST", headers: aliceHeaders, body: JSON.stringify({ token: fresh.body.token }) });
    assert.equal(restored.response.status, 200);
    const restoredState = await requestJson(backendBase, "/api/state", { headers: aliceHeaders });
    assert.deepEqual(restoredState.body.presets, backup.presets);
    assert.ok(restoredState.body.benchmarkRuns.some((run) => run.id === started.body.id));
    const replay = await requestJson(backendBase, "/api/settings/restore", { method: "POST", headers: aliceHeaders, body: JSON.stringify({ token: fresh.body.token }) });
    assert.equal(replay.response.status, 409);
  } finally {
    releaseGeneration?.();
    await closeServer(mock);
    await stopProcess(backend);
  }
});
