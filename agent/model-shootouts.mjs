import { createHash, randomUUID } from "node:crypto";

const ACTIVE_STATES = new Set(["preparing", "launching", "benchmarking", "restoring"]);

function problem(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

export function summarizeShootoutRun(run) {
  const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
  const rates = (key) =>
    run.results.map((result) => result.timings?.[key]).filter((value) => Number.isFinite(value) && value > 0);
  const durations = run.results
    .map((result) => result.durationMs)
    .filter((value) => Number.isFinite(value) && value >= 0);
  return {
    generationTokensPerSecond: mean(rates("predicted_per_second")),
    promptTokensPerSecond: mean(rates("prompt_per_second")),
    meanAnswerMs: mean(durations),
  };
}

export function createModelShootouts({
  store,
  available,
  baseline,
  prepare,
  launch,
  runBenchmark,
  recording,
  scheduler,
}) {
  let active = null;
  const save = (job) =>
    store.update((state) => {
      state.shootoutJobs = [
        structuredClone(job),
        ...(state.shootoutJobs ?? []).filter((item) => item.id !== job.id),
      ].slice(0, 50);
    });

  async function restore(job, backgroundLease) {
    job.outcome = job.status;
    job.status = "restoring";
    try {
      await save(job);
    } catch (error) {
      job.persistenceError = error.message;
    }
    try {
      if (backgroundLease) await backgroundLease.runCleanup(() => launch(job.baseline.config));
      else await launch(job.baseline.config);
      job.restored = true;
      job.status = job.outcome;
    } catch (error) {
      job.restored = false;
      job.restoreError = error.message;
      job.status = "restore_failed";
    }
    // The run snapshots retain the questions; keep only a digest in job history.
    if (scheduler) job.waitingForForeground = false;
    delete job.suiteSnapshot;
    job.finishedAt = new Date().toISOString();
    await save(job);
  }

  return {
    current: () => active?.id ?? null,
    foregroundConfig: () => (active?.baseline?.config ? structuredClone(active.baseline.config) : null),
    cancel(id) {
      if (active?.id !== id) throw problem("No matching active model shootout", 404);
      active.controller.abort(new Error("Cancelled by user"));
    },
    async start(body) {
      if (!body || typeof body !== "object") throw problem("Choose a suite and 2 to 4 models");
      if (active || !available())
        throw problem("Wait for the active launch, tuning, benchmark, or settings restore", 409);
      if (!Array.isArray(body.models) || body.models.length < 2 || body.models.length > 4)
        throw problem("Choose 2 to 4 models");
      if (
        body.models.some((path) => typeof path !== "string" || !path.trim()) ||
        new Set(body.models).size !== body.models.length
      )
        throw problem("Choose distinct model paths");
      if (typeof body.suiteId !== "string" || !body.suiteId) throw problem("Choose a benchmark suite");
      const capture = recording();
      if (!capture.capturePrompts || !capture.captureBackend)
        throw problem(
          "Enable prompt and backend recording in Settings so shootout answers and configurations can be compared",
          409,
        );
      const controller = new AbortController();
      const job = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        status: "preparing",
        results: [],
        models: [],
        generation: { temperature: 0 },
        restored: null,
        ...(scheduler
          ? {
              waitingForForeground: false,
              scheduling: { policy: "foreground-first", checkpoint: "between-answers", resumes: 0 },
            }
          : {}),
      };
      active = { id: job.id, controller };
      let backgroundLease;
      try {
        if (scheduler)
          backgroundLease = await scheduler.acquireBackground({
            id: job.id,
            kind: "shootout",
            label: "Model shootout",
            signal: controller.signal,
          });
        controller.signal.throwIfAborted();
        const state = await store.load();
        const selectedSuite = state.benchmarkSuites.find((suite) => suite.id === body.suiteId);
        if (!selectedSuite) throw problem("Unknown benchmark suite", 404);
        job.suiteSnapshot = structuredClone(selectedSuite);
        job.suiteId = job.suiteSnapshot.id;
        job.suiteName = job.suiteSnapshot.name;
        job.suiteFingerprint = createHash("sha256").update(JSON.stringify(job.suiteSnapshot)).digest("hex");
        job.baseline = await baseline();
        active.baseline = structuredClone(job.baseline);
        job.sharedProfile = {
          context: body.context ?? Math.min(job.baseline.config.context, 8192),
          gpuLayers: body.gpuLayers ?? job.baseline.config.gpuLayers,
          extraArgs: [],
        };
        for (const path of body.models) job.models.push(await prepare(path, job.baseline.config, job.sharedProfile));
        if (new Set(job.models.map((model) => model.path)).size !== job.models.length)
          throw problem("Choose distinct indexed models");
        await save(job);
      } catch (error) {
        backgroundLease?.release();
        active = null;
        throw error;
      }
      const execute = async () => {
        try {
          for (let index = 0; index < job.models.length; index++) {
            controller.signal.throwIfAborted();
            const model = job.models[index];
            const result = { index, modelPath: model.path, name: model.name, status: "launching", runId: null };
            job.results.push(result);
            job.currentIndex = index;
            job.status = "launching";
            await save(job);
            try {
              if (backgroundLease) {
                const resumed = await backgroundLease.checkpoint({
                  signal: controller.signal,
                  resume: async () => {},
                  onWaiting: async (waiting) => {
                    job.waitingForForeground = waiting;
                    await save(job);
                  },
                });
                if (resumed) job.scheduling.resumes++;
              }
              await launch(model.config);
              controller.signal.throwIfAborted();
              job.status = "benchmarking";
              result.status = "benchmarking";
              await save(job);
              const run = await runBenchmark(
                { suiteId: job.suiteId, temperature: 0 },
                (progress) => {
                  if (progress.runId && !result.runId) {
                    result.runId = progress.runId;
                    void save(job).catch((error) => console.error("Unable to save shootout progress", error));
                  }
                  if (typeof progress.waitingForForeground === "boolean") {
                    job.waitingForForeground = progress.waitingForForeground;
                    void save(job).catch((error) =>
                      console.error("Unable to save shootout scheduling progress", error),
                    );
                  }
                },
                {
                  suiteSnapshot: job.suiteSnapshot,
                  shootoutId: job.id,
                  candidateIndex: index,
                  expectedModelPath: model.path,
                  expectedModelFile: model.file,
                  signal: controller.signal,
                  ...(backgroundLease ? { backgroundLease, resume: () => launch(model.config) } : {}),
                },
              );
              result.runId = run.id;
              result.status = run.status;
              result.score = run.score;
              result.scoredCount = run.scoredCount;
              result.answerCount = run.results.length;
              result.metrics = summarizeShootoutRun(run);
              if (run.scheduling) {
                result.scheduling = structuredClone(run.scheduling);
                job.scheduling.resumes += run.scheduling.resumes;
              }
              if (run.error) result.error = run.error;
              if (run.status === "cancelled") throw controller.signal.reason ?? new Error("Cancelled by user");
            } catch (error) {
              result.status = controller.signal.aborted ? "cancelled" : "failed";
              result.error = error.message;
              if (controller.signal.aborted) throw error;
            }
            await save(job);
          }
          job.status = job.results.every((result) => result.status === "completed")
            ? "completed"
            : "completed_with_errors";
        } catch (error) {
          job.status = controller.signal.aborted ? "cancelled" : "failed";
          job.error = error.message;
        } finally {
          try {
            await restore(job, backgroundLease);
          } finally {
            backgroundLease?.release();
            active = null;
          }
        }
      };
      void execute().catch((error) => {
        backgroundLease?.release();
        active = null;
        console.error("Model shootout failed to save its outcome", error);
      });
      return structuredClone(job);
    },
    async recover() {
      if (active) return;
      active = { id: "recovering", controller: new AbortController() };
      let backgroundLease;
      try {
        if (scheduler)
          backgroundLease = await scheduler.acquireBackground({
            id: "shootout-recovery",
            kind: "recovery",
            label: "Restore interrupted shootout",
          });
        const job = (await store.load()).shootoutJobs?.find((item) => ACTIVE_STATES.has(item.status));
        if (!job) return;
        active.id = job.id;
        active.baseline = structuredClone(job.baseline);
        job.status = "interrupted";
        job.error = "Orbit restarted during the shootout. Completed candidate runs are retained.";
        // The baseline was persisted before the first model switch.
        await restore(job, backgroundLease);
      } finally {
        backgroundLease?.release();
        active = null;
      }
    },
  };
}
