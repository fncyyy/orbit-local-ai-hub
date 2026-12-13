import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { estimateMemory, memorySettings } from "../app/memory-plan.mjs";
import { readGgufMetadata } from "./gguf-metadata.mjs";
import { httpError } from "./http-error.mjs";
import { publicLaunchConfig } from "./inference-launch.mjs";

const profiles = ["speed", "efficiency", "balanced", "context"];
const MiB = 1024 ** 2;
const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const needsPower = (profile) => profile === "efficiency" || profile === "balanced";

export async function inspectMachine({ service, value }, system) {
  if (system.gpu?.unavailable && system.gpu.reason?.includes("driver/library version mismatch")) throw httpError(409, system.gpu.reason);
  const [file, binary, gguf] = await Promise.all([stat(value.modelPath), stat(value.executable), readGgufMetadata(value.modelPath)]);
  const cards = Array.isArray(system.gpu) ? system.gpu : [];
  const gpu = cards.map(({ name, memoryTotalMiB }) => ({ name, memoryTotalMiB }));
  const signature = digest([
    service.id,
    value.modelPath,
    file.size,
    file.mtimeMs,
    value.executable,
    binary.size,
    binary.mtimeMs,
    system.cpu.model,
    system.cpu.cores,
    system.memory.totalBytes,
    gpu,
  ]);
  const { metadata } = gguf;
  return {
    signature,
    baselineId: digest([signature, value.args]),
    serviceId: service.id,
    modelPath: value.modelPath,
    gpu,
    cores: system.cpu.cores,
    cpu: system.cpu.model,
    ramBytes: system.memory.totalBytes,
    availableRam: system.memory.totalBytes - system.memory.usedBytes,
    metadata,
    sizeBytes: file.size,
    trainedContext: metadata?.contextLength ?? null,
    power: cards.length > 0 && cards.every((x) => Number.isFinite(x.powerDrawW) && x.powerDrawW >= 0),
    freeMiB:
      cards.length === 1 && Number.isFinite(cards[0].memoryTotalMiB) && Number.isFinite(cards[0].memoryUsedMiB)
        ? cards[0].memoryTotalMiB - cards[0].memoryUsedMiB
        : null,
  };
}

export function validateProfile(profile, machine, baselineId) {
  if (!profiles.includes(profile)) throw httpError(400, "Unknown optimization goal");
  if (machine.baselineId !== baselineId) throw httpError(409, "The active model or settings changed. Refresh before optimizing.");
  if (needsPower(profile) && !machine.power) throw httpError(409, "This goal requires power readings from every GPU.");
}

function cacheVariant(config) {
  const flags = ["--cache-type-k", "--cache-type-v", "-ctk", "-ctv"];
  if (config.flashAttention === false || config.extraArgs.some((a) => flags.includes(a.split("=")[0]))) return null;
  return { ...config, extraArgs: [...config.extraArgs, "-ctk", "q8_0", "-ctv", "q8_0"] };
}

export function proposals(config, machine, profile, refine = false) {
  const { batch, microBatch, gpuLayers, threads, parallel = 1, context } = config;
  const half = Math.max(32, Math.floor(batch / 2)),
    larger = Math.min(8192, batch * 2);
  const cores = Math.min(256, machine.cores);
  const cpu = threads >= cores ? Math.max(1, Math.floor(cores / 2)) : Math.min(cores, threads * 2);
  const lighter = { ...config, batch: half, microBatch: Math.min(half, Math.max(1, Math.floor(microBatch / 2))) };
  const faster = { ...config, batch: larger, microBatch: Math.min(larger, microBatch * 2) };
  const threaded = { ...config, threads: cpu };
  const flash = { ...config, flashAttention: !config.flashAttention };
  const layers = machine.metadata?.blockCount;
  const offload =
    machine.gpu.length && layers ? { ...config, gpuLayers: gpuLayers === -1 || gpuLayers >= layers ? Math.max(0, layers - 2) : -1 } : null;
  const slots = parallel > 1 ? { ...config, parallel: 1 } : null;
  const quantized = cacheVariant(config);
  const limit = Math.min(machine.trainedContext || 1048576, 1048576);
  const grow = (factor, base = config) =>
    base && limit > context ? { ...base, context: Math.min(limit, Math.ceil((context * factor) / 512) * 512) } : null;
  if (profile === "context")
    return [grow(refine ? 1.25 : 1.5), grow(2), grow(2, quantized), grow(1.25, lighter), grow(1.5, offload), lighter, threaded].filter(Boolean);
  return (
    refine
      ? [quantized, slots, offload, flash, threaded, lighter, faster]
      : [profile === "efficiency" ? lighter : faster, threaded, config.flashAttention === false ? flash : offload, slots, quantized, lighter, flash]
  ).filter(Boolean);
}

function memoryRisk(base, next, machine) {
  const { metadata, sizeBytes, gpu, availableRam, freeMiB } = machine;
  const card = gpu[0];
  const estimate = (config) => estimateMemory({ metadata, sizeBytes, gpuTotalBytes: card?.memoryTotalMiB * MiB, config });
  const before = estimate(base),
    after = estimate(next);
  if (after.status === "estimated" && before.status === "estimated") {
    if (before.weightsBytes - after.weightsBytes > availableRam * 0.85) return "Insufficient free host RAM";
    if (gpu.length === 1 && (after.fits === false || after.totalBytes - before.totalBytes > freeMiB * MiB * 0.9))
      return "Estimated VRAM budget exceeded";
    if (freeMiB == null && (next.context > base.context || after.totalBytes > before.totalBytes)) return "GPU memory budget unavailable";
  } else if (next.context > base.context || (next.gpuLayers !== base.gpuLayers && next.gpuLayers === -1))
    return "Cannot estimate memory for this layout";
  if (next.batch > base.batch && gpu.length && (freeMiB == null || freeMiB < 512)) return "Limited batch headroom";
  return null;
}

export async function extendSearch(job, machine, prepare, signal, refine = false) {
  const base = publicLaunchConfig(job.baseline.config);
  const winner = refine ? rank(job.results, job.profile) : null;
  const seed = winner?.config ?? base;
  const seen = new Set(job.configurations.map((c) => JSON.stringify(c.args)));
  const target = refine ? 6 : 4;
  for (const candidate of proposals(seed, machine, job.profile, refine)) {
    if (job.configurations.length >= target) break;
    signal.throwIfAborted();
    try {
      const next = await prepare(candidate);
      const key = JSON.stringify(next.args);
      if (seen.has(key)) continue;
      seen.add(key);
      const reason = memoryRisk(base, next, machine);
      if (reason) throw new Error(reason);
      job.configurations.push(next);
    } catch (error) {
      if (!job.skipped.includes(error.message)) job.skipped.push(error.message);
    }
  }
}

export function scoreTrial(samples) {
  if (!samples.length) return {};
  const measured = (key) => (samples.every((s) => Number.isFinite(s[key])) ? samples.reduce((n, s) => n + s[key], 0) : null);
  const joules = measured("joules"),
    seconds = measured("durationMs") / 1000;
  const tokens = samples.map((s) => s.usage?.completion_tokens ?? s.timings?.predicted_n);
  const total = tokens.every((n) => Number.isFinite(n) && n > 0) ? tokens.reduce((a, b) => a + b, 0) : null;
  const first = measured("firstTokenMs");
  return {
    meanPowerW: joules > 0 && seconds > 0 ? joules / seconds : null,
    tokensPerJoule: total && joules > 0 ? total / joules : null,
    firstTokenMs: first == null ? null : first / samples.length,
  };
}

export function rank(results, profile) {
  const valid = results.filter(
    (r) =>
      r.status === "completed" &&
      r.qualityPassed &&
      r.metrics?.generationTokensPerSecond > 0 &&
      r.samples.length === 2 &&
      r.samples.every((s) => s.timings?.predicted_per_second > 0) &&
      (!needsPower(profile) || r.metrics.tokensPerJoule > 0),
  );
  const fastest = Math.max(...valid.map((r) => r.metrics.generationTokensPerSecond));
  const score = (r) =>
    profile === "context" ? r.config.context : profile === "speed" ? r.metrics.generationTokensPerSecond : r.metrics.tokensPerJoule;
  return valid
    .filter((r) => profile !== "balanced" || r.metrics.generationTokensPerSecond >= 0.95 * fastest)
    .sort((a, b) => score(b) - score(a) || b.metrics.generationTokensPerSecond - a.metrics.generationTokensPerSecond)[0];
}

export function configurationLabel(config) {
  const { cacheTypeK, cacheTypeV } = memorySettings(config);
  return `${config.threads} threads · ${config.parallel ?? 1} slots · Flash ${config.flashAttention ? "on" : "off"} · KV ${cacheTypeK}/${cacheTypeV}`;
}
