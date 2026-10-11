import assert from "node:assert/strict";
import test from "node:test";
import { createLlamaLaunchConfig, parseLaunchArguments, publicLaunchConfig } from "../agent/inference-launch.mjs";

const current = { executable: "/opt/llama cpp/llama-server", workingDirectory: "/opt/llama cpp", host: "0.0.0.0" };

test("builds a shell-free llama.cpp launch from the selected model and form settings", () => {
  const result = createLlamaLaunchConfig({
    modelPath: "/models/My Model.gguf",
    context: 4096,
    gpuLayers: -1,
    threads: 8,
    batch: 1024,
    microBatch: 128,
    flashAttention: true,
    memoryMap: false,
    continuousBatching: true,
    metrics: true,
    extra: "--jinja --alias 'My Model'",
  }, current, 1234);

  assert.deepEqual(result.args.slice(0, 10), ["--model", "/models/My Model.gguf", "--n-gpu-layers", "all", "--ctx-size", "4096", "--host", "0.0.0.0", "--port", "1234"]);
  assert.equal(result.host, "0.0.0.0");
  assert.equal(result.args.includes("--no-mmap"), true);
  assert.equal(result.args.includes("--metrics"), true);
  assert.deepEqual(result.extraArgs, ["--jinja", "--alias", "My Model"]);
  assert.match(publicLaunchConfig(result).displayCommand, /'\/models\/My Model\.gguf'/);
});

test("rejects duplicate lifecycle flags hidden in Additional arguments", () => {
  assert.throws(() => createLlamaLaunchConfig({ modelPath: "/models/a.gguf", context: 4096, gpuLayers: 10, threads: 8, batch: 512, microBatch: 128, extra: "--port 9999" }, current, 1234), /controlled by the launch form/);
});

test("preserves loopback, all-interface and Tailscale binds without widening an existing local launch", () => {
  const base = { modelPath: "/models/a.gguf", context: 4096, gpuLayers: 10, threads: 8, batch: 512, microBatch: 128, extra: "" };
  assert.equal(createLlamaLaunchConfig({ ...base, host: "127.0.0.1" }, current, 1234).host, "127.0.0.1");
  const local = { executable: current.executable, workingDirectory: current.workingDirectory };
  assert.equal(createLlamaLaunchConfig(base, local, 1234).host, "127.0.0.1");
  assert.equal(publicLaunchConfig({ ...local, args: ["--host", "127.0.0.1"] }).host, "127.0.0.1");
  assert.equal(publicLaunchConfig({ ...current, args: ["--host", "0.0.0.0"] }).host, "0.0.0.0");
  assert.equal(publicLaunchConfig({ ...local, args: [] }).host, "127.0.0.1");
  // Launch files written before the host field existed keep their args-only bind across an update.
  assert.equal(createLlamaLaunchConfig(base, { ...local, args: ["--host", "0.0.0.0"] }, 1234).host, "0.0.0.0");
  assert.equal(createLlamaLaunchConfig({ ...base, host: "100.101.102.103" }, current, 1234).host, "100.101.102.103");
  assert.throws(() => createLlamaLaunchConfig({ ...base, host: "192.168.1.20" }, current, 1234), /Tailscale IPv4/);
});

test("parses quoted auxiliary model paths without invoking a shell", () => {
  assert.deepEqual(parseLaunchArguments("--mmproj '/models/My Projector.gguf' --jinja"), ["--mmproj", "/models/My Projector.gguf", "--jinja"]);
  assert.throws(() => parseLaunchArguments("--alias 'unfinished"), /unfinished/);
});
