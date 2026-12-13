import test from "node:test";
import assert from "node:assert/strict";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  initializeSetup,
  launchMetadataFromArgs,
  projectRoot,
  renderUnits,
  setupOptions,
  systemdQuote,
} from "../scripts/setup-config.mjs";
import { parseSetupArgs, runSetup } from "../scripts/setup.mjs";
import { validateLaunchConfig } from "../scripts/launch-llama.mjs";
import { adoptionOptions, declaredPort } from "../scripts/adopt-llama.mjs";
import { devOptions, localDevProfile } from "../scripts/dev-local.mjs";

const run = promisify(execFile);

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "orbit setup "));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "checkout with spaces $price%25 & quote'");
  await mkdir(root);
  await copyFile(join(projectRoot, "orbit.config.example.json"), join(root, "orbit.config.example.json"));
  await cp(join(projectRoot, "deploy/systemd/user"), join(root, "deploy/systemd/user"), { recursive: true });
  const modelDir = join(directory, "models with spaces");
  await mkdir(modelDir);
  const model = join(modelDir, "my model.gguf");
  await writeFile(model, "fixture");
  return { root, directory, modelDir, model };
}

test("fresh setup creates a configurable private launcher and complete service contract", async (t) => {
  const { root, modelDir, model } = await fixture(t);
  const result = await initializeSetup({
    root,
    modelDirs: [modelDir],
    executable: process.execPath,
    model,
    modelPort: 8123,
    modelHost: "127.0.0.1",
    uiPort: 3011,
  });
  assert.equal(result.created, true);
  assert.equal(result.launchCreated, true);
  const config = JSON.parse(await readFile(join(root, "orbit.config.json"), "utf8"));
  assert.deepEqual(config.modelDirectories, [modelDir]);
  assert.equal(config.uiTarget, "http://127.0.0.1:3011");
  assert.equal(config.inference.chatUrl, "http://127.0.0.1:8123/v1/chat/completions");
  assert.equal(config.services[0].systemd.unit, "orbit-llama-cpp.service");
  assert.equal(config.services[0].launcher.configPath, join(root, "data/llama-launch.json"));
  const launch = JSON.parse(await readFile(config.services[0].launcher.configPath, "utf8"));
  assert.equal(launch.executable, process.execPath);
  assert.equal(launch.modelPath, model);
  assert.deepEqual(launch.args.slice(0, 2), ["--model", model]);
  assert.equal(launch.args[launch.args.indexOf("--port") + 1], "8123");
  assert.equal((await stat(join(root, "orbit.config.json"))).mode & 0o777, 0o600);
  assert.equal((await stat(config.services[0].launcher.configPath)).mode & 0o777, 0o600);
});

test("default setup has no model or executable and cannot launch inference accidentally", async (t) => {
  const { root } = await fixture(t);
  const result = await initializeSetup({ root });
  const launch = JSON.parse(await readFile(result.options.launchPath, "utf8"));
  assert.equal(launch.executable, "");
  assert.equal(launch.modelPath, "");
  assert.deepEqual(launch.args, []);
  await assert.rejects(validateLaunchConfig(launch), /absolute path/);
  assert.equal((await stat(join(root, "data/models"))).isDirectory(), true);
});

test("rerunning setup completes a blank executable without changing its existing arguments", async (t) => {
  const { root } = await fixture(t);
  const first = await initializeSetup({ root });
  const result = await initializeSetup({ root, executable: process.execPath });
  const launch = JSON.parse(await readFile(first.options.launchPath, "utf8"));
  assert.equal(result.changed, true);
  assert.equal(launch.executable, process.execPath);
  assert.deepEqual(launch.args, []);
});

test("rerunning setup preserves custom config and launcher bytes", async (t) => {
  const { root } = await fixture(t);
  const first = await initializeSetup({ root });
  const configText = `${JSON.stringify({ ...first.config, uiTarget: "http://127.0.0.1:3080", custom: { keep: true }, modelDirectories: ["/unmounted/models"] })}\n`;
  const launchText = '{"executable":"/custom binary","workingDirectory":"/custom cwd","args":["--custom"]}\n';
  await writeFile(first.options.configPath, configText);
  await writeFile(first.options.launchPath, launchText);
  const second = await initializeSetup({ root, executable: process.execPath, modelPort: 8001 });
  assert.equal(second.created, false);
  assert.equal(second.changed, false);
  assert.equal(second.launchCreated, false);
  assert.equal(second.options.uiPort, 3080);
  assert.equal(await readFile(first.options.configPath, "utf8"), configText);
  assert.equal(await readFile(first.options.launchPath, "utf8"), launchText);
});

test("explicit upgrade preserves legacy argv and unrelated settings with a private backup", async (t) => {
  const { root } = await fixture(t);
  const original = {
    uiTarget: "http://127.0.0.1:3000",
    modelDirectories: [],
    custom: { answer: 42 },
    services: [
      {
        id: "llama-cpp",
        port: 9001,
        managed: false,
        launch: {
          command: "/path with spaces/llama-server",
          cwd: "/models",
          args: ["--model", "/models/my model.gguf", "--port", "9001", "--special=literal"],
        },
        stop: { signal: "SIGTERM" },
        systemd: {},
        launcher: {},
      },
      { id: "external", managed: false },
    ],
  };
  const originalText = `${JSON.stringify(original)}\n`;
  await writeFile(join(root, "orbit.config.json"), originalText);
  const result = await initializeSetup({ root, upgrade: true });
  assert.equal(result.changed, true);
  assert.deepEqual(result.config.custom, original.custom);
  assert.deepEqual(result.config.services[1], original.services[1]);
  assert.equal(result.config.services[0].systemd.unit, "orbit-llama-cpp.service");
  assert.equal(result.config.services[0].managed, true);
  assert.equal(result.config.services[0].launch, undefined);
  const launch = JSON.parse(await readFile(result.options.launchPath, "utf8"));
  assert.equal(launch.executable, original.services[0].launch.command);
  assert.deepEqual(launch.args, original.services[0].launch.args);
  assert.equal(launch.port, 9001);
  assert.equal(launch.modelPath, "/models/my model.gguf");
  assert.equal(launch.context, undefined);
  assert.deepEqual(launch.extraArgs, ["--special=literal"]);
  const backup = join(root, "data/backups", (await readdir(join(root, "data/backups")))[0]);
  assert.equal(await readFile(backup, "utf8"), originalText);
  assert.equal((await stat(backup)).mode & 0o777, 0o600);
});

test("invalid existing JSON fails without overwriting the file", async (t) => {
  const { root } = await fixture(t);
  const path = join(root, "orbit.config.json");
  await writeFile(path, "{broken");
  await assert.rejects(initializeSetup({ root }), /Unable to read/);
  assert.equal(await readFile(path, "utf8"), "{broken");
});

test("unit rendering quotes paths, literal dollars and systemd percent specifiers", async (t) => {
  const { root, directory } = await fixture(t);
  const setup = await initializeSetup({ root, uiPort: 3030, backendPort: 9494 });
  const unitDir = join(directory, "user units");
  const result = await renderUnits(setup.options, unitDir);
  assert.equal(result.length, 3);
  assert.ok(result.every((entry) => entry.status === "created"));
  const backend = await readFile(join(unitDir, "orbit-backend.service"), "utf8");
  assert.ok(backend.includes(`WorkingDirectory=${root.replaceAll("%", "%%")}`));
  assert.ok(backend.includes(systemdQuote(join(root, "agent/server.mjs"), true)));
  assert.ok(backend.includes('Environment="ORBIT_PORT=9494"'));
  assert.ok(backend.includes('Environment="ORBIT_REQUIRE_TAILSCALE_IDENTITY=false"'));
  assert.ok(!backend.includes("__ORBIT_ROOT__"));
  assert.ok(backend.includes("$$price%%25"));
  const llama = await readFile(join(unitDir, "orbit-llama-cpp.service"), "utf8");
  assert.ok(llama.includes(systemdQuote(setup.options.launchPath, true)));
  assert.ok(llama.includes("scripts/launch-llama-from-config.sh"));
  assert.ok(llama.includes(`Environment=${systemdQuote(`ORBIT_NODE_PATH=${process.execPath}`)}`));
});

test("existing units are preserved unless replacement is explicit, then backed up", async (t) => {
  const { root, directory } = await fixture(t);
  const setup = await initializeSetup({ root });
  const unitDir = join(directory, "user units");
  await mkdir(unitDir);
  const unitPath = join(unitDir, "orbit-llama-cpp.service");
  await writeFile(unitPath, "existing local customization\n");
  const preserved = await renderUnits(setup.options, unitDir, { onlyLlama: true });
  assert.equal(preserved[0].status, "preserved");
  assert.equal(await readFile(unitPath, "utf8"), "existing local customization\n");
  const replaced = await renderUnits(setup.options, unitDir, { onlyLlama: true, replace: true });
  assert.equal(replaced[0].status, "replaced");
  const backup = join(root, "data/backups", (await readdir(join(root, "data/backups")))[0]);
  assert.equal(await readFile(backup, "utf8"), "existing local customization\n");
});

test("setup rejects invalid ports, relative model paths, malformed hosts and injected unit values", () => {
  for (const port of ["8080junk", "2.5", 0, 65536, -1])
    assert.throws(() => setupOptions({ modelPort: port }), /integer/);
  assert.throws(() => setupOptions({ executable: "relative/llama-server" }), /absolute/);
  assert.throws(() => setupOptions({ modelHost: "http://localhost" }), /bind address/);
  assert.throws(() => setupOptions({ modelHost: "192.168.1.10" }), /bind address/);
  assert.throws(() => setupOptions({ modelHost: "::1" }), /bind address/);
  assert.throws(() => setupOptions({ unit: "unit.service\nExecStart=/bin/false" }), /plain user/);
  assert.throws(() => setupOptions({ unit: "orbit-ui.service" }), /reserved/);
  assert.throws(() => setupOptions({ unit: "orbit-backend.service" }), /reserved/);
  assert.throws(() => setupOptions({ configPath: "/tmp/file\nEnvironment=oops" }), /single line/);
  assert.throws(() => parseSetupArgs(["--unknown"], {}), /Unknown setup option/);
  assert.throws(() => parseSetupArgs(["--model-dir"], {}), /requires a value/);
});

test("legacy metadata is derived from exact argv including aliases and inline values", () => {
  const value = launchMetadataFromArgs([
    "-m",
    "/models/model.gguf",
    "-c",
    "16384",
    "-ngl",
    "all",
    "--host=100.90.80.70",
    "--port",
    "9000",
    "-t",
    "8",
    "-tb",
    "6",
    "-b",
    "1024",
    "-ub",
    "256",
    "-np",
    "2",
    "--embedding",
    "--flash-attn",
    "off",
    "--no-mmap",
    "--no-cont-batching",
    "--metrics",
    "--jinja",
    "--mmproj",
    "/models/projector with spaces.gguf",
  ]);
  assert.deepEqual(value, {
    modelPath: "/models/model.gguf",
    context: 16384,
    gpuLayers: -1,
    host: "100.90.80.70",
    port: 9000,
    threads: 8,
    batchThreads: 6,
    batch: 1024,
    microBatch: 256,
    parallel: 2,
    embeddings: true,
    flashAttention: false,
    memoryMap: false,
    continuousBatching: false,
    metrics: true,
    extraArgs: ["--jinja", "--mmproj", "/models/projector with spaces.gguf"],
  });
  assert.throws(() => launchMetadataFromArgs(["--ctx-size", 5]), /single line/);
});

test("strict unit installation fails clearly while preserving differing files", async (t) => {
  const { root, directory } = await fixture(t);
  const unitDir = join(directory, "units");
  await mkdir(unitDir);
  const target = join(unitDir, "orbit-ui.service");
  await writeFile(target, "custom service\n");
  await assert.rejects(
    runSetup(["--root", root, "--render-units", unitDir, "--strict-units"]),
    /Existing units differ and were preserved/,
  );
  assert.equal(await readFile(target, "utf8"), "custom service\n");
});

test("launcher preserves exact argv without shell interpretation", async (t) => {
  const { root, directory } = await fixture(t);
  const executable = join(directory, "fixture executable.mjs");
  await writeFile(executable, "#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  await chmod(executable, 0o700);
  const args = ["path with spaces", "quote'argument", "$HOME", "$(touch forbidden)", "", "back\\slash"];
  const pathname = join(directory, "launch config.json");
  await writeFile(pathname, JSON.stringify({ executable, workingDirectory: root, args }));
  const { stdout } = await run(process.execPath, [join(projectRoot, "scripts/launch-llama.mjs"), pathname]);
  assert.deepEqual(JSON.parse(stdout), args);
});

test("launcher rejects malformed argument arrays rather than silently dropping values", async () => {
  const base = { executable: process.execPath, workingDirectory: projectRoot };
  await assert.rejects(validateLaunchConfig({ ...base, args: ["ok", 2] }), /single line/);
  await assert.rejects(validateLaunchConfig({ ...base, args: ["line\nbreak"] }), /single line/);
  await assert.rejects(validateLaunchConfig({ ...base, args: [] }), /no arguments/);
});

test("systemd shell launcher execs the model with the same PID and exact argv", async (t) => {
  const { root, directory } = await fixture(t);
  const executableScript = join(directory, "pid fixture.mjs");
  await writeFile(
    executableScript,
    "process.stdout.write(JSON.stringify({pid:process.pid,args:process.argv.slice(2)}));\n",
  );
  const args = [executableScript, "path with spaces", "", "$HOME", "quote'argument", "$(touch forbidden)"];
  const pathname = join(directory, "model launcher.json");
  await writeFile(pathname, JSON.stringify({ executable: process.execPath, workingDirectory: root, args }));
  const child = spawn("bash", [join(projectRoot, "scripts/launch-llama-from-config.sh"), pathname], {
    env: { ...process.env, ORBIT_NODE_PATH: process.execPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const code = await new Promise((resolveExit, reject) => {
    child.once("exit", resolveExit);
    child.once("error", reject);
  });
  assert.equal(code, 0, stderr);
  const value = JSON.parse(stdout);
  assert.equal(value.pid, child.pid);
  assert.deepEqual(value.args, args.slice(1));
});

test("units rendered before ORBIT_NODE_PATH still launch through jq when Node is not on PATH", async (t) => {
  const { root, directory } = await fixture(t);
  const bin = join(directory, "bin");
  await mkdir(bin);
  for (const tool of ["jq", "dirname"]) {
    const found = execFileSync("bash", ["-c", `command -v ${tool} || true`], { encoding: "utf8" }).trim();
    if (!found) return t.skip(`${tool} is unavailable`);
    await symlink(found, join(bin, tool));
  }
  const executableScript = join(directory, "argv fixture.sh");
  await writeFile(executableScript, '#!/bin/bash\nprintf "%s|" "$PWD" "$@"\n', { mode: 0o755 });
  const args = ["path with spaces", "", "$HOME", "$(touch forbidden)"];
  const pathname = join(directory, "legacy launcher.json");
  await writeFile(pathname, JSON.stringify({ executable: executableScript, workingDirectory: root, args }));
  const env = { ...process.env };
  delete env.ORBIT_NODE_PATH;
  const result = await run("/bin/bash", [join(projectRoot, "scripts/launch-llama-from-config.sh"), pathname], {
    env: { ...env, PATH: bin },
  });
  assert.equal(result.stdout, [root, ...args].join("|") + "|");
  for (const invalid of [[], [123], ["line\nbreak"], ["with\0null"]]) {
    await writeFile(pathname, JSON.stringify({ executable: executableScript, workingDirectory: root, args: invalid }));
    await assert.rejects(run("/bin/bash", [join(projectRoot, "scripts/launch-llama-from-config.sh"), pathname], {
      env: { ...env, PATH: bin },
    }), { code: 2, stdout: "" });
  }
});

test("shell launcher does not execute anything after JSON validation fails", async (t) => {
  const { root, directory } = await fixture(t);
  const pathname = join(directory, "invalid launch.json");
  await writeFile(pathname, JSON.stringify({ executable: process.execPath, workingDirectory: root, args: [] }));
  await assert.rejects(
    run("bash", [join(projectRoot, "scripts/launch-llama-from-config.sh"), pathname], {
      env: { ...process.env, ORBIT_NODE_PATH: process.execPath },
    }),
    (error) => {
      assert.equal(error.code, 2);
      assert.equal(error.stdout, "");
      assert.match(error.stderr, /nothing was started/);
      return true;
    },
  );
});

test("adoption derives fresh config health/chat URLs from the captured bind host", async (t) => {
  const { root } = await fixture(t);
  const options = adoptionOptions({ root, modelPort: 8123 }, { host: "100.90.80.70" });
  const result = await initializeSetup({
    ...options,
    capturedLaunch: {
      executable: process.execPath,
      workingDirectory: root,
      args: ["--host", "100.90.80.70", "--port", "8123"],
    },
  });
  assert.equal(result.config.services[0].health.url, "http://100.90.80.70:8123/health");
  assert.equal(result.config.inference.chatUrl, "http://100.90.80.70:8123/v1/chat/completions");
  assert.equal(adoptionOptions({}, { host: "0.0.0.0" }).modelHost, "0.0.0.0");
  assert.throws(() => adoptionOptions({ modelHost: "127.0.0.1" }, { host: "100.90.80.70" }), /differs/);
  assert.throws(() => adoptionOptions({}, { host: "192.168.1.10" }), /bind address/);
});

test("adoption validates an exact declared port rather than matching an unrelated numeric argument", () => {
  assert.equal(declaredPort(["--port", "8080", "--ctx-size", "1234"]), 8080);
  assert.equal(declaredPort(["--port=8123"]), 8123);
  assert.throws(() => declaredPort(["--ctx-size", "8080"]), /exactly one/);
  assert.throws(() => declaredPort(["--port", "8080", "--port=1234"]), /exactly one/);
});

test("default local dev profile has no service or remote model URL", () => {
  assert.deepEqual(localDevProfile(5191), { uiTarget: "http://127.0.0.1:5191", modelDirectories: [], services: [] });
  assert.deepEqual(devOptions([], {}), { uiPort: 5191, backendPort: 9472, configPath: null });
  assert.equal(devOptions(["--ui-port", "5200", "--backend-port", "9490"], {}).backendPort, 9490);
  assert.throws(() => devOptions(["--ui-port", "9472"], {}), /must differ/);
});
