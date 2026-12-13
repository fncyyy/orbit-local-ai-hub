import { httpError } from "../http-error.mjs";
import { json, readJsonBody, requireString } from "../http-utils.mjs";
import { randomUUID } from "node:crypto";

// List routes return only these whitelisted fields; detail routes return the full record.
const pick = (value, keys) => Object.fromEntries(keys.map((key) => [key, value[key]]));
const shootoutSummaryFields = [
  "id",
  "createdAt",
  "finishedAt",
  "status",
  "suiteId",
  "suiteName",
  "suiteFingerprint",
  "sharedProfile",
  "models",
  "results",
  "currentIndex",
  "restored",
  "restoreError",
  "error",
  "waitingForForeground",
  "scheduling",
];
const runSummaryFields = ["id", "suiteId", "suiteName", "model", "score", "status", "createdAt", "summary", "waitingForForeground", "scheduling"];

export const createBenchmarksHandler =
  ({ store, shootoutRunner, benchmarkRunner, runBenchmark, streamBenchmark }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/shootouts") {
      const jobs = (await store.load()).shootoutJobs ?? [];
      return json(response, 200, {
        active: shootoutRunner.current(),
        jobs: jobs.map((job) => ({ ...pick(job, shootoutSummaryFields), models: job.models.map(({ path, name }) => ({ path, name })) })),
      });
    }
    if (request.method === "POST" && url.pathname === "/api/shootouts")
      return json(response, 202, await shootoutRunner.start(await readJsonBody(request)));
    const shootoutAction = url.pathname.match(/^\/api\/shootouts\/([^/]+)\/cancel$/);
    if (request.method === "POST" && shootoutAction) {
      shootoutRunner.cancel(decodeURIComponent(shootoutAction[1]));
      return json(response, 200, { ok: true });
    }
    const shootoutDetail = url.pathname.match(/^\/api\/shootouts\/([^/]+)$/);
    if (request.method === "GET" && shootoutDetail) {
      const job = (await store.load()).shootoutJobs?.find((item) => item.id === decodeURIComponent(shootoutDetail[1]));
      if (!job) throw httpError(404, "Unknown model shootout");
      return json(response, 200, job);
    }
    if (request.method === "GET" && url.pathname === "/api/benchmarks/active") return json(response, 200, benchmarkRunner.current());
    if (request.method === "GET" && url.pathname === "/api/benchmarks/workspace") {
      const state = await store.load();
      const benchmarkRuns = state.benchmarkRuns.map((run) => ({
        ...pick(run, runSummaryFields),
        total: run.total ?? run.results.length,
        resultCount: run.results.length,
        results: [],
      }));
      return json(response, 200, { benchmarkSuites: state.benchmarkSuites, benchmarkRuns });
    }
    const runDetailMatch = url.pathname.match(/^\/api\/benchmarks\/runs\/([^/]+)$/);
    if (request.method === "GET" && runDetailMatch) {
      const run = (await store.load()).benchmarkRuns.find((item) => item.id === decodeURIComponent(runDetailMatch[1]));
      if (!run) throw httpError(404, "Unknown benchmark run");
      return json(response, 200, run);
    }
    const cancelMatch = url.pathname.match(/^\/api\/benchmarks\/([^/]+)\/cancel$/);
    if (request.method === "POST" && cancelMatch) {
      if (shootoutRunner.current()) throw httpError(409, "Cancel the shootout to restore the original model safely");
      benchmarkRunner.cancel(decodeURIComponent(cancelMatch[1]));
      return json(response, 200, { ok: true });
    }
    if (request.method === "POST" && url.pathname === "/api/benchmark-suites") {
      const body = await readJsonBody(request);
      if (!Array.isArray(body.tests) || !body.tests.length || body.tests.length > 50)
        throw httpError(400, "A benchmark suite needs between 1 and 50 tests");
      const suite = {
        id: randomUUID(),
        name: requireString(body.name, "Suite name", 160),
        description: typeof body.description === "string" ? body.description.slice(0, 2000) : "Custom benchmark suite",
        builtIn: false,
        ...(body.generation && typeof body.generation === "object"
          ? { generation: { reasoning: body.generation.reasoning === "off" ? "off" : "on" } }
          : {}),
        ...(body.source && typeof body.source === "object" ? { source: structuredClone(body.source) } : {}),
        tests: body.tests.map((test, index) => ({
          id: typeof test.id === "string" && test.id.trim() ? test.id.trim().slice(0, 100) : `test-${index + 1}`,
          category: typeof test.category === "string" && test.category.trim() ? test.category.trim().slice(0, 80) : "Custom",
          prompt: requireString(test.prompt, `Prompt ${index + 1}`, 100_000),
          ...(typeof test.sourceId === "string" ? { sourceId: test.sourceId.slice(0, 200) } : {}),
          ...(test.scoring && typeof test.scoring === "object" ? { scoring: structuredClone(test.scoring) } : {}),
        })),
      };
      await store.update((state) => {
        state.benchmarkSuites.push(suite);
      });
      return json(response, 201, suite);
    }
    const suiteMatch = url.pathname.match(/^\/api\/benchmark-suites\/([^/]+)$/);
    if (request.method === "DELETE" && suiteMatch) {
      const id = decodeURIComponent(suiteMatch[1]);
      const removed = await store.update((state) => {
        const before = state.benchmarkSuites.length;
        state.benchmarkSuites = state.benchmarkSuites.filter((item) => item.id !== id);
        return state.benchmarkSuites.length !== before;
      });
      if (!removed) throw httpError(404, "Unknown benchmark suite");
      return json(response, 200, { ok: true, id });
    }
    if (request.method === "POST" && url.pathname === "/api/benchmarks/start") {
      const body = await readJsonBody(request);
      // Acknowledge only after the run is persisted. Execution belongs to the host,
      // not to a long-lived browser connection that can disappear on navigation.
      const started = await new Promise((resolveStart, rejectStart) => {
        void runBenchmark(body, (progress) => resolveStart({ id: progress.runId })).catch((error) => {
          console.error("Benchmark execution failed", error);
          rejectStart(error);
        });
      });
      return json(response, 202, started);
    }
    if (request.method === "POST" && url.pathname === "/api/benchmarks/run-stream") {
      await streamBenchmark(request, response);
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/benchmarks/run")
      return json(response, 201, await runBenchmark(await readJsonBody(request)));
    return false;
  };
