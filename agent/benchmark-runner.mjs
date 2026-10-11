import { createHash, randomUUID } from "node:crypto";
import {
  benchmarkGenerationOptions,
  isReasoningOnlyTokenLimit,
  visibleChoiceText,
  reasoningChoiceText,
} from "./benchmark-generation.mjs";
import { scoreBenchmarkResponse } from "./benchmark-scoring.mjs";

export const recordingDefaults = { telemetry: true, capturePrompts: true, captureBackend: true };
export function recordingSettings(config = {}) {
  return Object.fromEntries(Object.keys(recordingDefaults).map((key) => [key, config[key] !== false]));
}

export function createBenchmarkRunner({
  store,
  complete,
  identity,
  sampleHardware,
  settings,
  available = () => true,
  scheduler,
  resume,
}) {
  let active = null;
  const persist = (run) =>
    store.update((state) => {
      const index = state.benchmarkRuns.findIndex((item) => item.id === run.id);
      if (index < 0) state.benchmarkRuns.unshift(structuredClone(run));
      else state.benchmarkRuns[index] = structuredClone(run);
    });
  const summarize = (run) => {
    const scored = run.results.filter((result) => Number.isFinite(result.score));
    run.scoredCount = scored.length;
    run.score = scored.length
      ? Math.round(scored.reduce((sum, result) => sum + result.score, 0) / scored.length)
      : null;
    run.summary = `${run.results.length}/${run.total} answers recorded; ${scored.length} scored. ${run.score == null ? "No scored result is available." : `Average across scored answers: ${run.score}/100.`}`;
  };
  return {
    current: () => (active ? { id: active.id, suiteId: active.suiteId } : null),
    foregroundConfig: () => (active?.model?.launch ? structuredClone(active.model.launch) : null),
    cancel(id) {
      if (!active || active.id !== id) throw Object.assign(new Error("No matching active run"), { status: 404 });
      active.controller.abort(new Error("Cancelled by user"));
    },
    async run(body, progress = () => {}, options = {}) {
      if (active || !available(options))
        throw Object.assign(new Error("A benchmark or model shootout is already running"), { status: 409 });
      const controller = new AbortController();
      const abortFromParent = () => controller.abort(options.signal.reason ?? new Error("Cancelled by user"));
      if (options.signal) {
        if (options.signal.aborted) abortFromParent();
        else options.signal.addEventListener("abort", abortFromParent, { once: true });
      }
      const id = randomUUID();
      active = { id, suiteId: body.suiteId, controller };
      let run;
      let model;
      let backgroundLease = options.backgroundLease;
      let ownsLease = false;
      let needsRestore = false;
      const restoreBackground = async () => {
        const restore = options.resume ?? (typeof resume === "function" ? () => resume(model, options) : null);
        if (!restore)
          throw new Error("Cannot resume this benchmark safely: its original launch configuration is unavailable");
        await restore();
        const actual = await identity({ ...options, expectedModelPath: model.path });
        if (actual.path !== model.path)
          throw Object.assign(
            new Error("The benchmark's original model was not restored; no further answer was recorded"),
            { status: 409 },
          );
        needsRestore = false;
      };
      try {
        if (scheduler && !backgroundLease) {
          backgroundLease = await scheduler.acquireBackground({
            id,
            kind: "benchmark",
            label: "Benchmark answers",
            signal: controller.signal,
          });
          ownsLease = true;
        }
        controller.signal.throwIfAborted();
        const state = await store.load();
        const suite = structuredClone(
          options.suiteSnapshot ??
            state.benchmarkSuites.find((item) => item.id === body.suiteId) ??
            (!body.suiteId ? state.benchmarkSuites[0] : null),
        );
        if (!suite) throw Object.assign(new Error("No benchmark suite is available"), { status: 404 });
        model = await identity(options);
        active.model = structuredClone(model);
        if (options.expectedModelPath && model.path !== options.expectedModelPath)
          throw Object.assign(
            new Error(
              `Expected ${options.expectedModelPath}, but inference reports ${model.path || "an unknown model"}`,
            ),
            { status: 409 },
          );
        const capture = recordingSettings(settings());
        run = {
          id,
          suiteId: suite.id,
          suiteName: suite.name,
          model: capture.captureBackend ? model.name : "Not recorded",
          modelSnapshot: capture.captureBackend ? model : null,
          suiteSnapshot: capture.capturePrompts
            ? suite
            : { id: suite.id, name: suite.name, source: suite.source, testIds: suite.tests.map((test) => test.id) },
          recording: capture,
          total: suite.tests.length,
          status: "running",
          score: null,
          scoredCount: 0,
          createdAt: new Date().toISOString(),
          results: [],
          summary: "Preparing benchmark",
          suiteFingerprint: createHash("sha256").update(JSON.stringify(suite)).digest("hex"),
          scoringVersion: 1,
          ...(backgroundLease
            ? {
                waitingForForeground: false,
                scheduling: { policy: "foreground-first", checkpoint: "between-answers", resumes: 0 },
              }
            : {}),
          ...(options.shootoutId ? { shootoutId: options.shootoutId, candidateIndex: options.candidateIndex } : {}),
          generation: capture.captureBackend ? { temperature: body.temperature ?? 0.2, ...suite.generation } : null,
          generationPlan: capture.captureBackend
            ? suite.tests.map((test) => ({
                testId: test.id,
                primary: benchmarkGenerationOptions(suite, test, body, 0),
                retry: benchmarkGenerationOptions(suite, test, body, 1),
              }))
            : null,
        };
        await persist(run);
        progress({ runId: id, completed: 0, total: run.total });
        for (const test of suite.tests) {
          controller.signal.throwIfAborted();
          const attempts = [];
          let completion;
          for (let attempt = 0; attempt < 2; attempt++) {
            // External runtimes have no exact launch snapshot to restore. Keep
            // their lease rather than yielding and silently resuming on a new model.
            if (backgroundLease && (model.launch || options.resume)) {
              const resumed = await backgroundLease.checkpoint({
                signal: controller.signal,
                resume: restoreBackground,
                onWaiting: async (waiting) => {
                  if (waiting) needsRestore = true;
                  run.waitingForForeground = waiting;
                  await persist(run);
                  progress({
                    runId: id,
                    completed: run.results.length,
                    total: run.total,
                    waitingForForeground: waiting,
                  });
                },
              });
              if (resumed) {
                run.scheduling.resumes++;
                await persist(run);
              }
            }
            controller.signal.throwIfAborted();
            const generation = benchmarkGenerationOptions(suite, test, body, attempt);
            completion = await complete(
              {
                ...generation,
                model: model.name,
                messages: [
                  { role: "system", content: "Follow the user's instruction carefully. Be concise." },
                  { role: "user", content: test.prompt },
                ],
              },
              controller.signal,
            );
            const choice = completion.value.choices?.[0] ?? {};
            attempts.push({
              maxTokens: generation.max_tokens,
              durationMs: completion.durationMs,
              finishReason: choice.finish_reason ?? null,
            });
            if (!isReasoningOnlyTokenLimit(choice) || attempt === 1) break;
          }
          const choice = completion.value.choices?.[0] ?? {};
          const response = visibleChoiceText(choice);
          const tokenLimited = choice.finish_reason === "length";
          const scored = tokenLimited
            ? { score: null, detail: `Output limit reached (${attempts.at(-1).maxTokens} tokens); incomplete answer.` }
            : scoreBenchmarkResponse(test, response);
          run.results.push({
            testId: test.id,
            category: test.category,
            prompt: capture.capturePrompts ? test.prompt : "",
            response: capture.capturePrompts ? response : "",
            reasoning: capture.capturePrompts ? reasoningChoiceText(choice) || null : null,
            captureOmitted: !capture.capturePrompts,
            finishReason: choice.finish_reason ?? null,
            score: scored.score,
            scoringDetail: scored.detail,
            status: tokenLimited ? "token_limit" : scored.score == null ? "unscored" : "scored",
            durationMs: attempts.reduce((sum, item) => sum + item.durationMs, 0),
            attempts: capture.captureBackend ? attempts : [],
            usage: completion.value.usage ?? null,
            timings: capture.captureBackend ? (completion.value.timings ?? null) : null,
            hardware: capture.telemetry ? await sampleHardware().catch(() => null) : null,
          });
          summarize(run);
          await persist(run);
          progress({ runId: id, completed: run.results.length, total: run.total, category: test.category });
        }
        controller.signal.throwIfAborted();
        run.status = "completed";
      } catch (error) {
        if (!run) throw error;
        run.status = controller.signal.aborted ? "cancelled" : "failed";
        run.error = error.message;
      } finally {
        if (ownsLease && backgroundLease) {
          try {
            if (needsRestore && model) await backgroundLease.runCleanup(restoreBackground);
          } catch (error) {
            if (run) {
              run.status = "failed";
              run.restoreError = error.message;
              run.error = "The benchmark ended, but its original model could not be restored safely.";
            }
          } finally {
            backgroundLease.release();
          }
        }
        if (run) {
          if (backgroundLease) run.waitingForForeground = false;
          summarize(run);
          run.finishedAt = new Date().toISOString();
          try {
            await persist(run);
          } finally {
            active = null;
          }
        } else active = null;
        options.signal?.removeEventListener("abort", abortFromParent);
      }
      return run;
    },
  };
}
