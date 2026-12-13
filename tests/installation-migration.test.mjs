import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { exportBackup } from "../agent/config-backup.mjs";
import { createDiscovery, serverProcesses } from "../agent/discovery.mjs";
import { createMigration, readManifest } from "../agent/migration.mjs";
import { freeLocalPort } from "../agent/local-setup.mjs";
import { starterModels } from "../agent/starter-models.mjs";
import { modelGguf } from "./gguf-fixture.mjs";

const local = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost" } };
const starter = starterModels()[0];
const manifest = {
  schema: 1,
  version: "b777",
  library: "/previous/library",
  catalog: [starter.id],
  activeId: starter.id,
  files: [{ name: starter.filename, sizeBytes: starter.sizeBytes }],
  selected: 0,
  settings: { threads: 3, context: 2048 },
};
const settings = () => exportBackup({ modelDirectories: [manifest.library] }, { presets: [], benchmarkSuites: [] }).backup;
async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "Orbit migration ")));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test("manifest accepts only known releases and portable fields, never replay commands or credentials", () => {
  const read = readManifest({
    ...manifest,
    settings: { ...manifest.settings, executable: "/old/program", extraArgs: ["--api-key", "PRIVATE"], host: "0.0.0.0" },
  });
  assert.deepEqual(read.settings, manifest.settings);
  for (const bad of [
    { version: "../../x" },
    { files: [null] },
    { catalog: ["unknown"] },
    { settings: { threads: -1 } },
    { selected: 11 },
    { files: [{ name: "../one.gguf", sizeBytes: 12 }] },
  ]) {
    assert.throws(() => readManifest({ ...manifest, ...bad }), { status: 400 });
  }
});

test("restoring maps starter paths to this host, preserves unresolved names, and excludes external engines", async (t) => {
  const directory = await fixture(t);
  const target = join(directory, "models");
  await mkdir(target);
  const config = { modelDirectories: [], services: [] };
  const item = { path: join(target, starter.filename), filename: starter.filename, sizeBytes: starter.sizeBytes };
  const migration = createMigration({
    directory,
    getConfig: () => config,
    scanModels: async (roots) => {
      assert.deepEqual(roots, [target]);
      return { models: [item, { path: join(target, "ambiguous.gguf"), filename: "ambiguous.gguf", sizeBytes: 1 }] };
    },
    begin: async (input) => input,
  });
  const backup = settings();
  backup.presets = [{ modelPath: join(manifest.library, starter.filename) }, { modelPath: "/two/ambiguous.gguf" }];
  const warnings = [];
  const plan = await migration.plan(
    local,
    { ...manifest, files: [...manifest.files, { name: "ambiguous.gguf", sizeBytes: 1 }, { name: "ambiguous.gguf", sizeBytes: 2 }] },
    backup,
    warnings,
  );
  assert.equal(backup.presets[0].modelPath, item.path);
  assert.equal(backup.presets[1].modelPath, "/two/ambiguous.gguf");
  assert.equal(plan.summary.downloadBytes, 0);
  assert.equal((await migration.rebuild(plan, true)).settings, undefined);
  assert.equal((await migration.rebuild(plan, false)).settings.threads, 3);
  config.inference = { chatUrl: "http://localhost:3001" };
  assert.equal((await migration.plan(local, manifest, settings(), [])).summary.canRebuild, false);
});

test("discovery filters owned and foreign processes, redacts flags and only monitors an identified server", async (t) => {
  const home = await fixture(t);
  const uid = process.getuid();
  const ps = `${uid} 4 /opt/bin/llama-server\n${uid} 5 llama-server\n${uid + 1} 6 /opt/llama-server\n${uid} 7 /other`;
  assert.deepEqual(serverProcesses(ps, uid, [5]), [4]);
  let config = { services: [], modelDirectories: [] };
  const discovery = createDiscovery({
    home,
    getConfig: () => config,
    persistConfig: async (value) => {
      config = value;
    },
    getOwnedPids: () => [5],
    busy: () => false,
    run: async (_, args) => ({ stdout: args.includes("-p") ? "llama-server --port 4545 --api-key PRIVATE" : ps }),
    fetchImpl: async (url) => {
      assert.equal(url, "http://127.0.0.1:4545/props");
      return Response.json({ model_alias: "my-model" });
    },
  });
  await assert.rejects(discovery.list({ ...local, headers: { host: "remote" } }), { status: 403 });
  const { servers } = await discovery.list(local);
  assert.equal(servers.length, 1);
  assert.ok(!JSON.stringify(servers).includes("PRIVATE"));
  await assert.rejects(discovery.connect(local, { mode: "monitor", id: "wrong" }), { status: 409 });
  await discovery.connect(local, { mode: "monitor", id: servers[0].id });
  assert.equal(config.services[0].managed, false);
  assert.equal(config.services[0].launch, undefined);
  assert.ok(!JSON.stringify(config).includes("PRIVATE"));
});

test("a real restore POST can hand off to setup under the maintenance gate, relaunch and verify the imported file", { timeout: 30000 }, async (t) => {
  const home = await fixture(t);
  const library = join(home, "models");
  const directory = join(home, "local-ai", "engines");
  const folder = `${process.platform}-${process.arch}-b777-abc123`;
  await mkdir(join(directory, folder), { recursive: true });
  await mkdir(library);
  const model = modelGguf();
  await writeFile(join(library, "test.gguf"), model);
  await writeFile(join(directory, "managed-engine.json"), JSON.stringify({ currentVersion: "b777", builds: { b777: { folder, backend: "CPU" } } }));
  await writeFile(
    join(directory, folder, "llama-server"),
    `#!/usr/bin/env node
const args=process.argv.slice(2);
if(args.includes('--version'))console.log('build 777');
else if(args.includes('--help'))console.log(['--model','--host','--port','--ctx-size','--n-gpu-layers','-t','-tb','-b','-ub','--parallel','--flash-attn'].join('\\n'));
else import('node:http').then(({createServer})=>createServer((req,res)=>{
 if(req.url==='/v1/chat/completions'){
 res.writeHead(200,{'content-type':'text/event-stream'});
 res.end('data: '+JSON.stringify({choices:[{delta:{content:"OK"},finish_reason:"stop"}]})+'\\n\\ndata: [DONE]\\n\\n');
 }else res.end(JSON.stringify({model_path:args[args.indexOf('--model')+1]}))
}).listen(Number(args[args.indexOf('--port')+1]),'127.0.0.1'));
`,
    { mode: 0o700 },
  );
  const config = join(home, "orbit.json");
  await writeFile(config, JSON.stringify({ services: [], modelDirectories: [] }));
  const backend = spawn(process.execPath, [resolve("agent/server.mjs")], {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      ORBIT_HOST: "127.0.0.1",
      ORBIT_PORT: String(await freeLocalPort()),
      ORBIT_CONFIG: config,
      ORBIT_STATE: join(home, "state.json"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exit = once(backend, "exit");
  t.after(async () => {
    backend.kill();
    await exit;
  });
  let base;
  for await (const line of createInterface({ input: backend.stdout })) {
    base = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (base) break;
  }
  assert.ok(base);
  const api = async (path, body) => {
    const res = await fetch(
      base + "/api/" + path,
      body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {},
    );
    const result = await res.json();
    assert.ok(res.ok, result.error);
    return result;
  };
  const backup = {
    ...settings(),
    modelDirectories: [library],
    installation: { ...manifest, catalog: [], activeId: null, files: [{ name: "test.gguf", sizeBytes: model.length }] },
  };
  const preview = await api("settings/restore-preview", backup);
  assert.ok(preview.installation.canRebuild);
  const { jobId } = await api("settings/restore", { token: preview.token, rebuild: true, automatic: false });
  assert.ok(jobId);
  let result;
  for (let i = 0; i < 100; i++) {
    result = await api("setup");
    if (result.job.status !== "running") break;
    await wait(100);
  }
  assert.equal(result.job.status, "ready", result.job.message);
  assert.equal(result.job.id, jobId);
  const launch = await api("inference/launch-config");
  assert.equal(launch.modelPath, join(library, "test.gguf"));
  assert.equal(launch.threads, 3);
});
