import { parseLaunchArguments, quoteLaunchArgument } from "./inference-launch.mjs";
import { inspectLaunchFlags } from "./launch-preflight.mjs";
import { adaptLoadFlags } from "./launch-capabilities.mjs";

const ranges = { context: [512, 1048576], gpuLayers: [-1, 999], threads: [1, 256], parallel: [1, 8], batch: [32, 8192], microBatch: [1, 8192] };
const switches = new Map([
  ["--embedding", ["embeddings", true]],
  ["--embeddings", ["embeddings", true]],
  ["--mmap", ["memoryMap", true]],
  ["--no-mmap", ["memoryMap", false]],
  ["--cont-batching", ["continuousBatching", true]],
  ["--no-cont-batching", ["continuousBatching", false]],
  ["--metrics", ["metrics", true]],
]);

// Upgrade unambiguous legacy flags. A contradictory explicit field needs a decision,
// so leave the original preset intact and report each conflicting setting.
export function migrateLaunchPreset(settings = {}, help) {
  const next = { ...settings };
  const issues = [];
  for (const [field, [min, max]] of Object.entries(ranges)) {
    if (!(field in next)) continue;
    const value = Number(next[field]);
    if ((typeof next[field] !== "string" && typeof next[field] !== "number") || !Number.isInteger(value) || value < min || value > max)
      issues.push(`${field} must be an integer from ${min} to ${max}.`);
    else next[field] = value;
  }
  if (next.microBatch > next.batch) issues.push("microBatch must be at most batch.");
  for (const field of ["embeddings", "memoryMap", "continuousBatching", "flashAttention", "metrics"]) {
    if (field in next && typeof next[field] !== "boolean") issues.push(`${field} must be on or off.`);
  }
  let raw;
  try {
    raw = Array.isArray(next.extraArgs) ? next.extraArgs.map(String) : parseLaunchArguments(next.extra);
  } catch (error) {
    return { settings, issues: [...issues, error.message] };
  }
  const remaining = [];
  for (let index = 0; index < raw.length; index++) {
    const [flag, inline] = raw[index].split(/=(.*)/s);
    let intent = inline === undefined && switches.get(flag);
    const value = inline ?? raw[index + 1];
    if (["--parallel", "-np"].includes(flag) && /^[1-8]$/.test(value)) intent = ["parallel", Number(value)];
    if (flag === "--flash-attn" && ["on", "off"].includes(value)) intent = ["flashAttention", value === "on"];
    if (flag === "--load-mode" && ["none", "mmap"].includes(value)) intent = ["memoryMap", value === "mmap"];
    if (intent) {
      const [field, setting] = intent;
      if (field in next && next[field] !== setting) issues.push(`${flag} conflicts with the saved ${field} setting.`);
      else next[field] = setting;
      if (!switches.has(flag) && inline === undefined) index++;
    } else {
      if (["--parallel", "-np"].includes(flag)) issues.push(`${flag} needs a slot count from 1 to 8.`);
      remaining.push(raw[index]);
    }
  }
  if (help) {
    const args = adaptLoadFlags(remaining, help);
    if (next.memoryMap === false) args.push(...adaptLoadFlags(["--no-mmap"], help));
    if (next.parallel > 1) args.push("--parallel", String(next.parallel));
    if (next.embeddings) args.push("--embedding");
    if (next.metrics) args.push("--metrics");
    if (next.flashAttention) args.push("--flash-attn", "on");
    issues.push(...inspectLaunchFlags(args, help));
  }
  if (remaining.length !== raw.length || Array.isArray(next.extraArgs)) {
    next.extra = remaining.map(quoteLaunchArgument).join(" ");
    delete next.extraArgs;
  }
  return { settings: issues.length ? settings : next, issues };
}

export function upgradePresets(state) {
  for (const preset of state.presets ?? []) {
    if (preset.settings && typeof preset.settings === "object") preset.settings = migrateLaunchPreset(preset.settings).settings;
  }
}
