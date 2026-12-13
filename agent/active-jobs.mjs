const rows = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : []);
const text = (value, fallback = "") => (typeof value === "string" && value.trim() ? value.trim().slice(0, 160) : fallback);
const filename = (value, fallback) => text(typeof value === "string" ? value.split(/[\\/]/).at(-1) : "", fallback);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const progress = (done, total, unit) => (count(done) != null && count(total) ? { done: Math.min(done, total), total, unit } : null);
const path = (kind, id, action = "cancel") => `/api/${kind}/${encodeURIComponent(id)}/${action}`;
const LAUNCH_ACTIVE = new Set(["preparing", "restarting", "loading"]);
const DOWNLOAD_ACTIVE = new Set(["queued", "downloading", "verifying"]);
const FINISHED = new Set(["completed", "failed", "cancelled", "interrupted"]);

// Summarises running work for the header tray. Only metadata is exposed:
// persisted jobs also hold prompts, answers, launch arguments and URLs.
export function activeJobs(state = {}, running = {}) {
  const jobs = [];
  const add = (job) => jobs.push({ progress: null, cancel: null, waiting: false, ...job });
  const launch = typeof running.launch === "string" ? rows(state.launchJobs).find((job) => job.id === running.launch) : running.launch;
  if (launch && LAUNCH_ACTIVE.has(launch.status))
    add({
      id: `launch:${launch.id}`,
      kind: "launch",
      title: "Model launch",
      detail: filename(launch.modelPath, "Model"),
      status: launch.status,
      startedAt: launch.createdAt,
      page: "Inference",
    });
  for (const job of rows(state.downloadJobs)) {
    if (!DOWNLOAD_ACTIVE.has(job.status)) continue;
    add({
      id: `download:${job.id}`,
      kind: "download",
      title: "Model download",
      detail: filename(job.filename, "Model file"),
      status: job.status,
      startedAt: job.createdAt,
      page: "Models",
      progress: progress(job.bytes, job.totalBytes, "bytes"),
      cancel: path("downloads", job.id),
    });
  }
  const shootout = running.shootout && rows(state.shootoutJobs).find((job) => job.id === running.shootout);
  if (shootout) {
    const done = rows(shootout.results).filter((result) => FINISHED.has(result.status)).length;
    add({
      id: `shootout:${shootout.id}`,
      kind: "shootout",
      title: "Model shootout",
      detail: text(shootout.suiteName, "Benchmark suite"),
      status: shootout.status,
      startedAt: shootout.createdAt,
      page: "Benchmarks",
      progress: progress(done, rows(shootout.models).length, "models"),
      cancel: path("shootouts", shootout.id),
      waiting: shootout.waitingForForeground === true,
    });
  }
  const benchmark = running.benchmark && rows(state.benchmarkRuns).find((run) => run.id === running.benchmark);
  if (benchmark && !benchmark.shootoutId)
    add({
      id: `benchmark:${benchmark.id}`,
      kind: "benchmark",
      title: "Benchmark",
      detail: `${text(benchmark.suiteName, "Benchmark suite")} · ${filename(benchmark.model, "model")}`,
      status: benchmark.status,
      startedAt: benchmark.createdAt,
      page: "Benchmarks",
      progress: progress(rows(benchmark.results).length, benchmark.total, "answers"),
      cancel: path("benchmarks", benchmark.id),
      waiting: benchmark.waitingForForeground === true,
    });
  const tuning = running.tuning && rows(state.tuningJobs).find((job) => job.id === running.tuning);
  if (tuning) {
    const done = rows(tuning.results).filter((result) => result.status !== "running").length;
    add({
      id: `tuning:${tuning.id}`,
      kind: "tuning",
      title: "Performance tuning",
      detail: "Measuring launch configurations",
      status: tuning.status,
      startedAt: tuning.createdAt,
      page: "Inference",
      progress: progress(done, rows(tuning.configurations).length, "configurations"),
      cancel: path("tuning", tuning.id),
      waiting: tuning.waitingForForeground === true,
    });
  }
  const check = running.check && rows(state.checkRuns).find((run) => run.id === running.check);
  if (check)
    add({
      id: `check:${check.id}`,
      kind: "check",
      title: check.kind === "doctor" ? "Compatibility check" : "Personal check",
      detail: text(check.name, "Checks"),
      status: check.status,
      startedAt: check.createdAt,
      page: "Benchmarks",
      progress: progress(check.completed, check.total, "checks"),
      cancel: path("checks/runs", check.id),
    });
  const judge = running.judge && rows(state.judgeJobs).find((job) => job.id === running.judge);
  if (judge)
    add({
      id: `judge:${judge.id}`,
      kind: "judge",
      title: "Model judging",
      detail: text(judge.alias, "Judge model"),
      status: judge.status,
      startedAt: judge.createdAt,
      page: "Results",
      progress: progress(judge.completed, judge.total, "passes"),
      cancel: path("judge", judge.id),
      waiting: judge.waitingForForeground === true,
    });
  return jobs;
}
