export const CACHE_BYTES = Object.freeze({
  f32: 4,
  f16: 2,
  bf16: 2,
  q8_0: 34 / 32,
  q5_1: 24 / 32,
  q5_0: 22 / 32,
  q4_1: 20 / 32,
  q4_0: 18 / 32,
  iq4_nl: 18 / 32,
});
// Deliberately conservative. New architectures need a cache-layout review.
const STANDARD_ATTENTION = new Set([
  "llama",
  "qwen2",
  "qwen2moe",
  "qwen3",
  "qwen3moe",
  "gemma",
  "phi2",
  "gpt2",
  "gptneox",
  "falcon",
  "starcoder",
  "stablelm",
  "internlm2",
  "baichuan",
]);
const GiB = 1024 ** 3;

// Same quoting rules as the launch form/backend; never execute these words.
export function memoryArguments(commandLine) {
  if (Array.isArray(commandLine)) return commandLine.map(String);
  const words = [];
  let word = "";
  let quote = null;
  let escaped = false;
  for (const character of String(commandLine ?? "")) {
    if (escaped) {
      word += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      else word += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (word) {
        words.push(word);
        word = "";
      }
    } else word += character;
  }
  if (quote || escaped) throw new Error("Additional arguments contain an unfinished escape or quote");
  if (word) words.push(word);
  return words;
}

export function memorySettings(config = {}) {
  const args = memoryArguments(config.args ?? config.extraArgs ?? config.extra);
  const settings = {
    context: Number(config.context ?? 32768),
    gpuLayers: Number(config.gpuLayers ?? -1),
    cacheTypeK: "f16",
    cacheTypeV: "f16",
    kvOffload: true,
    auxiliary: false,
    split: false,
  };
  const flags = new Map([
    ["-c", "context"],
    ["--ctx-size", "context"],
    ["-ngl", "gpuLayers"],
    ["--n-gpu-layers", "gpuLayers"],
    ["-ctk", "cacheTypeK"],
    ["--cache-type-k", "cacheTypeK"],
    ["-ctv", "cacheTypeV"],
    ["--cache-type-v", "cacheTypeV"],
  ]);
  for (let index = 0; index < args.length; index++) {
    const [flag, inline] = args[index].split(/=(.*)/s);
    if (["--no-kv-offload", "-nkvo"].includes(flag)) settings.kvOffload = false;
    if (["--mmproj", "--spec-draft-model", "--model-draft", "-md"].includes(flag)) settings.auxiliary = true;
    if (["--tensor-split", "-ts", "--split-mode", "-sm"].includes(flag)) settings.split = true;
    const key = flags.get(flag);
    if (!key) continue;
    const value = inline ?? args[++index];
    if (!value) throw new Error(`${flag} needs a value`);
    settings[key] =
      key === "context"
        ? Number(value)
        : key === "gpuLayers"
          ? value === "all"
            ? -1
            : Number(value)
          : value.toLowerCase();
  }
  return settings;
}

export function estimateMemory({ metadata, sizeBytes, gpuTotalBytes = null, config = {}, overheadBytes } = {}) {
  const unavailable = (reason) => ({ status: "unavailable", reason });
  let settings;
  try {
    settings = memorySettings(config);
  } catch (error) {
    return unavailable(error.message);
  }
  if (!metadata)
    return unavailable("GGUF metadata unavailable; file size alone excludes KV cache and compute buffers.");
  if (metadata.projector) return unavailable("Projector files are auxiliary models, not text KV-cache models.");
  if (metadata.splitCount > 1) return unavailable("Split GGUF weights need the combined size of every shard.");
  if (
    !STANDARD_ATTENTION.has(metadata.architecture) ||
    (Array.isArray(metadata.slidingWindow) ? metadata.slidingWindow.some((n) => n > 0) : metadata.slidingWindow > 0)
  ) {
    return unavailable(
      `Cache layout for ${metadata.architecture ?? "unknown architecture"} or sliding-window/hybrid attention is not supported.`,
    );
  }
  if (settings.auxiliary || settings.split)
    return unavailable("Auxiliary models or explicit multi-GPU splitting need a separate memory budget.");
  const { blockCount, headCount, keyLength, valueLength } = metadata;
  if (
    !Number.isInteger(blockCount) ||
    blockCount <= 0 ||
    blockCount > 4096 ||
    !Number.isInteger(headCount) ||
    headCount <= 0 ||
    !Number.isInteger(keyLength) ||
    keyLength <= 0 ||
    !Number.isInteger(valueLength) ||
    valueLength <= 0
  )
    return unavailable("GGUF attention dimensions are missing or invalid.");
  const heads = Array.isArray(metadata.headCountKv)
    ? metadata.headCountKv
    : Array(blockCount).fill(metadata.headCountKv);
  if (heads.length !== blockCount || heads.some((n) => !Number.isInteger(n) || n <= 0 || n > headCount))
    return unavailable("GGUF KV heads are missing, invalid, or describe hybrid layers.");
  // llama.cpp treats -c 0 as "use the model's trained context".
  if (settings.context === 0 && metadata.contextLength > 0) settings.context = metadata.contextLength;
  const { context, gpuLayers, cacheTypeK, cacheTypeV } = settings;
  if (!Number.isInteger(context) || context <= 0 || !Number.isInteger(gpuLayers) || gpuLayers < -1)
    return unavailable("Context or GPU layer count is invalid or automatic.");
  if (!Object.hasOwn(CACHE_BYTES, cacheTypeK) || !Object.hasOwn(CACHE_BYTES, cacheTypeV))
    return unavailable("Unsupported llama.cpp cache type.");
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return unavailable("Model weight size is unavailable.");
  const offloadedFraction = gpuLayers === -1 ? 1 : Math.min(gpuLayers / blockCount, 1);
  const weightsBytes = sizeBytes * offloadedFraction;
  const kvBytesPerToken =
    heads.reduce(
      (sum, n) => sum + n * (keyLength * CACHE_BYTES[cacheTypeK] + valueLength * CACHE_BYTES[cacheTypeV]),
      0,
    ) * (settings.kvOffload ? offloadedFraction : 0);
  const kvBytes = context * kvBytesPerToken;
  const allowance = overheadBytes ?? (offloadedFraction ? 0.5 * GiB + weightsBytes * 0.05 : 0);
  if (!Number.isFinite(allowance) || allowance < 0) return unavailable("Compute overhead allowance is invalid.");
  const totalBytes = weightsBytes + kvBytes + allowance;
  const capacity = Number.isFinite(gpuTotalBytes) && gpuTotalBytes > 0 ? gpuTotalBytes : null;
  const maxContext =
    capacity == null || kvBytesPerToken === 0
      ? null
      : Math.max(0, Math.floor((capacity - weightsBytes - allowance) / kvBytesPerToken));
  return {
    status: "estimated",
    ...settings,
    offloadedFraction,
    weightsBytes,
    kvBytes,
    kvBytesPerToken,
    overheadBytes: allowance,
    totalBytes,
    gpuTotalBytes: capacity,
    maxContext,
    fits: capacity == null ? null : totalBytes <= capacity,
    note: "Estimate: disk weight size, layer-proportional offload and a compute allowance (512 MiB + 5% of GPU weights). Runtime allocation, cache padding, other GPU users and batch size can change the result. CPU memory is excluded.",
  };
}

export function memoryWarnings(input) {
  const warnings = [];
  let settings;
  try {
    settings = memorySettings(input.config);
  } catch {
    return warnings;
  }
  if (input.metadata?.contextLength > 0 && settings.context > input.metadata.contextLength)
    warnings.push(
      `Requested context ${settings.context.toLocaleString("en-US")} exceeds trained context ${input.metadata.contextLength.toLocaleString("en-US")}; output quality may degrade.`,
    );
  const estimate = estimateMemory(input);
  if (estimate.status === "estimated" && estimate.offloadedFraction === 1 && estimate.fits === false)
    warnings.push(
      `Estimated GPU memory ${(estimate.totalBytes / GiB).toFixed(2)} GiB exceeds measured capacity ${(estimate.gpuTotalBytes / GiB).toFixed(2)} GiB with full offload. Reduce context or GPU layers. This estimate does not block launch.`,
    );
  return warnings;
}
