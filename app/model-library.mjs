import { estimateMemory } from "./memory-plan.mjs";

export const MODEL_SORTS = [
  { id: "name", label: "Name" },
  { id: "recent-launch", label: "Recently launched" },
  { id: "modified", label: "Recently modified" },
  { id: "size", label: "Largest first" },
  { id: "score", label: "Best benchmark score" },
];

const fileName = (value) => (typeof value === "string" ? (value.split("/").at(-1) ?? value) : "");

// Latest successful launch time per model path.
export function launchTimes(jobs) {
  const times = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (job?.status !== "ready" || typeof job.modelPath !== "string") continue;
    const at = Date.parse(job.finishedAt ?? job.createdAt);
    if (Number.isFinite(at) && at > (times.get(job.modelPath) ?? 0)) times.set(job.modelPath, at);
  }
  return times;
}

// Best completed score per model; runs record a path or a file name.
export function bestScores(runs, models) {
  const scores = new Map();
  for (const run of Array.isArray(runs) ? runs : []) {
    if (run?.status !== "completed" || typeof run.score !== "number" || !Number.isFinite(run.score)) continue;
    const model = models.find((item) => item.path === run.model || fileName(item.path) === fileName(run.model));
    if (!model) continue;
    const best = scores.get(model.path);
    if (!best || run.score > best.score)
      scores.set(model.path, { score: run.score, suiteName: run.suiteName, runId: run.id });
  }
  return scores;
}

export function sortModels(models, sort, { launches = new Map(), scores = new Map() } = {}) {
  const byName = (a, b) => a.name.localeCompare(b.name);
  const sorted = [...models];
  if (sort === "size") sorted.sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0) || byName(a, b));
  else if (sort === "modified")
    sorted.sort(
      (a, b) => (Date.parse(b.modifiedAt ?? "") || 0) - (Date.parse(a.modifiedAt ?? "") || 0) || byName(a, b),
    );
  else if (sort === "recent-launch")
    sorted.sort((a, b) => (launches.get(b.path) ?? 0) - (launches.get(a.path) ?? 0) || byName(a, b));
  else if (sort === "score")
    sorted.sort((a, b) => (scores.get(b.path)?.score ?? -1) - (scores.get(a.path)?.score ?? -1) || byName(a, b));
  else sorted.sort(byName);
  return sorted;
}

// The weights alone; KV cache and compute buffers need more, so "fits" is a lower bound.
export function vramFit(sizeBytes, gpuTotalMiB, plan = {}) {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || !Number.isFinite(gpuTotalMiB) || gpuTotalMiB <= 0) return null;
  const estimate = estimateMemory({ ...plan, sizeBytes, gpuTotalBytes: gpuTotalMiB * 1024 ** 2 });
  if (estimate.status === "estimated") {
    const ratio = estimate.totalBytes / estimate.gpuTotalBytes;
    return {
      level: ratio > 1 ? "exceeds" : ratio > 0.85 ? "tight" : "fits",
      label: ratio > 1 ? "Estimate exceeds VRAM" : ratio > 0.85 ? "Estimated tight fit" : "Estimated fit",
      detail: `Weights + KV (${estimate.context.toLocaleString("en-US")} context, ${estimate.cacheTypeK}/${estimate.cacheTypeV}) + compute allowance use ${Math.round(ratio * 100)}% of GPU memory at ${Math.round(estimate.offloadedFraction * 100)}% layer offload. Runtime allocation can differ.`,
    };
  }
  const ratio = sizeBytes / (gpuTotalMiB * 1024 * 1024);
  const reason = ` Weights only; KV estimate unavailable. ${estimate.reason}`;
  if (ratio <= 0.85)
    return {
      level: "fits",
      label: "Weights fit",
      detail: `Weights use ${Math.round(ratio * 100)}% of GPU memory.${reason}`,
    };
  if (ratio <= 1)
    return {
      level: "tight",
      label: "Tight weights fit",
      detail: `Weights use ${Math.round(ratio * 100)}% of GPU memory; long contexts may not fit.${reason}`,
    };
  return {
    level: "exceeds",
    label: "Partial offload",
    detail: `Weights are ${ratio.toFixed(1)}× GPU memory. Some layers must run on the CPU, which is slower.${reason}`,
  };
}
