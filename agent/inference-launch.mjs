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
    throw Object.assign(new Error(`${name} must be an integer between ${minimum} and ${maximum}`), { status: 400 });
  }
  return number;
}

function launchHost(value) {
  const host = typeof value === "string" ? value.trim() : "";
  if (host === "0.0.0.0" || host === "127.0.0.1") return host;
  const octets = host.split(".").map(Number);
  const tailscaleIpv4 =
    octets.length === 4 &&
    octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) &&
    octets[0] === 100 &&
    octets[1] >= 64 &&
    octets[1] <= 127;
  if (tailscaleIpv4) return host;
  throw Object.assign(new Error("Bind address must be 127.0.0.1, 0.0.0.0 or a Tailscale IPv4 address"), {
    status: 400,
  });
}

export function parseLaunchArguments(commandLine) {
  const words = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const character of String(commandLine ?? "")) {
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current) {
        words.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (escaped || quote)
    throw Object.assign(new Error("Additional arguments contain an unfinished escape or quote"), { status: 400 });
  if (current) words.push(current);
  return words;
}

function ensureNoManagedFlags(extraArgs) {
  for (const argument of extraArgs) {
    const flag = argument.split("=", 1)[0];
    if (MANAGED_FLAGS.has(flag)) {
      throw Object.assign(new Error(`${flag} is controlled by the launch form; remove it from Additional arguments`), {
        status: 400,
      });
    }
  }
}

export function createLlamaLaunchConfig(body, current, port) {
  const modelPath = typeof body.modelPath === "string" ? body.modelPath.trim() : "";
  if (!isAbsolute(modelPath) || !modelPath.toLowerCase().endsWith(".gguf")) {
    throw Object.assign(new Error("Select an absolute GGUF model path from Orbit's model library"), { status: 400 });
  }
  const context = integer(body.context, "Context size", 512, 1_048_576);
  const gpuLayers = integer(body.gpuLayers, "GPU layers", -1, 999);
  const threads = integer(body.threads, "CPU threads", 1, 256);
  const batch = integer(body.batch, "Batch size", 32, 8192);
  const microBatch = integer(body.microBatch, "Micro-batch size", 1, batch);
  // Older launch files carry the bind address only in args; inherit it so an update keeps the same exposure.
  const host = launchHost(body.host ?? configuredHost(current ?? {}));
  let extraArgs = Array.isArray(body.extraArgs) ? body.extraArgs.map(String) : parseLaunchArguments(body.extra);
  const legacy = launchCapabilities({ args: [...(body.args ?? []), ...extraArgs] });
  const parallel = integer(body.parallel ?? legacy.slots, "Parallel slots", 1, 8);
  const embeddings = body.embeddings ?? legacy.embeddings;
  if (typeof embeddings !== "boolean") throw Object.assign(new Error("Embeddings must be a boolean"), { status: 400 });
  // Old snapshots stored these flags in extras. Preserve their meaning until a
  // caller supplies the dedicated fields; new duplicate flags are rejected.
  if (body.parallel === undefined && body.embeddings === undefined) extraArgs = stripCapabilityArguments(extraArgs);
  ensureNoManagedFlags(extraArgs);
  if (!current?.executable || !isAbsolute(current.executable))
    throw Object.assign(new Error("The llama.cpp executable is not configured"), { status: 409 });
  if (!current?.workingDirectory || !isAbsolute(current.workingDirectory))
    throw Object.assign(new Error("The llama.cpp working directory is not configured"), { status: 409 });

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

export function quoteLaunchArgument(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:=+,-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`;
}

function configuredHost(value) {
  const hostIndex = Array.isArray(value.args) ? value.args.indexOf("--host") : -1;
  return value.host ?? (hostIndex >= 0 ? value.args[hostIndex + 1] : "127.0.0.1");
}

export function publicLaunchConfig(value) {
  return {
    ...value,
    host: configuredHost(value),
    parallel: launchCapabilities(value).slots,
    embeddings: launchCapabilities(value).embeddings,
    extraArgs: stripCapabilityArguments(value.extraArgs),
    displayCommand: [value.executable, ...(value.args ?? [])].map(quoteLaunchArgument).join(" "),
  };
}
