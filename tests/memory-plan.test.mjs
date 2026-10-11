import assert from "node:assert/strict";
import test from "node:test";
import { CACHE_BYTES, estimateMemory, memorySettings, memoryWarnings } from "../app/memory-plan.mjs";
import { vramFit } from "../app/model-library.mjs";

const metadata = { architecture: "llama", blockCount: 32, headCount: 32, headCountKv: 8, keyLength: 128, valueLength: 128, contextLength: 4096 };
const GiB = 1024 ** 3;
test("GQA KV math matches hand-computed f16 and mixed quantized caches", () => {
  const full = estimateMemory({ metadata, sizeBytes: 4 * GiB, gpuTotalBytes: 8 * GiB, config: { context: 4096, gpuLayers: -1 }, overheadBytes: 0.5 * GiB });
  // 32 layers × 4096 tokens × 8 heads × (128×2 + 128×2) = 512 MiB.
  assert.equal(full.kvBytes, 0.5 * GiB); assert.equal(full.weightsBytes, 4 * GiB);
  assert.equal(full.totalBytes, 5 * GiB); assert.equal(full.fits, true);
  assert.equal(full.maxContext, 28672); // 3.5 GiB / 128 KiB per token.
  const quantized = estimateMemory({ metadata, sizeBytes: GiB, config: { context: 1024, extraArgs: ["-ctk", "q8_0", "--cache-type-v=q4_0"] }, overheadBytes: 0 });
  assert.equal(quantized.kvBytes, 32 * 1024 * 8 * 128 * (34 / 32 + 18 / 32));
  for (const [type, bytes] of Object.entries(CACHE_BYTES)) {
    const plan = estimateMemory({ metadata, sizeBytes: GiB, config: { context: 512, extra: `-ctk ${type} -ctv ${type}` }, overheadBytes: 0 });
    assert.equal(plan.kvBytes, 32 * 512 * 8 * 256 * bytes);
  }
});

test("per-layer heads, partial offload, max context and CPU cache", () => {
  const plan = estimateMemory({ metadata: { ...metadata, blockCount: 2, headCountKv: [4, 8], keyLength: 64, valueLength: 128 }, sizeBytes: GiB, gpuTotalBytes: 2 * GiB, config: { context: 1024, gpuLayers: 1 }, overheadBytes: 0 });
  assert.equal(plan.weightsBytes, 0.5 * GiB);
  assert.equal(plan.kvBytes, 1024 * (4 + 8) * (64 * 2 + 128 * 2) * 0.5);
  assert.equal(plan.maxContext, Math.floor(1.5 * GiB / (12 * 384 * 0.5)));
  assert.equal(plan.offloadedFraction, 0.5);
  const noGpu = estimateMemory({ metadata, sizeBytes: GiB, config: { context: 512, gpuLayers: 0 } });
  assert.equal(noGpu.totalBytes, 0); assert.equal(noGpu.maxContext, null);
  const cpuKv = estimateMemory({ metadata, sizeBytes: GiB, config: { context: 512, extra: "--no-kv-offload" } });
  assert.equal(cpuKv.kvBytes, 0); assert.equal(cpuKv.maxContext, null);
  const exceeded = estimateMemory({ metadata, sizeBytes: 8 * GiB, gpuTotalBytes: GiB });
  assert.equal(exceeded.maxContext, 0); assert.equal(exceeded.fits, false);
});

test("launch settings honor argv aliases, inline values, quoted extra args and full offload", () => {
  assert.deepEqual(memorySettings({ context: 512, gpuLayers: 2, args: ["-c=8192", "-ngl", "all", "-ctk", "bf16", "--cache-type-v=q5_1"] }), { context: 8192, gpuLayers: -1, cacheTypeK: "bf16", cacheTypeV: "q5_1", kvOffload: true, auxiliary: false, split: false });
  assert.equal(memorySettings({ extra: "--alias 'name with spaces' -ctk 'q8_0' -ctv q4_0" }).cacheTypeK, "q8_0");
  assert.equal(estimateMemory({ metadata, sizeBytes: GiB, config: { extra: "-ctk 'unfinished" } }).status, "unavailable");
});

test("unsupported layouts, SWA, unknown types and invalid dimensions never produce confident totals", () => {
  for (const architecture of ["deepseek2", "deepseek32", "mamba", "rwkv6", "jamba", "qwen3next", "granitehybrid", "nemotron_h", "lfm2", "gemma2", "new-architecture"]) {
    const plan = estimateMemory({ metadata: { ...metadata, architecture }, sizeBytes: GiB });
    assert.equal(plan.status, "unavailable"); assert.match(plan.reason, /not supported/); assert.equal(plan.totalBytes, undefined);
  }
  for (const patch of [{ slidingWindow: 2048 }, { slidingWindow: [0, 2048] }, { headCountKv: [8, 8] }, { headCountKv: 0 }, { keyLength: null }, { splitCount: 2 }, { projector: true }]) assert.equal(estimateMemory({ metadata: { ...metadata, ...patch }, sizeBytes: GiB }).status, "unavailable");
  for (const extra of ["-ctk unknown", "-ctk constructor", "--mmproj /tmp/projector.gguf", "-md /tmp/draft.gguf", "-ts 1,1", "-ngl auto"]) assert.equal(estimateMemory({ metadata, sizeBytes: GiB, config: { extra } }).status, "unavailable");
});

test("library fit includes planned cache/overhead and warns only for full GPU offload", () => {
  const input = { metadata, config: { context: 32768, gpuLayers: -1 }, sizeBytes: 4 * GiB, gpuTotalBytes: 8 * GiB };
  assert.equal(vramFit(4 * GiB, 8 * 1024).level, "fits");
  assert.equal(vramFit(4 * GiB, 8 * 1024, input).level, "exceeds");
  assert.match(vramFit(4 * GiB, 8 * 1024, input).detail, /32,768 context, f16\/f16/);
  assert.equal(memoryWarnings(input).length, 2);
  assert.equal(memoryWarnings({ ...input, config: { context: 32768, gpuLayers: 16 } }).length, 1);
  assert.equal(memoryWarnings({ ...input, gpuTotalBytes: null }).length, 1);
  assert.equal(memoryWarnings({ ...input, metadata: { ...metadata, architecture: "mamba" } }).length, 1);
});

test("context 0 plans for the trained context, as llama.cpp loads it from the model", () => {
  const plan = estimateMemory({ metadata, sizeBytes: GiB, config: { context: 0 }, overheadBytes: 0 });
  assert.equal(plan.context, 4096);
  assert.equal(plan.kvBytes, 0.5 * GiB);
  assert.deepEqual(memoryWarnings({ metadata, sizeBytes: GiB, config: { context: 0 } }), []);
});
