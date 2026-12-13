import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createLocalSetup, freeLocalPort, verifyLocalChat } from "../agent/local-setup.mjs";
import { starterModels } from "../agent/starter-models.mjs";

const model = starterModels()[0];
const request = { modelId: model.id };

async function harness(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "orbit-setup-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const state = {
    config: { services: [], modelDirectories: [] },
    downloadJobs: [],
    starts: [],
    restored: [],
    version: "b100",
    running: null,
    verify: async () => {},
  };
  const currentService = () => state.config.services[0];
  const setup = createLocalSetup({
    directory,
    systemSample: async () => ({ cpu: { model: "test", cores: 8 }, memory: { totalBytes: 16 * 1024 ** 3 } }),
    currentService,
    getConfig: () => state.config,
    persistConfig: async (config) => {
      state.config = config;
    },
    launchState: async () => ({ value: JSON.parse(await readFile(currentService().launcher.configPath, "utf8")) }),
    store: { load: async () => state },
    downloads: {
      add: async ({ root, filename, sha256 }) => {
        assert.equal(sha256, model.sha256);
        await writeFile(join(root, filename), "GGUF", { flag: "wx" });
        const job = { id: "test-download", status: "completed", checksumVerified: true };
        state.downloadJobs.push(job);
        return job;
      },
      resume: async (id) => {
        const job = state.downloadJobs.find((entry) => entry.id === id);
        await writeFile(join(job.root, job.filename), "GGUF");
        Object.assign(job, { status: "completed", checksumVerified: true });
      },
    },
    busy: () => false,
    install: async ({ version = state.version }) => ({
      version,
      backend: "Metal",
      executable: join(directory, version, "llama-server"),
      workingDirectory: directory,
    }),
    preflight: async () => {},
    writeLaunch: (path, value) => writeFile(path, JSON.stringify(value)),
    start: async (service, launch) => {
      state.starts.push(launch);
      state.running = service;
    },
    alive: (service) => service === state.running,
    stop: async () => {
      state.running = null;
    },
    restore: async (service) => {
      state.running = service;
      state.restored.push(service);
    },
    remember: async () => {},
    verify: (args) => state.verify(args),
  });
  async function finish() {
    for (let i = 0; i < 500 && setup.busy(); i++) await delay(10);
    assert.equal(setup.busy(), false);
    return (await setup.status()).job;
  }
  return { setup, finish, state, directory, currentService };
}

test("first setup retries with conservative settings and publishes only after a reply", async (t) => {
  const { setup, state, finish, currentService } = await harness(t);
  state.verify = async ({ launch, alive }) => {
    assert.equal(currentService(), undefined);
    assert.ok(alive());
    if (launch.gpuLayers !== 0) throw new Error("out of memory");
  };
  await setup.begin(request);
  assert.equal((await finish()).status, "ready");
  assert.deepEqual(
    state.starts.map((s) => s.gpuLayers),
    [-1, 0],
  );
  assert.equal(currentService().localEngine.version, "b100");
  assert.equal(state.config.inference.chatUrl, `http://127.0.0.1:${currentService().port}/v1/chat/completions`);
  assert.equal(JSON.parse(await readFile(currentService().launcher.configPath)).context, 1024);
});

test("cancel during verification and conflicting requests leave no new service", async (t) => {
  const { setup, state, finish, currentService } = await harness(t);
  const started = Promise.withResolvers();
  state.verify = async ({ signal }) => {
    started.resolve();
    await delay(10000, null, { signal });
  };
  await setup.begin(request);
  await started.promise;
  await assert.rejects(setup.begin(request), /current model task/);
  setup.cancel();
  assert.equal((await finish()).status, "cancelled");
  assert.equal(currentService(), undefined);
  assert.equal(state.running, null);
  assert.equal(state.starts.length, 1);
});

test("failed update restores the working service, successful upgrade can roll back offline", async (t) => {
  const { setup, state, finish, currentService } = await harness(t);
  await setup.begin(request);
  assert.equal((await finish()).status, "ready");
  const original = currentService();
  await setup.begin({ action: "update" });
  assert.match((await finish()).message, /up to date/);
  assert.equal(state.starts.length, 1);
  state.version = "b101";
  state.verify = async () => {
    throw new Error("bad upgrade");
  };
  await setup.begin({ action: "update" });
  assert.equal((await finish()).status, "failed");
  assert.equal(currentService(), original);
  assert.deepEqual(state.restored, [original]);
  assert.equal(state.running, original);
  state.verify = async () => {};
  await setup.begin({ action: "update" });
  assert.equal((await finish()).status, "ready");
  assert.equal(currentService().localEngine.version, "b101");
  assert.equal(currentService().localEngine.previousVersion, "b100");
  await setup.begin({ action: "rollback" });
  assert.equal((await finish()).status, "ready");
  assert.equal(currentService().localEngine.version, "b100");
  assert.equal(state.starts.at(-1).executable, state.starts[0].executable);
  assert.equal(state.downloadJobs.length, 1);
});

test("setup preserves unexpected files and resumes a matching interrupted download", async (t) => {
  const { setup, state, finish, directory } = await harness(t);
  const root = join(directory, "models");
  await mkdir(root);
  await writeFile(join(root, model.filename), "unexpected bytes");
  state.downloadJobs.push({ root, filename: model.filename, url: model.url, expectedSha256: model.sha256, id: "prior", status: "interrupted" });
  await setup.begin(request);
  assert.equal((await finish()).status, "ready");
  const backup = (await readdir(root)).find((name) => name.endsWith(".bak"));
  assert.equal(await readFile(join(root, backup), "utf8"), "unexpected bytes");
  assert.equal(state.downloadJobs.length, 1);
  assert.equal(state.downloadJobs[0].status, "completed");
});

test("only catalog IDs are accepted and existing services and endpoints are preserved", async (t) => {
  const { setup, state } = await harness(t);
  await assert.rejects(setup.begin({ modelId: "/other.gguf" }), /Choose a model/);
  await assert.rejects(setup.begin({ action: "rollback" }), /available engine action/);
  for (const config of [{ services: [{ id: "llama-cpp" }] }, { services: [], inference: { chatUrl: "http://localhost:5000" } }]) {
    state.config = config;
    assert.equal((await setup.status()).eligible, false);
    await assert.rejects(setup.begin(request), /external engine/);
    assert.equal(state.config, config);
  }
  assert.equal(state.starts.length, 0);
});

test("verification checks the model path, a finished stream and actual text", async (t) => {
  let path = "/different";
  let text = "";
  let done = true;
  const server = createServer((req, res) => {
    if (req.url === "/props") return res.end(JSON.stringify({ model_path: path }));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write("data: " + JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }) + "\n\n");
    res.end(done ? "data: [DONE]\n\n" : "");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const port = server.address().port;
  assert.notEqual(await freeLocalPort(port), port);
  const check = () =>
    verifyLocalChat({
      service: { health: { url: `http://127.0.0.1:${port}/health` } },
      launch: { modelPath: "/right" },
      alive: () => true,
      signal: AbortSignal.timeout(3000),
    });
  await assert.rejects(check(), /different model/);
  path = "/right";
  await assert.rejects(check(), /chat reply|empty|no text/);
  text = "OK";
  done = false;
  await assert.rejects(check(), /final completion marker/);
  done = true;
  await check();
});

test("repair recovers missing managed launch fields and an occupied port while retaining customizations", async (t) => {
  const { setup, state, finish, currentService } = await harness(t);
  await setup.begin(request);
  assert.equal((await finish()).status, "ready");
  const old = currentService();
  const conflict = createServer();
  conflict.listen(old.port, "127.0.0.1");
  await once(conflict, "listening");
  t.after(() => conflict.close());
  old.name = "My custom label";
  old.launcher = {};
  delete old.health;
  state.running = null;
  assert.equal((await setup.status()).installation, "incomplete");
  await setup.begin({ action: "repair" });
  assert.equal((await finish()).status, "ready");
  const next = currentService();
  assert.equal(next.name, old.name);
  assert.ok(next.launcher.configPath);
  assert.notEqual(next.port, old.port);
  assert.equal(next.health.url, `http://127.0.0.1:${next.port}/health`);
  assert.equal(state.config.inference.chatUrl, `http://127.0.0.1:${next.port}/v1/chat/completions`);
  assert.equal(state.starts.at(-1).modelPath, state.starts[0].modelPath);
});

test("local files bypass catalog downloads and restore trusted settings without taking over filenames", async (t) => {
  const { setup, state, finish, currentService, directory } = await harness(t);
  await mkdir(join(directory, "models"));
  const localModelPath = join(directory, "models", model.filename);
  await writeFile(localModelPath, "GGUF");
  await setup.begin({ action: "install", localModelPath, settings: { threads: 2, context: 2048 }, version: "b112" });
  assert.equal((await finish()).status, "ready");
  assert.equal(currentService().localEngine.version, "b112");
  assert.equal(currentService().localEngine.modelId, null);
  assert.equal(state.starts[0].modelPath, localModelPath);
  assert.equal(state.starts[0].context, 2048);
  assert.equal(state.downloadJobs.length, 0);
  assert.equal((await setup.status()).models.length, starterModels().length);
  await setup.begin({ action: "repair" });
  assert.equal((await finish()).status, "ready");
  assert.equal(state.downloadJobs.length, 0);
});

test("setup keeps the CPU choice when switching models and remembers custom context and cache", async (t) => {
  const { setup, state, finish, currentService } = await harness(t);
  await setup.begin({ ...request, usage: "dedicated" });
  assert.equal((await finish()).status, "ready");
  assert.equal(state.starts.at(-1).threads, 8);
  assert.equal((await setup.status()).usage, "dedicated");
  await setup.begin({ ...request, context: 6144, cache: "f16" });
  assert.equal((await finish()).status, "ready");
  const latest = state.starts.at(-1);
  assert.equal(latest.context, 6144);
  assert.equal(latest.threads, 8);
  assert.equal(currentService().localEngine.customContext, 6144);
  assert.equal(currentService().localEngine.cache, "f16");
  await setup.begin({ ...request, preference: "balanced", usage: "shared", cache: "q8_0" });
  assert.equal((await finish()).status, "ready");
  assert.equal(state.starts.at(-1).threads, 4);
  assert.equal(currentService().localEngine.customContext, undefined);
  assert.equal(state.starts.at(-1).context, 4096);
  assert.equal(currentService().localEngine.cache, "q8_0");
});

test("an offline library drive is named without attempting to reinstall the engine or download the model", async (t) => {
  const { setup, state, finish, currentService, directory } = await harness(t);
  const localModelPath = join(directory, "custom.gguf");
  await writeFile(localModelPath, "GGUF");
  await setup.begin({ localModelPath });
  assert.equal((await finish()).status, "ready");
  const configPath = currentService().launcher.configPath;
  const launch = JSON.parse(await readFile(configPath));
  await mkdir(join(directory, "b100"));
  await writeFile(launch.executable, "engine");
  for (const root of ["/run/media/user", "/media/user", "/Volumes", "/mnt"]) {
    const modelPath = join(root, "Orbit Offline Test Drive", "weights", "example.gguf");
    await writeFile(configPath, JSON.stringify({ ...launch, modelPath }));
    const status = await setup.status();
    assert.equal(status.installation, "incomplete");
    assert.equal(status.modelProblem.repairable, false);
    assert.deepEqual(status.issues, [status.modelProblem.message]);
    assert.match(status.modelProblem.message, /example\.gguf.*Orbit Offline Test Drive/);
    assert.doesNotMatch(status.modelProblem.message, /download|\/media/i);
  }
  for (const action of ["repair", "update"]) {
    await setup.begin({ action });
    const job = await finish();
    assert.equal(job.status, "failed");
    assert.ok(job.modelUnavailable);
    assert.match(job.message, /Offline Test Drive/);
  }
  assert.equal(state.downloadJobs.length, 0);
  assert.equal(state.starts.length, 1);
  assert.equal(state.running, currentService());
  await writeFile(configPath, JSON.stringify(launch));
  assert.equal((await setup.status()).installation, "valid");
  await rm(localModelPath);
  const missing = await setup.status();
  assert.match(missing.modelProblem.message, /custom\.gguf.*saved folder/);
  await writeFile(localModelPath, "GGUF");
  assert.equal((await setup.status()).modelProblem, undefined);
});

test("repair still restores missing starter downloads", async (t) => {
  const { setup, state, finish, currentService } = await harness(t);
  await setup.begin(request);
  assert.equal((await finish()).status, "ready");
  await rm(currentService().localEngine.modelPath);
  assert.equal((await setup.status()).modelProblem.repairable, true);
  await setup.begin({ action: "repair" });
  assert.equal((await finish()).status, "ready");
  assert.equal(state.downloadJobs.length, 2);
  assert.equal((await setup.status()).modelProblem, undefined);
});
