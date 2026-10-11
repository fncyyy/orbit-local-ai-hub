import { launchIdleSeconds, validateIdleSeconds, withIdlePolicy } from "../idle-policy.mjs";
import { json, readJsonBody, requireString } from "../http-utils.mjs";
import { publicLaunchConfig, createLlamaLaunchConfig } from "../inference-launch.mjs";
import { randomUUID } from "node:crypto";

export const createIdleHandler =
  ({
    inferenceLaunchState,
    runtimeSample,
    getConfig,
    idleSupport,
    gpuScheduler,
    inferenceGateway,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    inferenceChecks,
    launchJobs,
    checkLaunchPreflight,
    persistConfig,
  }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/inference/idle") {
      const state = await inferenceLaunchState().catch(() => null);
      const runtime = await runtimeSample().catch(() => null);
      const configuredSeconds = getConfig().inference?.idleSeconds ?? launchIdleSeconds(state?.value);
      return json(response, 200, {
        ...(await idleSupport()),
        configuredSeconds,
        launchSeconds: launchIdleSeconds(state?.value),
        sleeping: runtime?.sleeping === true,
        requiresRestart: configuredSeconds !== launchIdleSeconds(state?.value),
        note: "Sleeping unloads model memory and KV cache. The next request reloads it. Orbit polling does not wake a sleeping model.",
      });
    }
    if (request.method === "PATCH" && url.pathname === "/api/inference/idle") {
      const body = await readJsonBody(request);
      const idleSeconds = validateIdleSeconds(body.idleSeconds);
      if (body.apply !== undefined && typeof body.apply !== "boolean")
        throw Object.assign(new Error("apply must be a boolean"), { status: 400 });
      if (
        gpuScheduler.busy() ||
        inferenceGateway.busy() ||
        inferenceGateway.status().queued.length ||
        benchmarkRunner.current() ||
        tuningRunner.current() ||
        shootoutRunner.current() ||
        judgeRunner.current() ||
        inferenceChecks.current() ||
        launchJobs.current()
      )
        throw Object.assign(new Error("Wait for active model work before changing idle sleep"), { status: 409 });
      if (idleSeconds && !(await idleSupport()).supported)
        throw Object.assign(new Error("This installed llama.cpp build does not support native idle sleep"), {
          status: 400,
        });
      const state = await inferenceLaunchState();
      const next = withIdlePolicy(state.value, idleSeconds);
      if (body.apply) {
        const preflight = await checkLaunchPreflight(next, state.service);
        if (!preflight.ok)
          throw Object.assign(
            new Error(
              preflight.checks
                .filter((check) => !check.ok)
                .map((check) => `${check.name}: ${check.detail}`)
                .join("\n"),
            ),
            { status: 400 },
          );
      }
      await persistConfig({ ...getConfig(), inference: { ...getConfig().inference, idleSeconds } });
      const job = body.apply ? await launchJobs.start(next) : null;
      return json(response, body.apply ? 202 : 200, {
        configuredSeconds: idleSeconds,
        requiresRestart: !body.apply && idleSeconds !== launchIdleSeconds(state.value),
        jobId: job?.id ?? null,
      });
    }
    return false;
  };

export const createInferenceHandler =
  ({
    runtimeSample,
    inferenceLaunchState,
    inferenceService,
    launcherServices,
    getStartupRecovery,
    gpuScheduler,
    inferenceGateway,
    inferenceChecks,
    settingsRestore,
    getLaunchPending,
    launchJobs,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    selectInferenceService,
    applyInferenceLaunch,
    checkLaunchPreflight,
    store,
  }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/inference/status")
      return json(response, 200, await runtimeSample());
    if (request.method === "GET" && url.pathname === "/api/inference/launch-config") {
      const { value, service } = await inferenceLaunchState();
      return json(response, 200, { ...publicLaunchConfig(value), serviceId: service.id });
    }
    if (request.method === "GET" && url.pathname === "/api/inference/stacks") {
      return json(response, 200, {
        activeId: inferenceService()?.id ?? null,
        stacks: launcherServices().map((service) => ({
          id: service.id,
          name: service.name,
          group: service.group ?? "Ungrouped",
          port: service.port ?? null,
        })),
      });
    }
    if (request.method === "POST" && url.pathname === "/api/inference/active") {
      const body = await readJsonBody(request);
      // Switching only moves the active-stack pointer; a running server keeps serving. Launches, recovery
      // and restores write to the active stack, so they always block. Other work can be overridden.
      if (getStartupRecovery() || settingsRestore.busy() || getLaunchPending() || launchJobs.current())
        throw Object.assign(new Error("Wait for the current launch or restore to finish before switching stacks"), {
          status: 409,
        });
      if (
        body.force !== true &&
        (gpuScheduler.busy() ||
          inferenceGateway.busy() ||
          inferenceChecks.current() ||
          benchmarkRunner.current() ||
          tuningRunner.current() ||
          shootoutRunner.current() ||
          judgeRunner.current())
      )
        throw Object.assign(new Error("Inference work is in progress on the current stack"), {
          status: 409,
          code: "inference_busy",
        });
      const service = await selectInferenceService(String(body.serviceId ?? ""));
      return json(response, 200, { activeId: service.id });
    }
    if (request.method === "POST" && url.pathname === "/api/inference/launch-config")
      return json(response, 200, await applyInferenceLaunch(await readJsonBody(request)));
    if (request.method === "POST" && url.pathname === "/api/inference/preflight") {
      const { value, service } = await inferenceLaunchState();
      const next = createLlamaLaunchConfig(await readJsonBody(request), value, service.port ?? 1234);
      return json(response, 200, await checkLaunchPreflight(next, service));
    }
    if (request.method === "GET" && url.pathname === "/api/inference/launches") {
      const state = await store.load();
      return json(response, 200, { jobs: state.launchJobs ?? [], lastWorking: state.lastWorkingLaunch ?? null });
    }
    return false;
  };

export const createLaunchHandler =
  ({ launchJobs, store }) =>
  async (request, response, url) => {
    if (request.method === "POST" && url.pathname === "/api/inference/launches")
      return json(response, 202, await launchJobs.start(await readJsonBody(request)));
    if (request.method === "POST" && url.pathname === "/api/inference/restore") {
      const previous = (await store.load()).lastWorkingLaunch;
      if (!previous) throw Object.assign(new Error("No configuration has passed a health check yet"), { status: 409 });
      return json(response, 202, await launchJobs.start(previous.config));
    }
    return false;
  };

export const createPresetsHandler =
  ({ store }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/presets")
      return json(response, 200, { presets: (await store.load()).presets });
    if (request.method === "POST" && url.pathname === "/api/presets") {
      const body = await readJsonBody(request);
      const preset = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        name: requireString(body.name, "Preset name", 120),
        modelPath: typeof body.modelPath === "string" ? body.modelPath.slice(0, 4000) : "",
        settings: body.settings && typeof body.settings === "object" ? body.settings : {},
      };
      await store.update((state) => {
        state.presets.unshift(preset);
        state.presets = state.presets.slice(0, 500);
      });
      return json(response, 201, preset);
    }
    return false;
  };

export const createPresetDeleteHandler =
  ({ store }) =>
  async (request, response, url) => {
    const presetMatch = url.pathname.match(/^\/api\/presets\/([^/]+)$/);
    if (request.method === "DELETE" && presetMatch) {
      const id = decodeURIComponent(presetMatch[1]);
      await store.update((state) => {
        state.presets = state.presets.filter((item) => item.id !== id);
      });
      return json(response, 200, { ok: true, id });
    }
    return false;
  };
