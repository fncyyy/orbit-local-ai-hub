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

test("endpoint changes stage candidate health checks and preserve unrelated endpoints", async () => {
  const { launchService, routeLaunch } = await import("../agent/inference-endpoint.mjs");
  const original = { id:"llama", port:8080, health:{url:"http://127.0.0.1:8080/health",timeoutMs:1000} };
  const config={services:[original], inference:{chatUrl:"http://127.0.0.1:8080/v1/chat/completions", autoLoad:true}};
  const next=launchService(original,{host:"0.0.0.0",port:8090});
  assert.equal(next.health.url,"http://127.0.0.1:8090/health");
  assert.equal(next.pinnedPort,true);
  assert.equal(original.port,8080);
  assert.equal(routeLaunch(config,original,next).inference.chatUrl,"http://127.0.0.1:8090/v1/chat/completions");
  const network=launchService(next,{host:"100.102.103.104",port:8091});
  assert.equal(network.health.url,"http://100.102.103.104:8091/health");
  assert.equal(routeLaunch(config,next,network).inference.chatUrl,config.inference.chatUrl);
  const base={modelPath:"/models/a.gguf",context:4096,gpuLayers:0,threads:8,batch:512,microBatch:128};
  for(const port of [0,65536,-1,1.5,"",NaN]) assert.throws(()=>createLlamaLaunchConfig(base,current,port),/Port/);
});

test("sampling sliders round trip existing presets and preserve quoted arguments", async () => {
  const {samplingArguments,samplers} = await import("../agent/launch-arguments.mjs");
  let extra = "--alias 'Test Chat' --temperature=0.5 --top-k 20 --min-p 0";
  assert.equal(samplingArguments(extra).values.get("--temp"),0.5);
  for (const {flag,initial} of samplers) extra=samplingArguments(extra).update(flag,initial);
  const parsed=samplingArguments(extra);
  assert.equal(parsed.values.size,8);
  assert.equal(parsed.update(),"--alias 'Test Chat'");
  assert.equal(parseLaunchArguments(extra).length,18);
  assert.throws(()=>samplingArguments("--temp --top-k 1"),/number/);
  assert.throws(()=>samplingArguments("--alias 'unfinished"),/unfinished/);
});

test("credential flags stay out of public launch commands and new form submissions", () => {
  const args = ["--api-key", "private-value", "--hf-token=private-value", "--temp", "0.5"];
  const view = publicLaunchConfig({ ...current, args, extraArgs: args });
  assert.doesNotMatch(JSON.stringify(view), /private-value/);
  assert.equal(args[1], "private-value");
  assert.match(view.displayCommand, /--temp 0.5/);
  const base = {modelPath: "/models/test.gguf", context: 4096, gpuLayers: 1, threads: 2, batch: 256, microBatch: 128};
  assert.throws(() => createLlamaLaunchConfig({...base, extraArgs: args}, current, 8080), /credentials/);
  assert.doesNotThrow(() => createLlamaLaunchConfig({...base, extra: "--api-key-file /private/key"}, current, 8080));
});
