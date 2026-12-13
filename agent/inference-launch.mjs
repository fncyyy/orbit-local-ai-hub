import { parseLaunchArguments, quoteLaunchArgument } from "./launch-arguments.mjs";
export { parseLaunchArguments, quoteLaunchArgument };
import { displayArguments, requirePublicArguments } from "./credentials.mjs";
import { launchHost } from "./inference-endpoint.mjs";
import { httpError } from "./http-error.mjs";
import { isAbsolute } from "node:path";
import { launchCapabilities, stripCapabilityArguments } from "./launch-capabilities.mjs";

const MANAGED_FLAGS = new Set([
  "-m",
  "--model",
  "-c",
  "--ctx-size",
  "-ngl",
  "--n-gpu-layers",
  "-t",
  "--threads",
  "-tb",
  "--threads-batch",
  "-b",
  "--batch-size",
  "-ub",
  "--ubatch-size",
  "--host",
  "--port",
  "--flash-attn",
  "--mmap",
  "--parallel",
  "-np",
  "--embedding",
  "--embeddings",
  "--no-mmap",
  "--cont-batching",
  "--no-cont-batching",
  "--metrics",
]);

function integer(value, name, minimum, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw httpError(400, `${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return number;
}

function ensureNoManagedFlags(extraArgs) {
  for (const argument of extraArgs) {
    const flag = argument.split("=", 1)[0];
    if (MANAGED_FLAGS.has(flag)) {
      throw httpError(400, `${flag} is controlled by the launch form; remove it from Additional arguments`);
    }
  }
}

export function createLlamaLaunchConfig(body, current, port) {
  const modelPath = typeof body.modelPath === "string" ? body.modelPath.trim() : "";
  if (!isAbsolute(modelPath) || !modelPath.toLowerCase().endsWith(".gguf")) {
    throw httpError(400, "Select an absolute GGUF model path from Orbit's model library");
  }
  port = integer(port, "Port", 1, 65535);
  const context = integer(body.context, "Context size", 512, 1_048_576);
  const gpuLayers = integer(body.gpuLayers, "GPU layers", -1, 999);
  const threads = integer(body.threads, "CPU threads", 1, 256);
  const batch = integer(body.batch, "Batch size", 32, 8192);
  const microBatch = integer(body.microBatch, "Micro-batch size", 1, batch);
  const host = launchHost(body.host ?? configuredHost(current));
  let extraArgs = Array.isArray(body.extraArgs) ? body.extraArgs.map(String) : parseLaunchArguments(body.extra);
  const legacy = launchCapabilities({ args: [...(body.args ?? []), ...extraArgs] });
  const parallel = integer(body.parallel ?? legacy.slots, "Parallel slots", 1, 8);
  const embeddings = body.embeddings ?? legacy.embeddings;
  if (typeof embeddings !== "boolean") throw httpError(400, "Embeddings must be a boolean");
  // Old snapshots stored these flags in extras. Preserve their meaning until a
  // caller supplies the dedicated fields; new duplicate flags are rejected.
  if (body.parallel === undefined && body.embeddings === undefined) extraArgs = stripCapabilityArguments(extraArgs);
  ensureNoManagedFlags(extraArgs);
  requirePublicArguments(extraArgs);
  if (!current?.executable || !isAbsolute(current.executable)) throw httpError(409, "The llama.cpp executable is not configured");
  if (!current?.workingDirectory || !isAbsolute(current.workingDirectory)) throw httpError(409, "The llama.cpp working directory is not configured");

  const args = [
    "--model",
    modelPath,
    "--n-gpu-layers",
    gpuLayers === -1 ? "all" : String(gpuLayers),
    "--ctx-size",
    String(context),
    "--host",
    host,
    "--port",
    String(port),
    "-t",
    String(threads),
    "-tb",
    String(threads),
    "-b",
    String(batch),
    "-ub",
    String(microBatch),
    "--flash-attn",
    body.flashAttention === false ? "off" : "on",
    ...(body.memoryMap === false ? ["--no-mmap"] : []),
    ...(body.continuousBatching === false ? [] : ["--cont-batching"]),
    ...(body.metrics === true ? ["--metrics"] : []),
    "--parallel",
    String(parallel),
    ...(embeddings ? ["--embedding"] : []),
    ...extraArgs,
  ];
  return {
    version: 1,
    executable: current.executable,
    workingDirectory: current.workingDirectory,
    modelPath,
    host,
    port,
    context,
    gpuLayers,
    threads,
    batch,
    microBatch,
    parallel,
    embeddings,
    flashAttention: body.flashAttention !== false,
    memoryMap: body.memoryMap !== false,
    continuousBatching: body.continuousBatching !== false,
    metrics: body.metrics === true,
    extraArgs,
    args,
    updatedAt: new Date().toISOString(),
  };
}

// Keeps a snapshot's model and tuning but runs it on another stack's executable and port.
export function rebaseLaunchConfig(value, target, port) {
  // Without structured extras, rebuilding would silently drop flags such as --mmproj.
  if (!Array.isArray(value.extraArgs)) throw httpError(409, "This snapshot predates structured launch settings; capture it again");
  return createLlamaLaunchConfig({ ...value, host: configuredHost(target) }, target, port);
}

// Launch files written before the host field existed carry the bind only in args.
function configuredHost(value) {
  const hostIndex = Array.isArray(value.args) ? value.args.indexOf("--host") : -1;
  return value.host ?? (hostIndex >= 0 ? value.args[hostIndex + 1] : "127.0.0.1");
}

export function publicLaunchConfig(value) {
  const { slots, embeddings } = launchCapabilities(value);
  return {
    ...value,
    host: configuredHost(value),
    port: value.port ?? (value.args?.includes("--port") ? Number(value.args[value.args.indexOf("--port") + 1]) : undefined),
    parallel: slots,
    embeddings,
    args: displayArguments(value.args),
    extraArgs: displayArguments(stripCapabilityArguments(value.extraArgs)),
    displayCommand: [value.executable, ...displayArguments(value.args)].map(quoteLaunchArgument).join(" "),
  };
}
