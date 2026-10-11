import { randomUUID } from "node:crypto";

const prompt =
  "Explain how a local language-model server processes a request, from tokenization and prompt evaluation through autoregressive decoding. Describe the roles of model weights, attention caches, batching, and CPU/GPU memory. Use concrete examples and keep writing until you have covered every stage.";
const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const positive = (value) => (Number.isFinite(value) && value > 0 ? value : null);
export function tuningMetrics(samples) {
  const rate = (key) =>
    mean(samples.map((sample) => positive(sample.timings?.[key])).filter((value) => value !== null));
  return {
    generationTokensPerSecond: rate("predicted_per_second"),
    promptTokensPerSecond: rate("prompt_per_second"),
    meanRequestMs: mean(samples.map((sample) => sample.durationMs)),
    measuredRequests: samples.length,
  };
}

export function createPerformanceTuning({
  store,
  available,
  baseline,
  prepare,
  launch,
  complete,
  hardware,
  scheduler,
}) {
  let active = null;
  const save = (job) =>
    store.update((state) => {
      state.tuningJobs = [structuredClone(job), ...(state.tuningJobs ?? []).filter((item) => item.id !== job.id)].slice(
        0,
        50,
      );
    });
  return {
    current: () => active?.id ?? null,
    foregroundConfig: () => (active?.baseline?.config ? structuredClone(active.baseline.config) : null),
    cancel(id) {
      if (active?.id !== id) throw Object.assign(new Error("No matching active tuning run"), { status: 404 });
      active.controller.abort(new Error("Cancelled by user"));
    },
    async start(body) {
      if (active || !available())
        throw Object.assign(new Error("Wait for the active launch, benchmark, or settings restore"), { status: 409 });
      if (!Array.isArray(body.variants) || body.variants.length < 2 || body.variants.length > 6)
        throw Object.assign(new Error("Choose between 2 and 6 configurations"), { status: 400 });
      const controller = new AbortController();
      const job = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        status: "preparing",
        results: [],
        workload: { prompt, maxTokens: 256, temperature: 0, repetitions: 2, warmups: 1, cachePrompt: false },
        ...(scheduler
          ? {
              waitingForForeground: false,
              scheduling: { policy: "foreground-first", checkpoint: "between-trials", resumes: 0 },
            }
          : {}),
      };
      active = { id: job.id, controller };
      let backgroundLease;
      try {
        if (scheduler)
          backgroundLease = await scheduler.acquireBackground({
            id: job.id,
            kind: "tuning",
            label: "Performance tuning",
            signal: controller.signal,
          });
        controller.signal.throwIfAborted();
        job.baseline = await baseline();
        active.baseline = structuredClone(job.baseline);
        job.configurations = [];
        for (const variant of body.variants) {
          const change = {};
          for (const key of ["gpuLayers", "context", "batch", "microBatch"])
            if (variant[key] !== undefined) change[key] = variant[key];
          job.configurations.push(await prepare({ ...job.baseline.config, ...change }));
        }
        const signatures = job.configurations.map((config) => JSON.stringify(config.args));
        if (new Set(signatures).size !== signatures.length)
          throw Object.assign(new Error("Each tuning configuration must be different"), { status: 400 });
        await save(job);
      } catch (error) {
        backgroundLease?.release();
        active = null;
        throw error;
      }
      const checkpoint = async (restore) => {
        if (!backgroundLease) return false;
        const resumed = await backgroundLease.checkpoint({
          signal: controller.signal,
          resume: restore,
          onWaiting: async (waiting) => {
            job.waitingForForeground = waiting;
            await save(job);
          },
        });
        if (resumed) {
          job.scheduling.resumes++;
          await save(job);
        }
        return resumed;
      };
      const execute = async () => {
        try {
          for (let index = 0; index < job.configurations.length; index++) {
            controller.signal.throwIfAborted();
            job.currentIndex = index;
            job.status = "launching";
            await save(job);
            const result = {
              index,
              config: job.configurations[index],
              samples: [],
              highestSampledGpuMiB: null,
              hardwareSamples: 0,
              status: "running",
            };
            job.results.push(result);
            let sampling = Promise.resolve();
            let samplingBusy = false;
            const sample = () => {
              if (samplingBusy) return sampling;
              samplingBusy = true;
              sampling = hardware()
                .then((value) => {
                  if (Array.isArray(value.gpu)) {
                    const used = value.gpu.map((gpu) => gpu.memoryUsedMiB).filter(Number.isFinite);
                    if (used.length) {
                      result.highestSampledGpuMiB = Math.max(
                        result.highestSampledGpuMiB ?? 0,
                        used.reduce((sum, bytes) => sum + bytes, 0),
                      );
                      result.hardwareSamples++;
                    }
                  }
                })
                .catch(() => {})
                .finally(() => {
                  samplingBusy = false;
                });
              return sampling;
            };
            const request = async () => {
              await sample();
              const timer = setInterval(sample, 1000);
              try {
                return await complete(
                  {
                    model: job.baseline.model,
                    messages: [{ role: "user", content: prompt }],
                    temperature: 0,
                    seed: 42,
                    max_tokens: 256,
                    cache_prompt: false,
                    chat_template_kwargs: { enable_thinking: false },
                  },
                  controller.signal,
                );
              } finally {
                clearInterval(timer);
                await sampling;
              }
            };
            try {
              // A candidate-boundary handoff need not reload the old candidate:
              // the next operation under this lease installs the new one.
              await checkpoint(async () => {});
              await launch(result.config); // Finish health verification even if cancellation arrives during loading.
              controller.signal.throwIfAborted();
              job.status = "measuring";
              await save(job);
              for (let trial = 0; trial < 3; trial++) {
                controller.signal.throwIfAborted();
                let resumed = await checkpoint(() => launch(result.config));
                // Reloads invalidate the candidate's warmup. Repeat it without
                // counting it as a measured trial, and yield again if necessary.
                while (resumed && trial > 0) {
                  await request();
                  result.resumeWarmups = (result.resumeWarmups ?? 0) + 1;
                  resumed = await checkpoint(() => launch(result.config));
                }
                controller.signal.throwIfAborted();
                const completion = await request();
                if (trial > 0)
                  result.samples.push({
                    durationMs: completion.durationMs,
                    timings: completion.value.timings ?? null,
                    usage: completion.value.usage ?? null,
                    finishReason: completion.value.choices?.[0]?.finish_reason ?? null,
                  });
                await save(job);
              }
              result.status = "completed";
            } catch (error) {
              result.status = controller.signal.aborted ? "cancelled" : "failed";
              result.error = error.message;
              if (controller.signal.aborted) throw error;
            } finally {
              await sampling;
              result.metrics = tuningMetrics(result.samples);
              await save(job);
            }
          }
          job.status = job.results.every((result) => result.status === "completed")
            ? "completed"
            : "completed_with_errors";
        } catch (error) {
          job.status = controller.signal.aborted ? "cancelled" : "failed";
          job.error = error.message;
        } finally {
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
          if (scheduler) job.waitingForForeground = false;
          job.finishedAt = new Date().toISOString();
          try {
            await save(job);
          } finally {
            backgroundLease?.release();
            active = null;
          }
        }
      };
      void execute().catch((error) => {
        backgroundLease?.release();
        active = null;
        console.error("Tuning persistence failed", error);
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
            id: "tuning-recovery",
            kind: "recovery",
            label: "Restore interrupted tuning",
          });
        const state = await store.load();
        const job = state.tuningJobs?.find((item) =>
          ["preparing", "launching", "measuring", "restoring"].includes(item.status),
        );
        if (!job) return;
        active.id = job.id;
        active.baseline = structuredClone(job.baseline);
        try {
          await launch(job.baseline.config);
          job.restored = true;
          job.status = "interrupted";
          job.error = "Orbit restarted during tuning. Original configuration restored.";
        } catch (error) {
          job.status = "restore_failed";
          job.restored = false;
          job.restoreError = error.message;
        }
        if (Object.hasOwn(job, "waitingForForeground")) job.waitingForForeground = false;
        job.finishedAt = new Date().toISOString();
        await save(job);
      } finally {
        backgroundLease?.release();
        active = null;
      }
    },
  };
}
