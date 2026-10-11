import { randomUUID } from "node:crypto";
import { compareBenchmarkRuns } from "../app/benchmark-comparison.mjs";
import {
  DEFAULT_JUDGE_RUBRIC,
  JUDGE_TEMPLATE_VERSION,
  hashJudgeValue,
  judgeRequest,
  parseJudgeVerdict,
  judgePairOutcome,
  judgeTotals,
} from "./judge-verdict.mjs";

const problem = (message, status = 400) => Object.assign(new Error(message), { status });
const TERMINAL = new Set([
  "completed",
  "completed_with_errors",
  "cancelled",
  "failed",
  "interrupted",
  "restore_failed",
]);
const clone = (value) => structuredClone(value);

export function alignedJudgePairs(state, body) {
  let ids = body.runIds;
  if (body.shootoutId) {
    const shootout = state.shootoutJobs.find((job) => job.id === body.shootoutId);
    if (!shootout || !["completed", "completed_with_errors"].includes(shootout.status))
      throw problem("Choose a completed shootout", 409);
    if (
      !Array.isArray(body.candidateIndexes) ||
      body.candidateIndexes.length !== 2 ||
      body.candidateIndexes.some((index) => !Number.isInteger(index) || index < 0) ||
      body.candidateIndexes[0] === body.candidateIndexes[1]
    )
      throw problem("Choose two distinct shootout candidates");
    ids = body.candidateIndexes.map((index) => shootout.results.find((candidate) => candidate.index === index)?.runId);
  }
  if (!Array.isArray(ids) || ids.length !== 2 || ids.some((id) => typeof id !== "string" || !id) || ids[0] === ids[1])
    throw problem("Choose two distinct saved runs");
  const runs = ids.map((id) => state.benchmarkRuns.find((run) => run.id === id));
  if (runs.some((run) => !run)) throw problem("A saved run was not found", 404);
  if (runs.some((run) => run.status !== "completed")) throw problem("Judge completed runs only", 409);
  const comparison = compareBenchmarkRuns(...runs);
  const pairs = comparison.rows
    .filter((row) => row.left && row.right)
    .map((row, index) => ({
      id: `pair-${index + 1}`,
      promptIds: [row.left.testId, row.right.testId],
      prompt: row.prompt,
      answerA: row.left.response,
      answerB: row.right.response,
    }));
  if (!pairs.length || pairs.length > 100) throw problem("Judging requires 1–100 identical recorded prompts");
  if (pairs.some((pair) => typeof pair.answerA !== "string" || typeof pair.answerB !== "string"))
    throw problem("Both runs must contain recorded answers");
  if (Buffer.byteLength(JSON.stringify(pairs)) > 8 * 1024 * 1024)
    throw problem("Judge input exceeds 8 MiB; compare a smaller suite");
  return { runIds: ids, pairs, warnings: comparison.warnings, unmatched: comparison.rows.length - pairs.length };
}

/** Pass records are append-only. Job progress is mutable; source runs are never written. */
export function createJudgeRunner({ store, scheduler, available = () => true, describe, complete, restore }) {
  let active = null;
  const save = (job) =>
    store.update((state) => {
      const index = state.judgeJobs.findIndex((item) => item.id === job.id);
      if (index < 0) {
        state.judgeJobs.unshift(clone(job));
      } else state.judgeJobs[index] = clone(job);
      // Keep active recovery records; retain at most 20 finished jobs.
      let finished = 0;
      state.judgeJobs = state.judgeJobs.filter((item) => !TERMINAL.has(item.status) || ++finished <= 20);
    });
  async function cleanup(job, lease) {
    const outcome = job.status;
    job.status = "restoring";
    try {
      await save(job);
    } catch (error) {
      job.persistenceError = error.message;
    }
    try {
      await lease.runCleanup(() => restore(job.baseline));
      job.restored = true;
      job.status = outcome;
    } catch (error) {
      job.restored = false;
      job.restoreError = error.message;
      job.status = "restore_failed";
    }
    job.waitingForForeground = false;
    job.finishedAt = new Date().toISOString();
    await save(job);
  }
  async function execute(job, description, controller, lease) {
    try {
      job.status = "running";
      await save(job);
      for (const pair of job.pairs) {
        for (const [index, order] of ["AB", "BA"].entries()) {
          controller.signal.throwIfAborted();
          await lease.checkpoint({
            signal: controller.signal,
            resume: async () => {},
            onWaiting: async (waiting) => {
              job.waitingForForeground = waiting;
              await save(job);
            },
          });
          controller.signal.throwIfAborted();
          const pass = {
            id: randomUUID(),
            runIds: clone(job.runIds),
            pairId: pair.id,
            promptIds: clone(pair.promptIds),
            rubric: job.rubric,
            rubricId: job.rubricId,
            rubricVersion: job.rubricVersion,
            templateVersion: JUDGE_TEMPLATE_VERSION,
            evaluatorVersion: 1,
            judgeAlias: job.alias,
            modelPath: job.modelPath,
            configFingerprint: job.configFingerprint,
            generation: { temperature: 0, maxTokens: 2048, reasoning: false },
            order,
            passNumber: index + 1,
            createdAt: new Date().toISOString(),
            rawOutput: "",
            verdict: null,
            status: "completed",
          };
          const started = performance.now();
          try {
            const answer = await complete({
              body: judgeRequest(pair, order, job.rubric, job.alias),
              signal: controller.signal,
              description,
            });
            pass.rawOutput = answer.value?.choices?.[0]?.message?.content ?? "";
            pass.durationMs = answer.durationMs;
            pass.loadMs = answer.loadMs ?? null;
            pass.usage = answer.usage ?? null;
            if (typeof pass.rawOutput !== "string") {
              pass.rawOutput = "";
              throw new Error("Judge output was not text");
            }
            if (pass.rawOutput.length > 32000) {
              pass.rawOutputLength = pass.rawOutput.length;
              pass.rawOutput = pass.rawOutput.slice(0, 32000);
              pass.rawOutputTruncated = true;
              throw new Error("Judge output exceeded the 32000-character recording limit; no verdict parsed");
            }
            if (answer.value?.choices?.[0]?.finish_reason !== "stop")
              throw new Error("Judge did not complete normally (output may be truncated)");
            pass.verdict = parseJudgeVerdict(pass.rawOutput);
          } catch (error) {
            pass.status = controller.signal.aborted ? "cancelled" : "error";
            pass.error = error.message;
          }
          pass.durationMs ??= Math.round(performance.now() - started);
          pass.finishedAt = new Date().toISOString();
          job.records.push(pass);
          job.completed = job.records.length;
          const passes = job.records.filter((record) => record.pairId === pair.id);
          const result = { pairId: pair.id, promptIds: pair.promptIds, outcome: judgePairOutcome(passes) };
          const existing = job.results.findIndex((row) => row.pairId === pair.id);
          if (existing < 0) job.results.push(result);
          else job.results[existing] = result;
          job.totals = judgeTotals(job.results);
          await save(job);
          controller.signal.throwIfAborted();
        }
      }
      job.status = job.totals.errors ? "completed_with_errors" : "completed";
    } catch (error) {
      job.status = controller.signal.aborted ? "cancelled" : "failed";
      job.error = error.message;
    } finally {
      try {
        await cleanup(job, lease);
      } finally {
        lease.release();
        if (active?.id === job.id) active = null;
      }
    }
  }
  return {
    current: () => active?.id ?? null,
    foregroundBaseline: () => (active?.baseline ? clone(active.baseline) : null),
    foregroundConfig: () => (active?.baseline?.config ? clone(active.baseline.config) : null),
    async state() {
      return {
        activeId: active?.id ?? null,
        defaultRubric: DEFAULT_JUDGE_RUBRIC,
        jobs: (await store.load()).judgeJobs.map(({ pairs, records, baseline, ...job }) => {
          void pairs;
          void records;
          void baseline;
          return job;
        }),
      };
    },
    async get(id) {
      const job = (await store.load()).judgeJobs.find((item) => item.id === id);
      if (!job) throw problem("Unknown judge job", 404);
      return job;
    },
    async start(body = {}) {
      if (active || !available()) throw problem("Wait for active model jobs or host settings to finish", 409);
      if (!body || typeof body !== "object" || Array.isArray(body)) throw problem("Expected judge options");
      const alias = body.alias ?? "current";
      if (typeof alias !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(alias))
        throw problem("Choose a gateway judge alias");
      const rubric = body.rubric ?? DEFAULT_JUDGE_RUBRIC;
      if (typeof rubric !== "string" || !rubric.trim() || rubric.length > 8000)
        throw problem("Rubric must contain 1–8000 characters");
      const controller = new AbortController();
      const id = randomUUID();
      active = { id, controller };
      let lease;
      try {
        const aligned = alignedJudgePairs(await store.load(), body);
        lease = await scheduler.acquireBackground({
          id,
          kind: "judge",
          label: "Model judging",
          signal: controller.signal,
        });
        controller.signal.throwIfAborted();
        const description = await describe(alias);
        if (
          description.switchRequired &&
          (body.confirmSwitch !== true || body.confirmFingerprint !== description.configFingerprint)
        )
          throw problem(
            "The judge model will be switched. Confirm the selected launch configuration before judging.",
            409,
          );
        const job = {
          id,
          ...aligned,
          alias,
          rubric,
          rubricId: rubric === DEFAULT_JUDGE_RUBRIC ? "correctness-helpfulness" : `custom-${hashJudgeValue(rubric)}`,
          rubricVersion: 1,
          templateVersion: JUDGE_TEMPLATE_VERSION,
          modelPath: description.modelPath,
          configFingerprint: description.configFingerprint,
          baseline: clone(description.baseline),
          createdAt: new Date().toISOString(),
          status: "preparing",
          completed: 0,
          total: aligned.pairs.length * 2,
          records: [],
          results: [],
          totals: judgeTotals([]),
          restored: null,
          waitingForForeground: false,
        };
        active.baseline = clone(job.baseline);
        await save(job); // Persist the restoration target before any switch.
        void execute(job, description, controller, lease).catch((error) =>
          console.error("Unable to persist judge outcome", error.message),
        );
        return clone(job);
      } catch (error) {
        lease?.release();
        active = null;
        throw error;
      }
    },
    cancel(id) {
      if (active?.id !== id) throw problem("This judge job is not running", 409);
      active.controller.abort(new Error("Cancelled by user"));
      return { ok: true };
    },
    close() {
      active?.controller.abort(new Error("Orbit is shutting down"));
    },
    async recover() {
      for (const job of (await store.load()).judgeJobs.filter((job) => !TERMINAL.has(job.status))) {
        const lease = await scheduler.acquireBackground({
          id: job.id,
          kind: "recovery",
          label: "Restore interrupted judge",
        });
        active = { id: job.id, baseline: job.baseline, controller: new AbortController() };
        try {
          job.status = "interrupted";
          job.error = "Orbit restarted during judging. Recorded passes are retained; start a new job to judge again.";
          await cleanup(job, lease);
        } finally {
          lease.release();
          active = null;
        }
      }
    },
  };
}
