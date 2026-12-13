import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { createDiscovery } from "../agent/discovery.mjs";
import { freeLocalPort } from "../agent/local-setup.mjs";
import { modelGguf } from "./gguf-fixture.mjs";

const local = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost" } };
const program = `#!/usr/bin/env node
if (process.env.ORBIT_CONFIG || process.env.ORBIT_STATE) process.exit(1);
const args=process.argv.slice(2);
if(args.includes('--version'))console.log('version: 1.1.1-dev (build 13171, commit 88405c1af)');
else if(args.includes('--list-devices')) console.log("CUDA0: GPU");
else if(args.includes('--help'))console.log(['--model','--host','--port','--ctx-size','--n-gpu-layers','-t','-tb','-b','-ub','--parallel','--flash-attn'].join('\\n'));
else import('node:http').then(({createServer})=>createServer((req,res)=>{
 if(req.url==='/v1/chat/completions'){
 res.writeHead(200,{'content-type':'text/event-stream'});
 res.end('data: '+JSON.stringify({choices:[{delta:{content:"OK"},finish_reason:"stop"}]})+'\\n\\ndata: [DONE]\\n\\n');
 }else res.end(JSON.stringify({model_path:args[args.indexOf('--model')+1]}))
}).listen(Number(args[args.indexOf('--port')+1]),'127.0.0.1'));
`;
async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "Orbit existing engine ")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const executable = join(home, "llama.cpp/build/bin/llama-server");
  const modelPath = join(home, "my models/a.gguf");
  for (const file of [executable, modelPath]) await mkdir(dirname(file), { recursive: true });
  await writeFile(executable, program, { mode: 0o700 });
  await writeFile(modelPath, modelGguf());
  await mkdir(join(home, "bin"));
  await symlink(executable, join(home, "bin/llama-server"));
  await writeFile(join(home, "orbit.json"), JSON.stringify({ services: [], modelDirectories: [] }));
  return { home, executable, modelPath };
}

test("search only inspects files, deduplicates aliases and rejects stale or untrusted selections", async (t) => {
  const { home, executable } = await fixture(t);
  let probes = 0;
  const config = { services: [], modelDirectories: [] };
  const discover = createDiscovery({
    home,
    mounts: [],
    getConfig: () => config,
    getOwnedPids: () => [],
    busy: () => false,
    run: async (command) => {
      if (command !== "/bin/ps") probes++;
      return { stdout: "" };
    },
  });
  const found = await discover.list(local);
  const items = found.engines.filter((engine) => engine.executable === executable);
  assert.equal(items.length, 1);
  const input = { mode: "stack", id: items[0].id };
  await assert.rejects(discover.connect({ ...local, headers: { host: "remote" } }, input), { status: 403 });
  await assert.rejects(discover.connect(local, { ...input, id: executable }), { status: 409 });
  await assert.rejects(discover.connect(local, { ...input, modelId: "other" }), { status: 409 });
  await writeFile(executable, program + "\n");
  await assert.rejects(discover.connect(local, input), { status: 409 });
  assert.equal(probes, 0);
  await chmod(executable, 0o777);
  assert.ok(!(await discover.list(local)).binaries.includes(executable));
  assert.deepEqual(config.services, []);
});

async function host(home) {
  const child = spawn(process.execPath, [resolve("agent/server.mjs")], {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      ORBIT_HOST: "127.0.0.1",
      ORBIT_PORT: String(await freeLocalPort()),
      ORBIT_CONFIG: join(home, "orbit.json"),
      ORBIT_STATE: join(home, "state.json"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let diagnostic = "";
  child.stderr.on("data", (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-2000);
  });
  const exit = once(child, "exit");
  let base;
  for await (const line of createInterface({ input: child.stdout })) {
    base = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (base) break;
  }
  assert.ok(base, diagnostic);
  const api = async (path, body, method = body ? "POST" : "GET", status) => {
    const response = await fetch(base + "/api/" + path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json();
    if (status) assert.equal(response.status, status, JSON.stringify(result));
    else assert.ok(response.ok, result.error);
    return result;
  };
  return {
    api,
    stop: async () => {
      child.kill();
      await exit;
    },
  };
}
async function ready(read) {
  for (let i = 0; i < 120; i++) {
    const job = await read();
    if (job?.status === "ready") return;
    if (job?.status === "failed") assert.fail(job.error || job.message);
    await wait(100);
  }
  assert.fail("Launch timed out");
}

test("a discovered binary becomes a persistent inference stack and survives model setup, start, stop and removal", { timeout: 30000 }, async (t) => {
  const { home, executable, modelPath } = await fixture(t);
  let server = await host(home);
  try {
    let { api } = server;
    assert.equal((await api("services")).services.length, 0);
    const found = await api("setup/discover", {});
    const id = found.engines.find((e) => e.executable === executable).id;
    const modelId = found.models.find((m) => m.modelPath === modelPath).id;
    const input = { mode: "stack", id, modelId };
    const { serviceId } = await api("setup/connect", input);
    assert.equal((await api("setup/connect", input)).serviceId, serviceId);
    const services = (await api("services")).services;
    assert.equal(services.length, 1);
    assert.equal(services[0].id, serviceId);
    assert.equal(services[0].state, "stopped");
    assert.equal(services[0].activeInference, true);
    assert.equal(services[0].launchable, true);
    assert.equal(services[0].localEngine.backend, "CUDA");
    assert.equal(services[0].localEngine.version, "b13171");
    assert.equal((await api("inference/stacks")).stacks[0].id, serviceId);
    assert.equal((await api("inference/launch-config")).executable, executable);
    assert.equal((await api("inference/launch-config")).modelPath, modelPath);
    await api("setup", { action: "update" }, "POST", 409);
    await api("setup", { action: "repair" }, "POST", 409);
    await server.stop();
    server = await host(home);
    api = server.api;
    assert.equal((await api("setup/discover", {})).engines.find((e) => e.executable === executable).serviceId, serviceId);
    await api("services/" + serviceId + "/start", {});
    await ready(async () => (await api("inference/launches")).jobs[0]);
    await api("services/" + serviceId + "/stop", {});
    await api("setup", { libraryModel: modelPath, context: 2048 });
    await ready(async () => (await api("setup")).job);
    assert.equal((await api("inference/launch-config")).executable, executable);
    assert.equal((await api("inference/launch-config")).context, 2048);
    assert.equal((await api("setup")).existingEngine, true);
    const config = JSON.parse(await readFile(join(home, "orbit.json"), "utf8"));
    const launch = config.services[0].launcher.configPath;
    assert.equal((await stat(launch)).mode & 0o777, 0o600);
    await api("services/" + serviceId, undefined, "DELETE");
    await assert.rejects(stat(launch), { code: "ENOENT" });
    assert.equal((await api("inference/stacks")).stacks.length, 0);
    assert.equal((await api("setup")).installation, "empty");
    assert.equal(await readFile(executable, "utf8"), program);
    assert.deepEqual(await readFile(modelPath), modelGguf());
  } finally {
    await server.stop();
  }
});

test("adding without selecting a model leaves the stack stopped and ready for setup", { timeout: 20000 }, async (t) => {
  const { home, executable, modelPath } = await fixture(t);
  const { api, stop } = await host(home);
  try {
    const found = await api("setup/discover", {});
    const id = found.engines.find((e) => e.executable === executable).id;
    const { serviceId } = await api("setup/connect", { mode: "stack", id });
    assert.equal((await api("services")).services[0].needsModel, true);
    await api("services/" + serviceId + "/start", {}, "POST", 409);
    const modelId = found.models.find((m) => m.modelPath === modelPath).id;
    await api("setup/connect", { mode: "manage", id: modelId });
    await ready(async () => (await api("setup")).job);
    assert.equal((await api("inference/launch-config")).executable, executable);
    assert.equal((await api("inference/launch-config")).modelPath, modelPath);
    assert.equal((await api("services")).services[0].needsModel, false);
  } finally {
    await stop();
  }
});

test("two installations keep their own launcher, selection and chat endpoint when either is edited or removed", { timeout: 30000 }, async (t) => {
  const { home, executable, modelPath } = await fixture(t);
  const other = join(home, ".local/bin/llama-server");
  await mkdir(dirname(other), { recursive: true });
  await writeFile(other, program, { mode: 0o700 });
  await chmod(other, 0o775);
  const { api, stop } = await host(home);
  try {
    const found = await api("setup/discover", {});
    const add = async (path) =>
      (
        await api("setup/connect", {
          mode: "stack",
          id: found.engines.find((engine) => engine.executable === path).id,
          modelId: found.models.find((m) => m.modelPath === modelPath).id,
        })
      ).serviceId;
    const one = await add(executable);
    const two = await add(other);
    const { stacks, activeId } = await api("inference/stacks");
    assert.equal(activeId, one);
    assert.equal(stacks.length, 2);
    assert.notEqual(stacks[0].group, stacks[1].group);
    assert.notEqual(stacks[0].port, stacks[1].port);
    await api("setup", { libraryModel: modelPath, context: 2048 });
    await ready(async () => (await api("setup")).job);
    assert.equal((await api("inference/stacks")).activeId, one);
    await chmod(other, 0o600);
    await api("services/" + two + "/start", {}, "POST", 400);
    assert.equal((await api("inference/stacks")).activeId, one);
    await chmod(other, 0o775);
    await api("inference/active", { serviceId: two });
    assert.equal((await api("inference/launch-config")).executable, other);
    await api("services/" + one, undefined, "DELETE");
    const config = JSON.parse(await readFile(join(home, "orbit.json"), "utf8"));
    assert.equal(config.inference.chatUrl, `http://127.0.0.1:${stacks[1].port}/v1/chat/completions`);
    assert.equal((await api("inference/stacks")).activeId, two);
    await api("services/" + two, undefined, "DELETE");
    assert.equal((await api("inference/stacks")).activeId, null);
  } finally {
    await stop();
  }
});
