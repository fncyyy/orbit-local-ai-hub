import { json, readJsonBody, requireString } from "../http-utils.mjs";
import { sessionActivity } from "../session-activity.mjs";
import { activeJobs } from "../active-jobs.mjs";
import { randomUUID } from "node:crypto";

export const createActivityHandler =
  ({ store }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/session/activity")
      return json(response, 200, { events: sessionActivity(await store.load()) });
    return false;
  };

export const createWorkloadHandler =
  ({
    store,
    launchJobs,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    inferenceChecks,
    judgeRunner,
    gpuScheduler,
    inferenceGateway,
  }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/jobs")
      return json(response, 200, {
        jobs: activeJobs(await store.load(), {
          launch: launchJobs.current(),
          benchmark: benchmarkRunner.current()?.id ?? null,
          tuning: tuningRunner.current(),
          shootout: shootoutRunner.current(),
          check: inferenceChecks.current(),
          judge: judgeRunner.current(),
        }),
        sampledAt: new Date().toISOString(),
      });
    if (request.method === "GET" && url.pathname === "/api/workload")
      return json(response, 200, { scheduler: gpuScheduler.status(), gateway: inferenceGateway.status() });
    return false;
  };

export const createExperimentsHandler =
  ({ getConfig, store }) =>
  async (request, response, url) => {
    if (request.method === "POST" && url.pathname === "/api/experiments") {
      const body = await readJsonBody(request);
      const experiment = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        model:
          typeof body.model === "string" ? body.model.slice(0, 200) : (getConfig().inference?.model ?? "local-model"),
        prompt: requireString(body.prompt, "Prompt"),
        response: requireString(body.response, "Response"),
        systemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt.slice(0, 50_000) : "",
        settings: body.settings && typeof body.settings === "object" ? body.settings : {},
        metrics: body.metrics && typeof body.metrics === "object" ? body.metrics : {},
      };
      await store.update((state) => {
        state.experiments.unshift(experiment);
        state.experiments = state.experiments.slice(0, 1000);
      });
      return json(response, 201, experiment);
    }
    return false;
  };

export const createChatHandler =
  ({ proxyChat }) =>
  async (request, response, url) => {
    if (request.method === "POST" && url.pathname === "/api/chat") {
      await proxyChat(request, response);
      return true;
    }
    return false;
  };
