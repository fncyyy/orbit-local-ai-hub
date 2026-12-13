import { extendSearch, rank, validateProfile, scoreTrial, configurationLabel } from "./optimizer.mjs";
import { httpError } from "./http-error.mjs";
import { jobHistory, restoreBaseline } from "./job-restore.mjs";
import { randomUUID } from "node:crypto";

const prompt =
  "Explain how a local language-model server processes a request, from tokenization and prompt evaluation through autoregressive decoding. Describe the roles of model weights, attention caches, batching, and CPU/GPU memory. Use concrete examples and keep writing until you have covered every stage.";
const qualityPrompt = "Reply with just the result of 23 + 19 as two digits. No explanation.";
const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const positive = (value) => (Number.isFinite(value) && value > 0 ? value : null);
export function tuningMetrics(samples) {
  const rate = (key) => mean(samples.map((sample) => positive(sample.timings?.[key])).filter((value) => value !== null));
  return {
    generationTokensPerSecond: rate("predicted_per_second"),
    promptTokensPerSecond: rate("prompt_per_second"),
    meanRequestMs: mean(samples.map((sample) => sample.durationMs)),
    measuredRequests: samples.length,
    ...scoreTrial(samples),
  };
}

export function createPerformanceTuning({ store, available, baseline, prepare, launch, complete, hardware, scheduler, inspect, stream, sampleGpu }) {
  let active = null;
  const save = jobHistory(store, "tuningJobs");
  return {
    current: () => active?.id ?? null,
    optimizing: () => !!active?.auto,
    foregroundConfig: () => (active?.baseline?.config ? structuredClone(active.baseline.config) : null),
    cancel(id) {
      if (active?.id !== id) throw httpError(404, "No matching active tuning run");
      active.controller.abort(new Error("Cancelled by user"));
    },
    async start(body) {
      if (active || !available()) throw httpError(409, "Wait for the active launch, benchmark, or settings restore");
      const auto = body.profile !== undefined;
      if (auto && body.confirmRestart !== true) throw httpError(400, "Confirm temporary restarts before optimization");
      if (!auto && (!Array.isArray(body.variants) || body.variants.length < 2 || body.variants.length > 6))
        throw httpError(400, "Choose between 2 and 6 configurations");
      const controller = new AbortController();
      const job = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        status: "preparing",
        results: [],
        workload: { prompt, temperature: 0, repetitions: 2, warmups: 1, cachePrompt: false },
        ...(scheduler ? { waitingForForeground: false, scheduling: { policy: "foreground-first", checkpoint: "between-trials", resumes: 0 } } : {}),
      };
      active = { id: job.id, controller, auto };
      let backgroundLease, machine;
      try {
        if (scheduler)
          backgroundLease = await scheduler.acquireBackground({ id: job.id, kind: "tuning", label: "Performance tuning", signal: controller.signal });
        controller.signal.throwIfAborted();
        job.baseline = await baseline();
        active.baseline = structuredClone(job.baseline);
        job.configurations = [];
        if (auto) {
          machine = await inspect();
          validateProfile(body.profile, machine, body.baselineId);
          if (!Array.isArray(job.baseline.config.extraArgs)) throw httpError(409, "Save a structured launch configuration first");
          job.profile = body.profile;
          job.skipped = [];
          job.machine = {
            signature: machine.signature,
            baselineId: machine.baselineId,
            cpu: machine.cpu,
            gpu: machine.gpu,
            serviceId: machine.serviceId,
          };
          job.workload.qualityPrompt = qualityPrompt;
          job.configurations.push(job.baseline.config);
          await extendSearch(job, machine, prepare, controller.signal);
          if (job.configurations.length < 2) throw httpError(409, job.skipped[0] ?? "No suitable alternative settings found");
        } else
          for (const variant of body.variants) {
            const change = {};
            for (const key of ["gpuLayers", "context", "batch", "microBatch"]) if (variant[key] !== undefined) change[key] = variant[key];
            job.configurations.push(await prepare({ ...job.baseline.config, ...change }));
          }
        const signatures = job.configurations.map((config) => JSON.stringify(config.args));
        if (new Set(signatures).size !== signatures.length) throw httpError(400, "Each tuning configuration must be different");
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
          const firstRound = job.configurations.length;
          for (let index = 0; index < job.configurations.length; index++) {
            controller.signal.throwIfAborted();
            job.currentIndex = index;
            job.status = "launching";
            await save(job);
            const result = {
              index,
              config: job.configurations[index],
              ...(auto ? { label: configurationLabel(job.configurations[index]), round: index < firstRound ? 1 : 2 } : {}),
              samples: [],
              highestSampledGpuMiB: null,
              hardwareSamples: 0,
              status: "running",
            };
            job.results.push(result);
            const request = async (warmup = false) => {
              const check = auto && warmup;
              const body = {
                model: job.baseline.model,
                messages: [{ role: "user", content: check ? qualityPrompt : prompt }],
                temperature: 0,
                seed: 42,
                cache_prompt: false,
                chat_template_kwargs: { enable_thinking: false },
              };
              const completion = await measureRequest(result, sampleGpu ?? (async () => (await hardware()).gpu), () =>
                auto && stream ? stream(body, controller.signal) : complete(body, controller.signal),
              );
              if (auto) {
                const text = completion.value.choices?.[0]?.message?.content?.trim();
                if (check) {
                  result.qualityPassed = /^42[.]?$/.test(text ?? "");
                  if (!result.qualityPassed) throw new Error("Warm-up accuracy check failed (expected 42).");
                } else if (!text || text.length < 40 || !["stop", "length"].includes(completion.value.choices?.[0]?.finish_reason)) {
                  throw new Error("Incomplete or empty trial response.");
                }
              }
              return completion;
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
                  await request(true);
                  result.resumeWarmups = (result.resumeWarmups ?? 0) + 1;
                  resumed = await checkpoint(() => launch(result.config));
                }
                controller.signal.throwIfAborted();
                const completion = await request(trial === 0);
                if (trial > 0)
                  result.samples.push({
                    durationMs: completion.durationMs,
                    joules: completion.joules,
                    firstTokenMs: completion.firstTokenMs ?? null,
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
              result.metrics = tuningMetrics(result.samples);
              await save(job);
            }
            if (auto && index === 0 && !rank([result], job.profile))
              throw new Error("The baseline did not pass or lacked required measurements. No recommendation.");
            if (auto && index + 1 === firstRound) await extendSearch(job, machine, prepare, controller.signal, true);
          }
          controller.signal.throwIfAborted();
          job.status = job.results.every((result) => result.status === "completed") ? "completed" : "completed_with_errors";
        } catch (error) {
          job.status = controller.signal.aborted ? "cancelled" : "failed";
          job.error = error.message;
        } finally {
          job.outcome = job.status;
          try {
            await restoreBaseline(job, backgroundLease, save, () => launch(job.baseline.config));
            if (auto && job.restored && ["completed", "completed_with_errors"].includes(job.status)) {
              job.recommendedIndex = rank(job.results, job.profile)?.index ?? null;
            }
            await save(job);
          } finally {
            backgroundLease?.release();
            active = null;
          }
        }
      };
      void execute().catch((error) => {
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
          backgroundLease = await scheduler.acquireBackground({ id: "tuning-recovery", kind: "recovery", label: "Restore interrupted tuning" });
        const state = await store.load();
        const job = state.tuningJobs?.find((item) => ["preparing", "launching", "measuring", "restoring"].includes(item.status));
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

// Bound the integral to the measured request. Missing samples invalidate energy, never speed.
async function measureRequest(result, read, complete) {
  const watts = [];
  let pending;
  function sample() {
    if (pending) return pending;
    pending = Promise.resolve()
      .then(read)
      .catch(() => null)
      .then((gpus) => {
        const cards = Array.isArray(gpus) ? gpus : [];
        const sum = (key) =>
          cards.length && cards.every((g) => Number.isFinite(g[key]) && g[key] >= 0) ? cards.reduce((n, g) => n + g[key], 0) : null;
        const used = sum("memoryUsedMiB");
        if (used !== null) {
          result.highestSampledGpuMiB = Math.max(result.highestSampledGpuMiB ?? 0, used);
          result.hardwareSamples++;
        }
        for (const { temperatureC } of cards)
          if (Number.isFinite(temperatureC)) result.peakTemperatureC = Math.max(result.peakTemperatureC ?? 0, temperatureC);
        watts.push({ time: performance.now(), power: sum("powerDrawW"), cards: cards.length });
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }
  await sample();
  const start = performance.now();
  const timer = setInterval(sample, 500);
  let response;
  try {
    response = await complete();
  } finally {
    clearInterval(timer);
    await pending;
  }
  await sample();
  const duration = response.durationMs;
  let joules = 0;
  watts[0].time = start;
  for (let i = 1; i < watts.length; i++) {
    const a = watts[i - 1],
      b = watts[i];
    if (a.power === null || b.power === null || a.cards !== b.cards || b.time - a.time > 2500) return { ...response, joules: null };
    const ms = Math.min(duration, b.time - start) - Math.min(duration, a.time - start);
    joules += ((a.power + b.power) * ms) / 2000;
  }
  return { ...response, joules: joules > 0 && watts.at(-1).time - start >= duration - 2 ? joules : null };
}
