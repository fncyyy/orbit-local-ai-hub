import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";
import { createLlamaLaunchConfig, rebaseLaunchConfig } from "../agent/inference-launch.mjs";
import { createGatewayAliasesHandler } from "../agent/routes/gateway-admin.mjs";

const qwen = { executable: "/opt/qwen/llama-server", workingDirectory: "/opt/qwen", host: "127.0.0.1" };
const turbo = { executable: "/opt/turbo/llama-server", workingDirectory: "/opt/turbo", host: "127.0.0.1" };
const form = {
  modelPath: "/models/qwen.gguf",
  context: 32768,
  gpuLayers: -1,
  threads: 8,
  batch: 1024,
  microBatch: 256,
  parallel: 1,
  embeddings: false,
  extraArgs: ["--mmproj", "/models/mmproj.gguf", "--cache-type-v", "turbo3"],
};
const stacks = {
  "llama-cpp": { service: { id: "llama-cpp", port: 1234 }, value: createLlamaLaunchConfig(form, qwen, 1234) },
  "turboquant-llama-cpp": {
    service: { id: "turboquant-llama-cpp", port: 1236 },
    value: createLlamaLaunchConfig(form, turbo, 1236),
  },
};

test("rebasing keeps the model and extras but takes the target stack's executable and port", () => {
  const moved = rebaseLaunchConfig(stacks["llama-cpp"].value, turbo, 1236);
  assert.equal(moved.executable, turbo.executable);
  assert.equal(moved.workingDirectory, turbo.workingDirectory);
  assert.equal(moved.args[moved.args.indexOf("--port") + 1], "1236");
  assert.equal(moved.modelPath, form.modelPath);
  assert.deepEqual(moved.extraArgs, form.extraArgs);
});

test("rebasing refuses snapshots without structured extras instead of dropping flags", () => {
  const legacy = { ...stacks["llama-cpp"].value };
  delete legacy.extraArgs;
  assert.throws(() => rebaseLaunchConfig(legacy, turbo, 1236), /capture it again/);
});

function harness({ active = "llama-cpp" } = {}) {
  const saved = new Map();
  const preflights = [];
  const handler = createGatewayAliasesHandler({
    gatewayRegistry: {
      getAlias: async (name) => saved.get(name) ?? null,
      saveAlias: async (alias) => {
        saved.set(alias.name, structuredClone(alias));
        return { name: alias.name, serviceId: alias.serviceId };
      },
    },
    inferenceGateway: { busy: () => false, status: () => ({ queued: [] }) },
    getLaunchPending: () => false,
    launchJobs: { current: () => null },
    benchmarkRunner: { current: () => null },
    tuningRunner: { current: () => null },
    shootoutRunner: { current: () => null },
    judgeRunner: { current: () => null },
    inferenceLaunchState: async (id) => structuredClone(stacks[id ?? active]),
    checkService: async () => ({ healthy: false }),
    store: {
      load: async () => ({ presets: [{ id: "p1", modelPath: "/models/other.gguf", settings: { context: 8192 } }] }),
    },
    checkLaunchPreflight: async (next, service) => {
      preflights.push([service.id, next.executable]);
      return { ok: true, checks: [] };
    },
    isInferenceId: (id) => id in stacks,
  });
  const call = async (method, name, body) => {
    const request = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(request, {
      method,
      url: `/api/gateway/aliases/${name}`,
      headers: { "content-type": "application/json" },
    });
    const response = {
      writeHead(status) {
        this.status = status;
      },
      end(text) {
        this.body = JSON.parse(text);
      },
    };
    await handler(request, response, new URL(request.url, "http://localhost"));
    return response;
  };
  return { saved, preflights, call };
}

test("a preset alias is built on the chosen stack, not the active one", async () => {
  const { saved, preflights, call } = harness({ active: "llama-cpp" });
  const response = await call("PUT", "turbo", { source: "preset", presetId: "p1", serviceId: "turboquant-llama-cpp" });
  assert.equal(response.status, 200);
  const alias = saved.get("turbo");
  assert.equal(alias.serviceId, "turboquant-llama-cpp");
  assert.equal(alias.config.executable, turbo.executable);
  assert.equal(alias.config.args[alias.config.args.indexOf("--port") + 1], "1236");
  assert.deepEqual(preflights, [["turboquant-llama-cpp", turbo.executable]]);
});

test("without a stack choice a new alias keeps targeting the active stack", async () => {
  const { saved, call } = harness({ active: "turboquant-llama-cpp" });
  await call("PUT", "fast", { source: "preset", presetId: "p1" });
  assert.equal(saved.get("fast").serviceId, "turboquant-llama-cpp");
});

test("moving an alias rebases its snapshot onto the new stack", async () => {
  const { saved, preflights, call } = harness();
  saved.set("qwen", { name: "qwen", config: stacks["llama-cpp"].value, serviceId: "llama-cpp" });
  const response = await call("PATCH", "qwen", { serviceId: "turboquant-llama-cpp" });
  assert.equal(response.status, 200);
  assert.equal(saved.get("qwen").serviceId, "turboquant-llama-cpp");
  assert.equal(saved.get("qwen").config.executable, turbo.executable);
  assert.deepEqual(saved.get("qwen").config.extraArgs, form.extraArgs);
  assert.deepEqual(preflights, [["turboquant-llama-cpp", turbo.executable]]);
});

test("unknown stacks and unknown aliases are rejected", async () => {
  const { call } = harness();
  await assert.rejects(call("PATCH", "missing", { serviceId: "turboquant-llama-cpp" }), { status: 404 });
  await assert.rejects(call("PUT", "x", { source: "preset", presetId: "p1", serviceId: "nope" }), { status: 400 });
});
