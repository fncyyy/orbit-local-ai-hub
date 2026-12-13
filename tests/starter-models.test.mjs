import assert from "node:assert/strict";
import test from "node:test";
import { createLlamaLaunchConfig } from "../agent/inference-launch.mjs";
import { downloadUrl } from "../agent/model-downloads.mjs";
import { automaticLaunch, starterModels } from "../agent/starter-models.mjs";

const GiB = 1024 ** 3;
const model = {
  path: "/models/chat.gguf",
  sizeBytes: 2 * GiB,
  metadata: { architecture: "llama", contextLength: 8192, blockCount: 32, headCount: 32, headCountKv: 16, keyLength: 128, valueLength: 128 },
};

function launch(system, backend, options) {
  const body = automaticLaunch({ system, backend, model, ...options });
  return createLlamaLaunchConfig(body, { executable: "/bin/llama-server", workingDirectory: "/bin", host: "0.0.0.0" }, 1234);
}

test("each starter pins a single GGUF and a digest accepted by the downloader", () => {
  const models = starterModels();
  assert.equal(new Set(models.map((entry) => entry.id)).size, 3);
  for (const entry of models) {
    assert.equal(downloadUrl(entry.url), entry.url);
    assert.match(entry.url, /^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[a-f0-9]{40}\/[^/]+\.gguf$/);
    assert.ok(entry.url.endsWith("/" + entry.filename));
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(entry.sizeBytes) && entry.sizeBytes > 0);
  }
});

test("recommend exactly one starter based on RAM or measured free VRAM", () => {
  const pick = (system) =>
    starterModels(system)
      .filter((entry) => entry.recommended)
      .map((entry) => entry.id);
  assert.deepEqual(pick(), ["qwen2.5-0.5b"]);
  assert.deepEqual(pick({ memory: { totalBytes: 8 * GiB } }), ["qwen2.5-1.5b"]);
  assert.deepEqual(pick({ memory: { totalBytes: 16 * GiB } }), ["qwen3-4b"]);
  assert.deepEqual(pick({ gpu: [{ memoryTotalMiB: 8192, memoryUsedMiB: 2304 }] }), ["qwen3-4b"]);
  assert.deepEqual(pick({ gpu: [{ memoryTotalMiB: 8192, memoryUsedMiB: null }] }), ["qwen2.5-0.5b"]);
});

test("Metal uses unified RAM despite a small free reading and binds locally", () => {
  const system = { memory: { totalBytes: 8 * GiB, usedBytes: 7.9 * GiB }, cpu: { cores: 10 }, gpu: { unavailable: true } };
  const config = launch(system, "Metal");
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.modelPath, model.path);
  assert.equal(config.context, 4096);
  assert.equal(config.gpuLayers, -1);
  assert.equal(config.threads, 5);
  assert.equal(config.parallel, 1);
  assert.equal(config.embeddings, false);
  assert.deepEqual(config.extraArgs, ["--cache-type-k", "q8_0", "--cache-type-v", "q8_0"]);
  assert.equal(launch(system, "Metal", { model: { ...model, sizeBytes: 7 * GiB } }).gpuLayers, 0);
});

test("CUDA shrinks context to fit KV cache and avoids overcommitting a busy or unmeasured GPU", () => {
  const gpu = { memoryTotalMiB: 8192, memoryUsedMiB: 4096 };
  const system = { memory: { totalBytes: 32 * GiB }, cpu: { cores: 24 }, gpu: [gpu] };
  const config = launch(system, "CUDA");
  assert.equal(config.gpuLayers, -1);
  assert.equal(config.context, 4096);
  assert.equal(launch(system, "CUDA", { cache: "f16" }).context, 2048);
  assert.equal(config.flashAttention, true);
  assert.equal(launch(system, "CPU").gpuLayers, 0);
  assert.equal(launch({ ...system, gpu: [gpu, { ...gpu, memoryUsedMiB: 8100 }] }, "CUDA").gpuLayers, 0);
  assert.equal(launch({ ...system, gpu: { unavailable: true } }, "CUDA").gpuLayers, 0);
});

test("CPU respects training limits and missing telemetry yields a small valid configuration", () => {
  const small = { ...model, metadata: null, trainedContext: 768 };
  const config = launch({ memory: { totalBytes: 16 * GiB } }, "CPU", { model: small });
  assert.equal(config.context, 768);
  assert.equal(config.gpuLayers, 0);
  const unknown = launch({}, "CUDA");
  assert.equal(unknown.context, 1024);
  assert.equal(unknown.threads, 1);
  assert.equal(unknown.flashAttention, true);
  assert.equal(launch({}, "CPU", { support: { flash: false } }).flashAttention, false);
});

test("conservative retry cuts batch and context and turns off acceleration", () => {
  const system = { memory: { totalBytes: 32 * GiB }, cpu: { cores: 24 } };
  const normal = launch(system, "Metal");
  const retry = launch(system, "Metal", { conservative: true });
  assert.equal(retry.context, 1024);
  assert.equal(retry.gpuLayers, 0);
  assert.equal(retry.flashAttention, false);
  assert.ok(retry.batch < normal.batch && retry.microBatch < normal.microBatch);
});
test("a split model needs the aggregate weight size before automatic GPU offload", () => {
  const split = { ...model, metadata: { ...model.metadata, splitCount: 2 } };
  const system = { memory: { totalBytes: 16 * GiB } };
  assert.equal(launch(system, "Metal", { model: split }).gpuLayers, 0);
  assert.equal(launch(system, "Metal", { model: { ...split, shards: ["part1", "part2"] } }).gpuLayers, -1);
});

test("every preset uses the same batches and physical CPU threads for generation and prompt processing", () => {
  for (const preference of ["balanced", "speed", "context"])
    for (const backend of ["CPU", "Metal", "CUDA"]) {
      for (const [usage, threads] of [
        ["shared", 4],
        ["dedicated", 8],
      ]) {
        const result = launch({ cpu: { cores: 16, physicalCores: 8 }, memory: { totalBytes: 32 * GiB } }, backend, { usage, preference });
        for (const [flag, value] of [
          ["-t", threads],
          ["-tb", threads],
          ["-b", 1024],
          ["-ub", 512],
          ["--parallel", 1],
          ["--flash-attn", "on"],
        ]) {
          assert.equal(result.args[result.args.indexOf(flag) + 1], String(value));
        }
      }
    }
  assert.equal(launch({ cpu: { cores: 48, physicalCores: 24 } }, "CPU", { usage: "dedicated" }).threads, 24);
});
test("custom length is exact and weight mapping depends on where weights live", () => {
  const system = { memory: { totalBytes: 16 * GiB }, gpu: [{ memoryTotalMiB: 16384, memoryUsedMiB: 1024 }] };
  const options = { cache: "f16", context: 12288 };
  const result = launch(system, "CUDA", options);
  assert.equal(result.context, 12288);
  assert.deepEqual(result.extraArgs, ["--cache-type-k", "f16", "--cache-type-v", "f16"]);
  assert.ok(result.args.includes("--no-mmap"));
  assert.equal(launch(system, "Metal", options).memoryMap, true);
  assert.equal(launch(system, "CPU", options).memoryMap, true);
  assert.equal(launch(system, "CUDA", { ...options, conservative: true }).context, 12288);
});
