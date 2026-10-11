import { migratePresetCapabilities } from "./preset-capabilities.mjs";

export const PRESET_FIELDS = [
  ["parallel", "Parallel slots"],
  ["embeddings", "Embeddings"],
  ["context", "Context size"],
  ["gpuLayers", "GPU layers"],
  ["threads", "CPU threads"],
  ["batch", "Batch"],
  ["microBatch", "Micro-batch"],
  ["host", "Bind address"],
  ["flashAttention", "Flash attention"],
  ["memoryMap", "Memory map"],
  ["continuousBatching", "Continuous batching"],
  ["metrics", "Metrics endpoint"],
  ["extra", "Additional arguments"],
];

const shown = (value) => (typeof value === "boolean" ? (value ? "on" : "off") : value === "" ? "none" : String(value));

// Only fields a preset actually sets, with a valid type, are applied and listed.
export function applicablePreset(settings) {
  const next = {};
  if (!settings || typeof settings !== "object") return next;
  settings = migratePresetCapabilities(settings);
  for (const [key] of PRESET_FIELDS) {
    const value = settings[key];
    if (["embeddings", "flashAttention", "memoryMap", "continuousBatching", "metrics"].includes(key)) {
      if (typeof value === "boolean") next[key] = value;
    } else if (["host", "extra"].includes(key)) {
      if (typeof value === "string") next[key] = value.trim();
    } else if (value !== undefined && value !== null && value !== "" && Number.isFinite(Number(value)))
      next[key] = Number(value);
  }
  return next;
}

export function presetDiff(current, settings) {
  const next = applicablePreset(settings);
  return PRESET_FIELDS.filter(([key]) => key in next && next[key] !== current[key]).map(([key, label]) => ({
    key,
    label,
    from: shown(current[key]),
    to: shown(next[key]),
  }));
}
