const text = (value, fallback = "", length = 160) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, length) || fallback : fallback;
const filename = (value, fallback) => text(typeof value === "string" ? value.split(/[\\/]/).at(-1) : null, fallback);
const rows = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
const active = new Set([
  "preparing",
  "restarting",
  "loading",
  "queued",
  "downloading",
  "verifying",
  "running",
  "launching",
  "benchmarking",
  "measuring",
  "restoring",
]);
const outcomes = {
  ready: { label: "ready", kind: "success" },
  completed: { label: "completed", kind: "success" },
  completed_with_errors: { label: "completed with errors", kind: "warning" },
  failed: { label: "failed", kind: "warning" },
  interrupted: { label: "interrupted", kind: "warning" },
  cancelled: { label: "cancelled", kind: "info" },
  restore_failed: { label: "restoration failed", kind: "warning" },
};

function timestamp(...values) {
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

// Deliberately whitelist metadata: persisted runs also contain answers, prompts,
// launch arguments, remote URLs, and logs that do not belong in this summary.
export function sessionActivity(state = {}) {
  const events = [];
  const observations = [];
  const seen = new Set();
  const add = (source, item, at, kind, title, detail, page, target = events) => {
    const id = text(item.id);
    if (!id || !at || seen.has(`${source}:${id}`)) return;
    seen.add(`${source}:${id}`);
    target.push({ id: `${source}:${id}`, at, kind, title: text(title), detail: text(detail, "", 220), page });
  };
  for (const item of rows(state.healthEvents)) {
    if (!text(item.title)) continue;
    const kind =
      item.kind === "warning" ? "warning" : item.kind === "recovery" || item.recovered === true ? "success" : "info";
    add(
      "health",
      item,
      timestamp(item.at),
      kind,
      item.title,
      item.detail,
      "Services",
      item.kind === "observation" ? observations : events,
    );
  }
  const jobs = (source, values, label, detail, page) => {
    for (const item of rows(values)) {
      const outcome = outcomes[item.status];
      if (!outcome && !active.has(item.status)) continue;
      add(
        source,
        item,
        timestamp(item.finishedAt, item.createdAt),
        outcome?.kind ?? "info",
        `${label}: ${outcome?.label ?? item.status}`,
        detail(item),
        page,
      );
    }
  };
  jobs("launch", state.launchJobs, "Model launch", (item) => filename(item.modelPath, "Model launch"), "Inference");
  jobs("download", state.downloadJobs, "Model download", (item) => filename(item.filename, "Model download"), "Models");
  jobs(
    "benchmark",
    rows(state.benchmarkRuns).filter((item) => !item.shootoutId),
    "Benchmark",
    (item) => {
      const suite = text(item.suiteName, "Benchmark suite");
      return `${suite} · ${filename(item.model, "Model not recorded")}`;
    },
    "Results",
  );
  const restoreDetail = (item) =>
    item.restored === true
      ? "Original model configuration restored."
      : item.restored === false
        ? "Original configuration could not be restored. Check Inference."
        : "";
  jobs(
    "shootout",
    state.shootoutJobs,
    "Model shootout",
    (item) => `${text(item.suiteName, "Benchmark suite")} ${restoreDetail(item)}`.trim(),
    "Benchmarks",
  );
  jobs(
    "judge",
    state.judgeJobs,
    "Model judging",
    (item) => `${text(item.alias, "Judge model")} · model opinions. ${restoreDetail(item)}`.trim(),
    "Results",
  );
  jobs(
    "tuning",
    state.tuningJobs,
    "Performance tuning",
    (item) => restoreDetail(item) || "Model configuration comparison.",
    "Inference",
  );
  return (events.length ? events : observations)
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
    .slice(0, 8);
}
