import { bindAddresses } from "../inference-endpoint.mjs";
import { httpError } from "../http-error.mjs";
import { launchIdleSeconds, validateIdleSeconds, withIdlePolicy } from "../idle-policy.mjs";
import { json, readJsonBody, requireString } from "../http-utils.mjs";
import { requirePublicArguments } from "../credentials.mjs";
import { publicLaunchConfig, createLlamaLaunchConfig, parseLaunchArguments } from "../inference-launch.mjs";
import { migrateLaunchPreset } from "../launch-presets.mjs";
import { randomUUID } from "node:crypto";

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
    getConfig,
    idleSupport,
    busy,
    requirePreflight,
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
      if (body.apply !== undefined && typeof body.apply !== "boolean") throw httpError(400, "apply must be a boolean");
      if (busy("gpu", "gateway", "queued", "benchmark", "tuning", "shootout", "judge", "checks", "launchJob"))
        throw httpError(409, "Wait for active model work before changing idle sleep");
      if (idleSeconds && !(await idleSupport()).supported) throw httpError(400, "This installed llama.cpp build does not support native idle sleep");
      const state = await inferenceLaunchState();
      const next = withIdlePolicy(state.value, idleSeconds);
      if (body.apply) await requirePreflight(next, state.service);
      await persistConfig({ ...getConfig(), inference: { ...getConfig().inference, idleSeconds } });
      const job = body.apply ? await launchJobs.start(next) : null;
      return json(response, body.apply ? 202 : 200, {
        configuredSeconds: idleSeconds,
        requiresRestart: !body.apply && idleSeconds !== launchIdleSeconds(state.value),
        jobId: job?.id ?? null,
      });
    }
    if (request.method === "GET" && url.pathname === "/api/inference/status") return json(response, 200, await runtimeSample());
    if (request.method === "GET" && url.pathname === "/api/inference/launch-config") {
      const { value, service } = await inferenceLaunchState();
      return json(response, 200, { ...publicLaunchConfig(value), port: service.port, bindAddresses: bindAddresses(), serviceId: service.id });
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
      // A launch or restore in flight always blocks; other active work can be overridden with force.
      if (tuningRunner.optimizing?.()) throw httpError(409, "Wait for automatic optimization to restore the current stack");
      if (getStartupRecovery() || getLaunchPending() || settingsRestore.busy() || launchJobs.current())
        throw httpError(409, "Wait for the current launch or restore to finish before switching stacks");
      const working =
        gpuScheduler.busy() ||
        inferenceGateway.busy() ||
        [inferenceChecks, benchmarkRunner, tuningRunner, shootoutRunner, judgeRunner].some((job) => job.current());
      if (working && body.force !== true)
        throw httpError(409, "Wait for active inference work to finish before switching stacks", { code: "inference_busy" });
      const service = await selectInferenceService(String(body.serviceId ?? ""));
      return json(response, 200, { activeId: service.id });
    }
    if (request.method === "POST" && url.pathname === "/api/inference/launch-config")
      return json(response, 200, await applyInferenceLaunch(await readJsonBody(request)));
    if (request.method === "POST" && url.pathname === "/api/inference/preflight") {
      const { value, service } = await inferenceLaunchState();
      const body = await readJsonBody(request);
      const next = createLlamaLaunchConfig(body, value, body.port ?? service.port ?? 1234);
      return json(response, 200, await checkLaunchPreflight(next, service));
    }
    if (request.method === "GET" && url.pathname === "/api/inference/launches") {
      const state = await store.load();
      return json(response, 200, { jobs: state.launchJobs ?? [], lastWorking: state.lastWorkingLaunch ?? null });
    }
    if (request.method === "POST" && url.pathname === "/api/inference/launches")
      return json(response, 202, await launchJobs.start(await readJsonBody(request)));
    if (request.method === "POST" && url.pathname === "/api/inference/restore") {
      const previous = (await store.load()).lastWorkingLaunch;
      if (!previous) throw httpError(409, "No configuration has passed a health check yet");
      return json(response, 202, await launchJobs.start(previous.config));
    }
    return false;
  };

export const createPresetsHandler =
  ({ store, inferenceLaunchState, run }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/presets") {
      const presets = (await store.load()).presets ?? [];
      if (url.searchParams?.get("compatibility") !== "1" || !presets.length) return json(response, 200, { presets });
      const { value } = await inferenceLaunchState();
      const { stdout, stderr } = await run(value.executable, ["--help"], { cwd: value.workingDirectory, timeoutMs: 15000 });
      const help = stdout + "\n" + stderr;
      const issues = presets.flatMap(({ id, name, settings }) =>
        migrateLaunchPreset(settings, help).issues.map((message) => ({ id, name, message })),
      );
      return json(response, 200, { issues });
    }
    if (request.method === "POST" && url.pathname === "/api/presets") {
      const body = await readJsonBody(request);
      requirePublicArguments(parseLaunchArguments(body.settings?.extra));
      if (Array.isArray(body.settings?.extraArgs)) requirePublicArguments(body.settings.extraArgs.map(String));
      const preset = {
        id: randomUUID(),
        createdAt: new Date().toISOString(),
        name: requireString(body.name, "Preset name", 120),
        modelPath: typeof body.modelPath === "string" ? body.modelPath.slice(0, 4000) : "",
        settings: body.settings && typeof body.settings === "object" ? migrateLaunchPreset(body.settings).settings : {},
      };
      await store.update((state) => {
        state.presets.unshift(preset);
        state.presets = state.presets.slice(0, 500);
      });
      return json(response, 201, preset);
    }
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
