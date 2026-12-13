import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Sampling is shared by all connected dashboards, including overlapping requests.
export function optionalMeasurement(read) {
  try {
    const value = read();
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function gpuMeasurement(value) {
  return typeof value === "string" && value.trim() ? optionalMeasurement(() => Number(value)) : null;
}

export function cachedSampler(sample, ttlMs, now = Date.now) {
  let value;
  let expires = 0;
  let pending;
  const read = async () => {
    if (value !== undefined && now() < expires) return value;
    if (!pending) {
      const request = Promise.resolve()
        .then(sample)
        .then((next) => {
          if (pending === request) {
            value = next;
            expires = now() + ttlMs;
          }
          return next;
        })
        .finally(() => {
          if (pending === request) pending = undefined;
        });
      pending = request;
    }
    return pending;
  };
  // Existing callers can finish, but their results no longer belong to the current configuration.
  read.clear = () => {
    pending = undefined;
    value = undefined;
    expires = 0;
  };
  return read;
}

export function createCpuSampler() {
  let previous;
  return (cpus) => {
    const current = cpus.reduce(
      (sum, cpu) => ({ idle: sum.idle + cpu.times.idle, total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0) }),
      { idle: 0, total: 0 },
    );
    const delta = previous ? current.total - previous.total : 0;
    const busy = delta > 0 ? Math.max(0, Math.min(100, 100 * (1 - (current.idle - previous.idle) / delta))) : null;
    previous = current;
    return busy == null ? null : Math.round(busy);
  };
}

// Free pages alone exclude the macOS file cache. Count physical anonymous,
// wired and compressed pages, without counting the compressed originals twice.
export function macMemoryUsed(stats, total) {
  const pageSize = Number(stats.match(/page size of (\d+) bytes/)?.[1]);
  const pages = ["Anonymous pages", "Pages wired down", "Pages occupied by compressor"].map((label) =>
    Number(stats.match(new RegExp("^" + label + ":\\s+(\\d+)", "m"))?.[1]),
  );
  const bytes = pageSize * pages.reduce((sum, count) => sum + count, 0);
  return Number.isSafeInteger(bytes) && bytes > 0 && bytes <= total ? bytes : null;
}

// The kernel's amdgpu driver exposes memory in bytes and utilization as a percentage.
// Keep missing readings null. An installed GPU with no counters is not a CPU-only host.
export async function fallbackGpuTelemetry(root = "/sys/class/drm") {
  const cards = (await readdir(root).catch(() => [])).filter((entry) => /^card\d+$/.test(entry)).sort();
  const gpus = [];
  for (const card of cards) {
    const read = (file) =>
      readFile(join(root, card, "device", file), "utf8")
        .then((value) => value.trim())
        .catch(() => null);
    if ((await read("vendor")) !== "0x1002") continue;
    const [product, total, used, utilization] = await Promise.all(
      ["product_name", "mem_info_vram_total", "mem_info_vram_used", "gpu_busy_percent"].map(read),
    );
    const mib = (bytes) => (gpuMeasurement(bytes) == null ? null : Number(bytes) / 1024 ** 2);
    gpus.push({
      index: gpus.length,
      vendor: "AMD",
      name: product || "AMD GPU",
      utilization: gpuMeasurement(utilization),
      memoryTotalMiB: mib(total),
      memoryUsedMiB: mib(used),
      temperatureC: null,
      powerDrawW: null,
      powerLimitW: null,
    });
  }
  return gpus.length ? gpus : null;
}
