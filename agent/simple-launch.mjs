import { estimateMemory } from "../app/memory-plan.mjs";

const GiB = 1024 ** 3;
export const presets = { speed: 2048, balanced: 4096, context: 16384 };
export function freeVram(system) {
  if (!Array.isArray(system.gpu) || !system.gpu.length) return 0;
  const free = system.gpu.map(({ memoryTotalMiB: total, memoryUsedMiB: used }) =>
    Number.isFinite(total) && Number.isFinite(used) && used >= 0 ? Math.max(0, total - used) : 0,
  );
  return Math.min(...free) * 1024 ** 2;
}

export function simpleThreads(cpu, usage) {
  const cores = cpu?.physicalCores ?? cpu?.cores ?? 1;
  return Math.min(256, Math.max(1, Math.floor(cores / (usage === "dedicated" ? 1 : 2))));
}

// Kept pure so the Simple screen and the launcher use the same KV, memory,
// hardware and model constraints, including on hosts with unified memory.
export function simplePlan(options) {
  const {
    system = {},
    model,
    backend,
    conservative = false,
    preference = "balanced",
    usage = "shared",
    context: manual,
    cache = "q8_0",
    support = {},
  } = options;
  const hostBudget = (system.memory?.totalBytes ?? 0) * 0.5;
  const discrete = ["CUDA", "Vulkan"].includes(backend);
  const gpuBudget = backend === "Metal" ? hostBudget : discrete ? freeVram(system) * 0.8 : 0;
  const trained = model.metadata?.contextLength || model.trainedContext;
  const requested = manual ?? presets[preference] ?? 4096;
  const limit = manual ?? Math.max(512, Math.min(requested, trained || 4096));
  const targets = manual ? [manual] : [...new Set([limit, ...[8192, 4096, 2048, 1024].filter((n) => n < limit)])];
  const flashAttention = !conservative && support.flash !== false;
  const cacheType = cache === "q8_0" && flashAttention && support.q8 !== false ? "q8_0" : "f16";
  const extraArgs = support.cache === false ? [] : ["--cache-type-k", cacheType, "--cache-type-v", cacheType];
  const estimate = (context) =>
    estimateMemory({ metadata: model.metadata, sizeBytes: model.sizeBytes, config: { context, gpuLayers: -1, extraArgs } });
  const wanted = estimate(requested);
  let context = manual ?? Math.min(1024, limit);
  let offload = false;
  const unknownSplit = model.metadata?.splitCount > 1 && model.shards?.length !== model.metadata.splitCount;
  if (!conservative && !unknownSplit) {
    for (const candidate of targets) {
      const size = estimate(candidate);
      if (!manual && candidate > 4096 && size.status !== "estimated") continue;
      const needed = size.status === "estimated" ? size.totalBytes : model.sizeBytes * 1.25 + GiB;
      if (needed <= gpuBudget) {
        offload = true;
        context = candidate;
        break;
      }
      if (needed <= hostBudget) {
        context = Math.max(context, candidate);
        if (preference === "context" || manual) break;
      }
    }
  }
  // With CPU or unified memory, mapped weights can stay file-backed. Disable
  // mapping only for full discrete offload with room to stage the weights.
  const memoryMap = !(discrete && offload && model.sizeBytes <= hostBudget && support.noMmap !== false);
  const budget = Math.max(hostBudget, gpuBudget);
  const config = {
    modelPath: model.path,
    host: "127.0.0.1",
    context,
    threads: simpleThreads(system.cpu, usage),
    gpuLayers: offload ? -1 : 0,
    flashAttention,
    memoryMap,
    extraArgs,
    batch: conservative ? 128 : 1024,
    microBatch: conservative ? 64 : 512,
    parallel: 1,
    embeddings: false,
    continuousBatching: false,
  };
  return { config, requested, trained, cacheType, budget, gpuBudget, estimate: estimate(context), wanted };
}
