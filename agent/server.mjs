#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { createConnection } from "node:net";
import { createServer, request as httpRequest } from "node:http";
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile, unlink } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { clientIdentity, createAuthorizer, unauthorized } from "./auth.mjs";
import { createRequestGuard } from "./request-guard.mjs";
import { createBenchmarkRunner, recordingSettings } from "./benchmark-runner.mjs";
import { cachedSampler, createCpuSampler, gpuMeasurement, optionalMeasurement } from "./telemetry.mjs";
import { createLlamaLaunchConfig, publicLaunchConfig } from "./inference-launch.mjs";
import { summarizeLaunchFailure } from "./launch-failure.mjs";
import { launchPreflight } from "./launch-preflight.mjs";
import { applyGgufMetadata, readGgufMetadata } from "./gguf-metadata.mjs";
import { createLaunchJobs, activeLaunchStates } from "./launch-jobs.mjs";
import { createHealthHistory } from "./health-history.mjs";
import { parseJournalLine } from "./journal-lines.mjs";
import { createSettingsRestore } from "./settings-restore.mjs";
import { createModelDownloads } from "./model-downloads.mjs";
import { createPerformanceTuning } from "./performance-tuning.mjs";
import { createModelShootouts } from "./model-shootouts.mjs";
import {
  buildInferenceRuntimeStatus,
  createInferenceRuntimeTracker,
  latestGenerationActivity,
  parsePrometheusMetrics,
} from "./inference-runtime.mjs";
import { createStore } from "./store.mjs";
import { sqlitePath } from "./sqlite-database.mjs";
import { parseSystemdShow, requireUserServiceUnit } from "./systemd-service.mjs";
import { createGatewayRegistry } from "./gateway-registry.mjs";
import { createInferenceGateway } from "./inference-gateway.mjs";
import { createGatewayModelLoader, createGatewayLaunchTransition } from "./gateway-launch.mjs";
import {
  createGatewayHandler,
  forwardGatewayResponse,
  gatewayError,
  validateGatewayClientExecution,
} from "./gateway-http.mjs";
import { createGpuScheduler } from "./gpu-scheduler.mjs";
import { collectCheckedCompletion, validateOrbitChatBody } from "./checked-completion.mjs";
import { createInferenceChecks } from "./inference-checks.mjs";
import { createJudgeRunner } from "./judge-runner.mjs";
import { createJudgeCompletion } from "./judge-completion.mjs";
import { launchIdleSeconds, mayPollSlots, withIdlePolicy } from "./idle-policy.mjs";
import { createTelemetryHistory, historyValues } from "./telemetry-history.mjs";
import { createNotifications } from "./notifications.mjs";
import { createExpectedStops, withJobNotifications } from "./notification-events.mjs";

import { json, readJsonBody, requireString } from "./http-utils.mjs";
import {
  createObservationHandler,
  createBackupHandler,
  createDashboardHandler,
  createRecordingHandler,
  createHostHandler,
  createHealthHistoryHandler,
  createStateHandler,
  createConfigHandler,
} from "./routes/settings.mjs";
import {
  createActivityHandler,
  createWorkloadHandler,
  createExperimentsHandler,
  createChatHandler,
} from "./routes/session.mjs";
import { createGatewayOverviewHandler, createGatewayAliasesHandler } from "./routes/gateway-admin.mjs";
import {
  createIdleHandler,
  createInferenceHandler,
  createLaunchHandler,
  createPresetsHandler,
  createPresetDeleteHandler,
} from "./routes/inference.mjs";
import { createJudgeHandler } from "./routes/judge.mjs";
import { createChecksHandler } from "./routes/checks.mjs";
import {
  createShootoutsHandler,
  createBenchmarkHistoryHandler,
  createSuitesHandler,
  createBenchmarkExecutionHandler,
} from "./routes/benchmarks.mjs";
import { createTuningHandler } from "./routes/tuning.mjs";
import { createDownloadsHandler, createModelsHandler } from "./routes/models.mjs";
import { createServicesListHandler, createServiceHandler, createServiceActionHandler } from "./routes/services.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const configPath = resolve(process.env.ORBIT_CONFIG ?? join(projectRoot, "orbit.config.json"));
const statePath = resolve(process.env.ORBIT_STATE ?? join(projectRoot, "data", "orbit-state.json"));
const host = process.env.ORBIT_HOST ?? "127.0.0.1";
const port = Number(process.env.ORBIT_PORT ?? 9472);
const requireTailscaleIdentity = process.env.ORBIT_REQUIRE_TAILSCALE_IDENTITY === "true";
const basicAuthUser = process.env.ORBIT_BASIC_AUTH_USER ?? "";
const basicAuthPassword = process.env.ORBIT_BASIC_AUTH_PASSWORD ?? "";
const processes = new Map();
const logBuffers = new Map();
const restorePreviews = new Map();
let apiMutationQueue = Promise.resolve();
let gatewayMaintenance = false;
let startupRecovery = true;

const fallbackConfig = {
  uiTarget: "http://127.0.0.1:3000",
  modelDirectories: ["/models"],
  services: [],
};

async function loadConfig() {
  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8"));
    return { ...fallbackConfig, ...parsed };
  } catch (error) {
    if (error?.code === "ENOENT") return fallbackConfig;
    throw new Error(`Unable to read ${configPath}: ${error.message}`);
  }
}

let config = await loadConfig();
const notifications = createNotifications({ path: join(dirname(statePath), "notifications-private.json") });
await notifications.ready();
const store = withJobNotifications(createStore(statePath), notifications.notify);
const expectedStops = createExpectedStops();
let observedThroughput = null;
const gatewayRegistry = createGatewayRegistry(
  resolve(process.env.ORBIT_GATEWAY_STATE ?? join(dirname(statePath), "gateway-private.json")),
);
const gatewayResponses = new WeakMap();
const gpuScheduler = createGpuScheduler();
const restoreJournal = `${statePath}.restore-intent.json`;
const settingsRestore = createSettingsRestore({
  store,
  getConfig: () => config,
  persistConfig,
  journal: {
    read: async () => {
      try {
        return JSON.parse(await readFile(restoreJournal, "utf8"));
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    write: (intent) => writePrivateJson(restoreJournal, intent),
    clear: () =>
      unlink(restoreJournal).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      }),
  },
});
await settingsRestore.recover();
const modelDownloads = createModelDownloads({
  store,
  requireRoot: async (directory) => {
    if (typeof directory !== "string" || !isAbsolute(directory)) throw new Error("Choose a configured model directory");
    const root = await realpath(directory);
    const roots = await Promise.all(config.modelDirectories.map((path) => realpath(path).catch(() => null)));
    if (!roots.includes(root) || !(await stat(root)).isDirectory())
      throw new Error("Download destination must be a configured model directory");
    return root;
  },
});
await modelDownloads.recover();
const inferenceRuntimeTracker = createInferenceRuntimeTracker();
// Gateway request records survive backend restarts, unlike the tracker's
// in-memory counter history; seed once, then follow live records in memory.
let gatewayLastGenerationAt = null;
const noteGatewayGeneration = (requests) => {
  gatewayLastGenerationAt = latestGenerationActivity(gatewayLastGenerationAt, requests);
};
const sampleCpu = createCpuSampler();
let launchPending = false;
let activeInferenceId = (await store.load()).activeInferenceServiceId ?? null;
const systemSample = cachedSampler(systemTelemetry, 800);
const serviceSample = cachedSampler(listServices, 800);
const runtimeSample = cachedSampler(inferenceRuntimeStatus, 800);
const telemetryHistory = createTelemetryHistory({
  path: join(dirname(statePath), "telemetry-history.json"),
  databasePath: sqlitePath(statePath),
  onSample: notifications.observeTelemetry,
  sample: async () => {
    const [system, disks] = await Promise.all([
      systemSample(),
      Promise.all(config.modelDirectories.map((path) => diskTelemetry(path))),
    ]);
    return historyValues(
      system,
      disks,
      observedThroughput && Date.now() - observedThroughput.at < 90000 ? observedThroughput.value : null,
    );
  },
});
await telemetryHistory.history();
const healthHistory = createHealthHistory({
  store,
  notify: notifications.notify,
  expectedStops,
  logs: serviceLogs,
  sample: async () => {
    const [services, disks] = await Promise.all([
      serviceSample(),
      Promise.all([...new Set(["/", ...config.modelDirectories])].map((path) => diskTelemetry(path))),
    ]);
    return {
      services,
      disks: [...new Map(disks.filter((disk) => !disk.unavailable).map((disk) => [disk.mount, disk])).values()],
    };
  },
});
const benchmarkRunner = createBenchmarkRunner({
  store,
  scheduler: gpuScheduler,
  complete: completeChat,
  settings: () => config.recording,
  available: (options) =>
    !inferenceChecks.current() &&
    !judgeRunner.current() &&
    (!shootoutRunner.current() || options.shootoutId === shootoutRunner.current()),
  resume: async (snapshot) => {
    if (!snapshot?.launch)
      throw new Error("The benchmark baseline configuration is unavailable; refusing to resume on another model");
    await restoreBackgroundConfig(snapshot.launch);
  },
  sampleHardware: systemSample,
  identity: async (options = {}) => {
    if (settingsRestore.busy() || launchPending || launchJobs.current() || tuningRunner.current())
      throw Object.assign(new Error("Wait for the model launch, tuning, or settings restore to finish"), {
        status: 409,
      });
    const status = await inferenceRuntimeStatus({ freshService: true });
    if (!status.healthy) throw Object.assign(new Error("Start a model before running benchmarks"), { status: 409 });
    const launch = await inferenceLaunchState().catch(() => null);
    if (launch) await requireRunningLaunchMatch(status, launch);
    const file = options.expectedModelPath ? await stat(options.expectedModelPath) : null;
    if (
      options.expectedModelFile &&
      (file?.size !== options.expectedModelFile.sizeBytes ||
        file.mtime.toISOString() !== options.expectedModelFile.modifiedAt)
    ) {
      throw Object.assign(
        new Error("The selected GGUF changed after shootout preflight; candidate result was not recorded"),
        { status: 409 },
      );
    }
    const alias = isAbsolute(status.model.alias)
      ? basename(status.model.alias, extname(status.model.alias))
      : status.model.alias;
    return {
      name: alias,
      path: status.model.path,
      sessionId: status.sessionId,
      launch: launch ? publicLaunchConfig(launch.value) : null,
      ...(file ? { file: { sizeBytes: file.size, modifiedAt: file.mtime.toISOString() } } : {}),
    };
  },
});
const launchJobs = createLaunchJobs({
  store,
  notify: notifications.notify,
  available: () =>
    !gpuScheduler.busy() &&
    !inferenceGateway.busy() &&
    !inferenceChecks.current() &&
    !judgeRunner.current() &&
    !settingsRestore.busy() &&
    !launchPending &&
    !benchmarkRunner.current() &&
    !tuningRunner.current() &&
    !shootoutRunner.current(),
  prepare: async (body) => {
    const { service, pathname, value } = await inferenceLaunchState();
    const next = withIdlePolicy(
      createLlamaLaunchConfig(body, value, service.port ?? 1234),
      config.inference?.idleSeconds,
    );
    const preflight = await checkLaunchPreflight(next, service);
    if (!preflight.ok)
      throw Object.assign(
        new Error(
          preflight.checks
            .filter((item) => !item.ok)
            .map((item) => `${item.name}: ${item.detail}`)
            .join("\n"),
        ),
        { status: 400 },
      );
    // Capture the previous config only when the running process really matches it.
    const current = await checkService(service);
    if (current.healthy && current.pid) {
      const args = (await readFile(`/proc/${current.pid}/cmdline`, "utf8").catch(() => "")).split("\0");
      if (args.slice(1).filter(Boolean).join("\0") === value.args.join("\0")) {
        await store.update((state) => {
          state.lastWorkingLaunch = { config: value, verifiedAt: new Date().toISOString() };
        });
      }
    }
    return { service, pathname, config: next };
  },
  restart: async ({ service, pathname, config: next }) => {
    await writePrivateJson(pathname, next);
    appendLog(service.id, "orbit", `Launching ${next.modelPath}`);
    await systemdAction(service, "restart");
  },
  waitHealthy: ({ service }, since) => waitForHealthyService(service, since),
});
const tuningRunner = createPerformanceTuning({
  store,
  scheduler: gpuScheduler,
  available: () =>
    !inferenceChecks.current() &&
    !judgeRunner.current() &&
    !settingsRestore.busy() &&
    !launchPending &&
    !launchJobs.current() &&
    !benchmarkRunner.current() &&
    !shootoutRunner.current(),
  baseline: async () => {
    const runtime = await inferenceRuntimeStatus({ freshService: true });
    if (!runtime.healthy) throw Object.assign(new Error("Start a healthy model before tuning"), { status: 409 });
    if (runtime.requests.active > 0)
      throw Object.assign(new Error("Wait for active inference requests to finish before tuning"), { status: 409 });
    const { value } = await inferenceLaunchState();
    await requireRunningLaunchMatch(runtime, await inferenceLaunchState());
    return { model: runtime.model.alias, config: value };
  },
  prepare: async (body) => {
    const { value, service } = await inferenceLaunchState();
    const next = withIdlePolicy(
      createLlamaLaunchConfig(body, value, service.port ?? 1234),
      config.inference?.idleSeconds,
    );
    const checks = await checkLaunchPreflight(next, service);
    if (!checks.ok)
      throw Object.assign(
        new Error(
          checks.checks
            .filter((item) => !item.ok)
            .map((item) => item.detail)
            .join("\n"),
        ),
        { status: 400 },
      );
    return next;
  },
  launch: restoreBackgroundConfig,
  complete: completeChat,
  hardware: systemSample,
});
const shootoutRunner = createModelShootouts({
  store,
  scheduler: gpuScheduler,
  available: () =>
    !inferenceChecks.current() &&
    !judgeRunner.current() &&
    !settingsRestore.busy() &&
    !launchPending &&
    !launchJobs.current() &&
    !benchmarkRunner.current() &&
    !tuningRunner.current(),
  recording: () => recordingSettings(config.recording),
  baseline: async () => {
    const runtime = await inferenceRuntimeStatus({ freshService: true });
    if (!runtime.healthy)
      throw Object.assign(new Error("Start a healthy managed model before a shootout"), { status: 409 });
    if (runtime.requests.active > 0)
      throw Object.assign(new Error("Wait for active inference requests to finish before a shootout"), { status: 409 });
    const { value, service } = await inferenceLaunchState();
    const current = await checkService(service);
    const actualArgs = current.pid
      ? (await readFile(`/proc/${current.pid}/cmdline`, "utf8").catch(() => "")).split("\0").slice(1).filter(Boolean)
      : [];
    if (!current.healthy || actualArgs.join("\0") !== value.args.join("\0") || runtime.model.path !== value.modelPath) {
      throw Object.assign(
        new Error(
          "The running model does not match Orbit's saved launch configuration; relaunch it from Inference before a shootout",
        ),
        { status: 409 },
      );
    }
    return { config: value, model: runtime.model.alias };
  },
  prepare: async (path, baselineConfig, profile) => {
    const { service } = await inferenceLaunchState();
    const modelPath = await requireIndexedModel(path);
    const next = withIdlePolicy(
      createLlamaLaunchConfig({ ...baselineConfig, ...profile, modelPath }, baselineConfig, service.port ?? 1234),
      config.inference?.idleSeconds,
    );
    await validateAuxiliaryModels(next.extraArgs);
    const checks = await checkLaunchPreflight(next, service);
    if (!checks.ok)
      throw Object.assign(
        new Error(
          checks.checks
            .filter((item) => !item.ok)
            .map((item) => `${item.name}: ${item.detail}`)
            .join("\n"),
        ),
        { status: 400 },
      );
    const file = await stat(modelPath);
    return {
      path: modelPath,
      name: basename(modelPath, ".gguf"),
      file: { sizeBytes: file.size, modifiedAt: file.mtime.toISOString() },
      config: next,
    };
  },
  launch: restoreBackgroundConfig,
  runBenchmark: (body, progress, options) => benchmarkRunner.run(body, progress, options),
});

const prepareGatewayModel = createGatewayModelLoader({
  notify: notifications.notify,
  getLaunchState: inferenceLaunchState,
  getAlias: async (name) => withAliasStack(await gatewayRegistry.getAlias(name)),
  desiredConfig: ({ alias, body }) =>
    gatewayResponses.get(body)?.desiredConfig ?? (alias === "current" ? foregroundConfig() : null),
  mapConfig: (value) => withIdlePolicy(value, config.inference?.idleSeconds),
  inspectRuntime: () => inferenceRuntimeStatus({ freshService: true }),
  matchesRunningConfig: async (service, value) => {
    const current = await checkService(service);
    const args = current.pid
      ? (await readFile(`/proc/${current.pid}/cmdline`, "utf8").catch(() => "")).split("\0").slice(1).filter(Boolean)
      : [];
    return current.healthy && args.length > 0 && args.join("\0") === value.args.join("\0");
  },
  validateConfig: async (value, { service, value: current }) => {
    if (value.executable !== current.executable || value.workingDirectory !== current.workingDirectory)
      throw Object.assign(new Error("The installed launcher changed; capture this alias again"), {
        status: 409,
        code: "alias_launcher_changed",
      });
    const checks = await checkLaunchPreflight(value, service);
    if (!checks.ok)
      throw Object.assign(new Error("Alias launch preflight failed. Inspect or re-save its model preset in Orbit."), {
        status: 400,
        code: "alias_preflight_failed",
      });
  },
  waitForIdle: waitForGatewayIdle,
  launchConfig: launchGatewayConfig,
  waitModelIdentity: waitForModelIdentity,
  activate: selectInferenceService,
});
const inferenceGateway = createInferenceGateway({
  scheduler: gpuScheduler,
  canShare: (item, prepared) => prepareGatewayModel.canShare(item, prepared),
  available: () =>
    !startupRecovery && !gatewayMaintenance && !settingsRestore.busy() && !launchPending && !launchJobs.current(),
  prepare: async (item) => {
    if (!gatewayResponses.get(item.body)?.trustedInternal)
      await validateGatewayClientExecution({ registry: gatewayRegistry, ...item });
    if (item.alias === "current" && judgeRunner.foregroundBaseline()) {
      await selectInferenceService(judgeRunner.foregroundBaseline().serviceId);
    }
    const prepared = await prepareGatewayModel(item);
    const state = await inferenceLaunchState();
    return { ...prepared, configFingerprint: launchFingerprint(state.value) };
  },
  forward: async (item) => {
    const connection = gatewayResponses.get(item.body);
    if (!connection?.trustedInternal) await validateGatewayClientExecution({ registry: gatewayRegistry, ...item });
    const options = {
      ...item,
      target:
        item.endpoint === "embeddings"
          ? inferenceChatUrl().replace(/chat\/completions$/, "embeddings")
          : inferenceChatUrl(),
      apiKey: config.inference?.apiKey,
    };
    if (connection?.collect) {
      const forwardStarted = performance.now();
      const result = await collectCheckedCompletion(options);
      return {
        ...result,
        durationMs: Math.round(performance.now() - connection.startedMs),
        firstTokenMs:
          result.firstTokenMs == null ? null : Math.round(result.firstTokenMs + forwardStarted - connection.startedMs),
        configFingerprint: item.prepared.configFingerprint,
      };
    }
    return forwardGatewayResponse({ ...options, response: connection.response });
  },
  record: async (meta) => {
    const recorded = await gatewayRegistry.recordRequest(meta);
    noteGatewayGeneration([recorded]);
    return recorded;
  },
});
gatewayRegistry
  .publicState()
  .then((state) => noteGatewayGeneration(state.recentRequests))
  .catch(() => undefined);
const handleGateway = createGatewayHandler({
  registry: gatewayRegistry,
  gateway: inferenceGateway,
  readBody: readJsonBody,
  tailscaleAllowed: (request) => !requireTailscaleIdentity || Boolean(clientIdentity(request)),
  forwardResponses: gatewayResponses,
  admissionsAllowed: () => !startupRecovery && !gatewayMaintenance && !settingsRestore.busy(),
});
const gatewayLaunchTransition = createGatewayLaunchTransition({
  notify: notifications.notify,
  inspectBaseline: async ({ service, value }) => {
    const before = await checkService(service);
    const args = before.pid
      ? (await readFile(`/proc/${before.pid}/cmdline`, "utf8").catch(() => "")).split("\0").slice(1).filter(Boolean)
      : [];
    return { healthy: before.healthy, matches: args.length > 0 && args.join("\0") === value.args.join("\0") };
  },
  writeConfig: writePrivateJson,
  restart: (service) => systemdAction(service, "restart"),
  stop: (service) => systemdAction(service, "stop"),
  verify: async (service, modelPath) => {
    await waitForHealthyService(service, new Date(Date.now() - 1000).toISOString());
    await waitForModelIdentity(modelPath);
  },
  remember: (next) =>
    store.update((state) => {
      state.lastWorkingLaunch = { config: next, verifiedAt: new Date().toISOString() };
    }),
});

function foregroundConfig() {
  return (
    judgeRunner.foregroundConfig() ??
    shootoutRunner.foregroundConfig() ??
    tuningRunner.foregroundConfig() ??
    benchmarkRunner.foregroundConfig()
  );
}
function launchFingerprint(value) {
  return createHash("sha256")
    .update(JSON.stringify({ executable: value.executable, args: value.args }))
    .digest("hex");
}
async function requireRunningLaunchMatch(runtime, state) {
  const service = await checkService(state.service);
  const args = service.pid
    ? (await readFile(`/proc/${service.pid}/cmdline`, "utf8").catch(() => "")).split("\0").slice(1).filter(Boolean)
    : [];
  if (
    !service.healthy ||
    !args.length ||
    args.join("\0") !== state.value.args.join("\0") ||
    runtime.model.path !== state.value.modelPath
  )
    throw Object.assign(
      new Error(
        "The running model does not match Orbit's saved launch configuration. Relaunch it from Inference before measuring it.",
      ),
      { status: 409 },
    );
}

async function restoreBackgroundConfig(next) {
  const state = await inferenceLaunchState();
  const desired = withIdlePolicy(next, config.inference?.idleSeconds);
  const current = await checkService(state.service);
  const args = current.pid
    ? (await readFile(`/proc/${current.pid}/cmdline`, "utf8").catch(() => "")).split("\0").slice(1).filter(Boolean)
    : [];
  if (current.healthy && args.join("\0") === desired.args.join("\0")) return;
  const checks = await checkLaunchPreflight(desired, state.service);
  if (!checks.ok)
    throw new Error(
      checks.checks
        .filter((check) => !check.ok)
        .map((check) => check.detail)
        .join("\n"),
    );
  await waitForGatewayIdle(state.service, new AbortController().signal);
  await gatewayLaunchTransition(desired, state);
}

const inferenceChecks = createInferenceChecks({
  store,
  describe: async (alias) => {
    if (startupRecovery || gatewayMaintenance || settingsRestore.busy() || launchPending || launchJobs.current())
      throw Object.assign(new Error("Wait for host settings or model launch to finish"), { status: 409 });
    const current = await inferenceLaunchState();
    const desired =
      alias === "current" ? (foregroundConfig() ?? current.value) : (await gatewayRegistry.getAlias(alias))?.config;
    if (!desired) throw Object.assign(new Error("Unknown model alias"), { status: 404 });
    const configured = withIdlePolicy(desired, config.inference?.idleSeconds);
    return {
      modelPath: configured.modelPath,
      configFingerprint: launchFingerprint(configured),
      config: structuredClone(configured),
    };
  },
  complete: async ({ body, signal, desiredConfig }) => {
    gatewayResponses.set(body, { trustedInternal: true, collect: true, desiredConfig, startedMs: performance.now() });
    try {
      return await inferenceGateway.submit({
        client: { id: "internal:checks", name: "Orbit checks" },
        alias: body.model,
        body,
        signal,
      });
    } finally {
      gatewayResponses.delete(body);
    }
  },
});
await inferenceChecks.recover();

async function describeJudge(alias) {
  if (startupRecovery || gatewayMaintenance || settingsRestore.busy() || launchPending || launchJobs.current())
    throw Object.assign(new Error("Wait for host settings or model launch to finish"), { status: 409 });
  const current = await inferenceLaunchState();
  const runtime = await inferenceRuntimeStatus({ freshService: true });
  if (!runtime.healthy) throw Object.assign(new Error("Start a healthy managed model before judging"), { status: 409 });
  await requireRunningLaunchMatch(runtime, current);
  const saved =
    alias === "current"
      ? { config: current.value, serviceId: current.service.id }
      : await withAliasStack(await gatewayRegistry.getAlias(alias));
  if (!saved) throw Object.assign(new Error("Unknown judge alias"), { status: 404 });
  const desired = withIdlePolicy(saved.config, config.inference?.idleSeconds);
  return {
    modelPath: desired.modelPath,
    configFingerprint: launchFingerprint(desired),
    config: structuredClone(desired),
    serviceId: saved.serviceId ?? current.service.id,
    switchRequired:
      (saved.serviceId ?? current.service.id) !== current.service.id ||
      launchFingerprint(desired) !== launchFingerprint(current.value),
    baseline: { serviceId: current.service.id, config: structuredClone(current.value) },
  };
}
const judgeCompletion = createJudgeCompletion({
  prepare: async ({ alias, body, signal, description }) => {
    // A named cross-stack alias uses the loader's existing stack transition.
    // Alias editing is excluded while a judge job is active.
    const sameStack = description.serviceId === description.baseline.serviceId;
    if (sameStack) gatewayResponses.set(body, { desiredConfig: description.config });
    try {
      if (sameStack) await selectInferenceService(description.serviceId);
      const prepared = await prepareGatewayModel({ alias, body, signal });
      const state = await inferenceLaunchState();
      if (state.service.id !== description.serviceId)
        throw new Error("The judge alias changed stacks; restart judging");
      return { ...prepared, configFingerprint: launchFingerprint(state.value) };
    } finally {
      gatewayResponses.delete(body);
    }
  },
  target: inferenceChatUrl,
  apiKey: config.inference?.apiKey,
});
const judgeRunner = createJudgeRunner({
  store,
  scheduler: gpuScheduler,
  available: () =>
    !startupRecovery &&
    !gatewayMaintenance &&
    !settingsRestore.busy() &&
    !launchPending &&
    !launchJobs.current() &&
    !benchmarkRunner.current() &&
    !tuningRunner.current() &&
    !shootoutRunner.current() &&
    !inferenceChecks.current(),
  describe: describeJudge,
  complete: judgeCompletion,
  restore: async (baseline) => {
    await selectInferenceService(baseline.serviceId);
    await restoreBackgroundConfig(baseline.config);
  },
});
const idleSupport = cachedSampler(async () => {
  try {
    const { value } = await inferenceLaunchState();
    const help = await run(value.executable, ["--help"], { cwd: value.workingDirectory, timeoutMs: 15000 });
    return {
      supported: /(?:^|\s)--sleep-idle-seconds(?:\s|$)/m.test(`${help.stdout}\n${help.stderr}`),
      executable: value.executable,
    };
  } catch {
    return { supported: false, reason: "Configure a readable llama.cpp executable in Inference first" };
  }
}, 60_000);

async function waitForGatewayIdle(service, signal) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const current = await checkService(service);
    if (!current.healthy && ["stopped", "failed"].includes(current.state)) return;
    if (current.healthy) {
      const propsTarget = new URL("/props", inferenceChatUrl());
      const props = await fetch(propsTarget, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
        headers: config.inference?.apiKey ? { authorization: `Bearer ${config.inference.apiKey}` } : {},
      })
        .then((result) => (result.ok ? result.json() : null))
        .catch(() => null);
      if (props?.is_sleeping === true) return;
      const target = new URL("/slots", inferenceChatUrl());
      let slots;
      try {
        const response = await fetch(target, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
          headers: config.inference?.apiKey ? { authorization: `Bearer ${config.inference.apiKey}` } : {},
        });
        if (response.ok) slots = await response.json();
      } catch {
        signal.throwIfAborted();
      }
      if (!Array.isArray(slots) || !slots.length || slots.some((slot) => typeof slot.is_processing !== "boolean"))
        throw Object.assign(
          new Error("Cannot verify that the model is idle; enable llama.cpp slots before switching"),
          { status: 503, code: "model_idle_unavailable" },
        );
      if (slots.every((slot) => !slot.is_processing)) return;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  throw Object.assign(new Error("The model is still busy; no running request was interrupted"), {
    status: 503,
    code: "model_busy_timeout",
  });
}

async function launchGatewayConfig(next, state, previous = state) {
  launchPending = true;
  try {
    if (previous.service.id === state.service.id) {
      await gatewayLaunchTransition(next, state);
      return;
    }
    // Loading another stack: systemd's Conflicts= stops the stack that was serving.
    await selectInferenceService(state.service.id);
    try {
      await gatewayLaunchTransition(next, state);
    } catch (error) {
      await selectInferenceService(previous.service.id).catch(() => undefined);
      const wasServing = await checkService(previous.service)
        .then((item) => item.healthy)
        .catch(() => false);
      if (!wasServing) {
        try {
          await systemdAction(previous.service, "start");
          await waitForHealthyService(previous.service, new Date(Date.now() - 1000).toISOString());
        } catch {
          throw Object.assign(
            new Error(`${error.message} The previous stack could not be restarted; inspect Services.`),
            { status: 502, code: "model_rollback_failed" },
          );
        }
      }
      throw error;
    }
  } finally {
    launchPending = false;
  }
}

async function persistConfig(nextConfig) {
  const temporary = `${configPath}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(nextConfig, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, configPath);
  config = nextConfig;
}

function shellWords(commandLine) {
  const words = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const character of commandLine) {
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (/\s/.test(character)) {
      if (current) {
        words.push(current);
        current = "";
      }
      continue;
    }
    current += character;
  }
  if (escaped || quote)
    throw Object.assign(new Error("Start command has an unfinished quote or escape"), { status: 400 });
  if (current) words.push(current);
  if (!words.length) throw Object.assign(new Error("Start command is required"), { status: 400 });
  return words;
}

function loopbackHealthUrl(value) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Object.assign(new Error("Health URL must be a valid URL"), { status: 400 });
  }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw Object.assign(new Error("Health checks must use a loopback HTTP URL"), { status: 400 });
  }
  return url.toString();
}

function appendLog(id, stream, chunk) {
  const entries = logBuffers.get(id) ?? [];
  const lines = String(chunk).split(/\r?\n/).filter(Boolean);
  for (const line of lines) entries.push({ at: new Date().toISOString(), stream, message: line.slice(0, 4000) });
  if (entries.length > 600) entries.splice(0, entries.length - 600);
  logBuffers.set(id, entries);
}

function run(command, args = [], options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${command} timed out`));
    }, options.timeoutMs ?? 5000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolveRun({ stdout, stderr });
      else reject(new Error(stderr.trim() || `${command} exited with ${code}`));
    });
  });
}

const authorize = createAuthorizer({ requireTailscaleIdentity, basicAuthUser, basicAuthPassword });
const guardRequest = createRequestGuard({
  bindHost: host,
  machineHostname: os.hostname(),
  allowedHosts: process.env.ORBIT_ALLOWED_HOSTS,
  requireTailscaleIdentity,
});

async function gpuTelemetry() {
  try {
    const { stdout } = await run(
      "nvidia-smi",
      [
        "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit",
        "--format=csv,noheader,nounits",
      ],
      { timeoutMs: 3000 },
    );
    return stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line, index) => {
        const [name, utilization, memoryUsed, memoryTotal, temperature, powerDraw, powerLimit] = line
          .split(",")
          .map((part) => part.trim());
        return {
          index,
          name,
          utilization: gpuMeasurement(utilization),
          memoryUsedMiB: gpuMeasurement(memoryUsed),
          memoryTotalMiB: gpuMeasurement(memoryTotal),
          temperatureC: gpuMeasurement(temperature),
          powerDrawW: gpuMeasurement(powerDraw),
          powerLimitW: gpuMeasurement(powerLimit),
        };
      });
  } catch (error) {
    return { unavailable: true, reason: error.code === "ENOENT" ? "nvidia-smi is not installed" : error.message };
  }
}

async function diskTelemetry(pathname = "/") {
  try {
    const { stdout } = await run("df", ["-Pk", "--", pathname], { timeoutMs: 3000 });
    const line = stdout.trim().split("\n").at(-1)?.trim().split(/\s+/);
    if (!line || line.length < 6) throw new Error("Unexpected df output");
    const total = Number(line[1]) * 1024;
    const used = Number(line[2]) * 1024;
    return {
      totalBytes: total,
      usedBytes: used,
      percent: Number.parseInt(line[4], 10),
      mount: line.slice(5).join(" "),
    };
  } catch (error) {
    return { unavailable: true, reason: error.message };
  }
}

async function systemTelemetry() {
  const total = os.totalmem();
  const used = total - os.freemem();
  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    uptimeSeconds: optionalMeasurement(() => os.uptime()),
    cpu: {
      model: os.cpus()[0]?.model ?? "Unknown CPU",
      cores: os.cpus().length,
      load1: os.loadavg()[0],
      percent: sampleCpu(os.cpus()),
    },
    memory: { totalBytes: total, usedBytes: used, percent: Math.round((used / total) * 100) },
    disk: await diskTelemetry(),
    gpu: await gpuTelemetry(),
    identity: null,
    sampledAt: new Date().toISOString(),
  };
}

function parseModelName(filename, sizeBytes, fullPath) {
  const stem = filename.replace(/\.gguf$/i, "");
  const quant = stem.match(/(?:^|[-_.])(IQ\d(?:_[A-Z0-9]+)*|Q\d(?:_[A-Z0-9]+)*)$/i)?.[1]?.toUpperCase() ?? "Unknown";
  const params = stem.match(/(?:^|[-_.])(\d+(?:\.\d+)?B)(?:[-_.]|$)/i)?.[1]?.toUpperCase() ?? "Unknown";
  const vision = /llava|vision|vl[-_.]|mmproj/i.test(stem);
  const name = stem
    .replace(/[-_.](?:IQ\d|Q\d)(?:_[A-Z0-9]+)*$/i, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    id: Buffer.from(fullPath).toString("base64url"),
    name,
    filename,
    path: fullPath,
    sizeBytes,
    quantization: quant,
    parameters: params,
    format: "GGUF",
    vision,
    modifiedAt: null,
  };
}

async function scanModels() {
  const found = [];
  const seenFiles = new Set();
  const roots = config.modelDirectories.map((path) => resolve(path));
  async function walk(directory, depth = 0) {
    if (depth > 5 || found.length >= 5000) return;
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        if (entry.name.startsWith(".")) return;
        const fullPath = join(directory, entry.name);
        if (entry.isDirectory()) return walk(fullPath, depth + 1);
        if (!entry.isFile() || extname(entry.name).toLowerCase() !== ".gguf") return;
        // A parent folder and one of its children may both be configured roots.
        // Reserve before awaiting stat so concurrent walks cannot add the same file.
        if (seenFiles.has(fullPath)) return;
        seenFiles.add(fullPath);
        try {
          const info = await stat(fullPath);
          const model = applyGgufMetadata(
            parseModelName(entry.name, info.size, fullPath),
            await readGgufMetadata(fullPath),
          );
          model.modifiedAt = info.mtime.toISOString();
          found.push(model);
        } catch {
          /* File disappeared during scan. */
        }
      }),
    );
  }
  await Promise.all(roots.map((root) => walk(root)));
  return { roots, models: found.sort((a, b) => b.sizeBytes - a.sizeBytes), scannedAt: new Date().toISOString() };
}

function serviceById(id) {
  return config.services.find((service) => service.id === id);
}

// Stacks whose launch settings Orbit manages: a user systemd unit plus a launcher config file.
function launcherServices() {
  return config.services.filter((service) => service.systemd?.unit && service.launcher?.configPath);
}

function isInferenceId(id) {
  return launcherServices().some((service) => service.id === id);
}

// The inference service that launch settings, runtime telemetry, chat, benchmarks and idle policy follow.
function inferenceService() {
  const candidates = launcherServices();
  return candidates.find((service) => service.id === activeInferenceId) ?? candidates[0] ?? serviceById("llama-cpp");
}

async function selectInferenceService(id) {
  if (!isInferenceId(id))
    throw Object.assign(new Error("That service has no managed launch settings"), { status: 404 });
  if (id === activeInferenceId) return inferenceService();
  activeInferenceId = id;
  await store.update((state) => {
    state.activeInferenceServiceId = id;
  });
  return inferenceService();
}

// Aliases saved before stacks existed carry no stack; the launcher executable identifies the owner.
async function stackForConfig(launch) {
  for (const service of launcherServices()) {
    const state = await inferenceLaunchState(service.id).catch(() => null);
    if (state && state.value.executable === launch?.executable) return service.id;
  }
  return null;
}

async function withAliasStack(alias) {
  return alias && !alias.serviceId ? { ...alias, serviceId: await stackForConfig(alias.config) } : alias;
}

// Point the configured chat endpoint at the active stack when it targets any stack's port.
function inferenceChatUrl(fallback = "http://127.0.0.1:1234/v1/chat/completions") {
  const url = new URL(config.inference?.chatUrl ?? fallback);
  const active = inferenceService();
  if (active?.port && launcherServices().some((service) => service.port && String(service.port) === (url.port || "80")))
    url.port = String(active.port);
  return url.toString();
}

async function systemdStatus(service) {
  const unit = requireUserServiceUnit(service.systemd?.unit);
  const { stdout } = await run(
    "systemctl",
    [
      "--user",
      "show",
      unit,
      "--property=LoadState",
      "--property=ActiveState",
      "--property=SubState",
      "--property=MainPID",
      "--property=NRestarts",
      "--property=ExecMainCode",
      "--property=ExecMainStatus",
      "--property=Result",
      "--property=ExecMainStartTimestamp",
      "--property=ExecMainStartTimestampMonotonic",
      "--no-pager",
    ],
    { timeoutMs: 5000 },
  );
  return { unit, ...parseSystemdShow(stdout) };
}

async function systemdAction(service, action) {
  const unit = requireUserServiceUnit(service.systemd?.unit);
  if (!["start", "stop", "restart"].includes(action))
    throw Object.assign(new Error("Unsupported systemd action"), { status: 400 });
  if (action !== "start") expectedStops.mark(service.id);
  appendLog(service.id, "orbit", `systemctl --user ${action} ${unit}`);
  try {
    await run("systemctl", ["--user", action, unit], { timeoutMs: service.systemd?.timeoutMs ?? 120_000 });
  } finally {
    if (action !== "start") expectedStops.finish(service.id);
  }
  if (action !== "stop")
    await new Promise((resolveAction) => setTimeout(resolveAction, service.systemd?.startupDelayMs ?? 1200));
  return checkService(service);
}

async function serviceLogs(id, since = null) {
  const service = serviceById(id);
  if (!service) throw Object.assign(new Error("Unknown service"), { status: 404 });
  if (!service.systemd?.unit) return logBuffers.get(id) ?? [];
  const unit = requireUserServiceUnit(service.systemd.unit);
  try {
    const args = ["--user-unit", unit, "--lines", "200", "--no-pager", "--output", "short-iso"];
    if (since) args.push("--since", since);
    const { stdout } = await run("journalctl", args, { timeoutMs: 8000 });
    return stdout.split(/\r?\n/).filter(Boolean).map(parseJournalLine);
  } catch (error) {
    return [
      ...(logBuffers.get(id) ?? []),
      { at: new Date().toISOString(), stream: "orbit", message: `Unable to read ${unit} journal: ${error.message}` },
    ];
  }
}

async function tcpHealth(hostname, servicePort, timeoutMs = 1200) {
  return new Promise((resolveHealth) => {
    const socket = createConnection({ host: hostname, port: servicePort });
    const done = (healthy) => {
      socket.destroy();
      resolveHealth(healthy);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function checkService(service) {
  const tracked = processes.get(service.id);
  let unitState = null;
  if (service.systemd?.unit) {
    try {
      unitState = await systemdStatus(service);
    } catch (error) {
      unitState = {
        unit: service.systemd.unit,
        active: false,
        failed: true,
        pid: null,
        startedAt: null,
        subState: "unavailable",
        error: error.message,
      };
    }
  }
  let healthy = false;
  let detail = "Not running";
  if (service.health?.url) {
    try {
      const response = await fetch(service.health.url, {
        signal: AbortSignal.timeout(service.health.timeoutMs ?? 1500),
      });
      healthy = response.ok;
      detail = `HTTP ${response.status}`;
    } catch (error) {
      detail = error.name === "TimeoutError" ? "Health check timed out" : "Connection refused";
    }
  } else if (service.health?.port ?? service.port) {
    healthy = await tcpHealth(service.health?.host ?? "127.0.0.1", service.health?.port ?? service.port);
    detail = healthy ? "TCP connection accepted" : "Port closed";
  } else if (tracked) {
    healthy = !tracked.child.killed && tracked.child.exitCode === null;
    detail = healthy ? "Process running" : "Process exited";
  }
  const managed = service.managed !== false && Boolean(service.systemd?.unit || service.launch?.command);
  const state = unitState
    ? unitState.failed
      ? "failed"
      : unitState.active
        ? "running"
        : "stopped"
    : healthy
      ? "running"
      : tracked
        ? "failed"
        : "stopped";
  const command = service.systemd?.unit
    ? `systemctl --user status ${service.systemd.unit}`
    : service.launch?.command
      ? [service.launch.command, ...(service.launch.args ?? [])].join(" ")
      : null;
  let name = service.name;
  if (isInferenceId(service.id)) {
    try {
      const { value } = await inferenceLaunchState(service.id);
      name = `${basename(value.modelPath, extname(value.modelPath))} · llama.cpp`;
    } catch {
      /* Keep the configured service name if its launch state is unavailable. */
    }
  }
  const uptimeSeconds =
    unitState?.startMonotonicSeconds != null
      ? Math.max(0, Math.floor(os.uptime() - unitState.startMonotonicSeconds))
      : null;
  return {
    id: service.id,
    name,
    type: service.type ?? "Custom",
    group: service.group ?? "Ungrouped",
    port: service.port ?? null,
    managed,
    manager: service.systemd?.unit ? "systemd" : service.launch?.command ? "process" : "external",
    unit: service.systemd?.unit ?? null,
    userDefined: Boolean(service.userDefined),
    command,
    healthy,
    state,
    pid: unitState?.pid ?? tracked?.child.pid ?? null,
    restartCount: unitState?.restartCount ?? null,
    startedAt: unitState?.startedAt ?? tracked?.startedAt ?? null,
    uptimeSeconds,
    detail: unitState?.error ?? detail,
  };
}

async function listServices() {
  const services = await Promise.all(config.services.map(checkService));
  const active = inferenceService()?.id;
  return services.map((item) => ({ ...item, launchable: isInferenceId(item.id), activeInference: item.id === active }));
}

async function inferenceRuntimeStatus({ freshService = false } = {}) {
  const serviceDefinition = inferenceService();
  if (!serviceDefinition) throw Object.assign(new Error("The llama.cpp service is not configured"), { status: 404 });
  const service = freshService
    ? await checkService(serviceDefinition)
    : (await serviceSample()).find((item) => item.id === serviceDefinition.id);
  if (!service.healthy) return inferenceRuntimeTracker(buildInferenceRuntimeStatus({ service }));
  const chatTarget = new URL(inferenceChatUrl());
  const base = new URL(loopbackHealthUrl(new URL("/health", chatTarget).toString())).origin;
  const fetchJson = async (pathname, fallback) => {
    try {
      const response = await fetch(new URL(pathname, base), {
        signal: AbortSignal.timeout(2500),
        headers: config.inference?.apiKey ? { authorization: `Bearer ${config.inference.apiKey}` } : {},
      });
      return response.ok ? await response.json() : fallback;
    } catch {
      return fallback;
    }
  };
  const fetchText = async (pathname) => {
    try {
      const response = await fetch(new URL(pathname, base), {
        signal: AbortSignal.timeout(2500),
        headers: config.inference?.apiKey ? { authorization: `Bearer ${config.inference.apiKey}` } : {},
      });
      return response.ok ? await response.text() : "";
    } catch {
      return "";
    }
  };
  const props = await fetchJson("/props", {});
  const launch = await inferenceLaunchState().catch(() => null);
  const sleepEnabled = launchIdleSeconds(launch?.value) > 0;
  // GET /slots (and /metrics on some builds) resets native sleep's idle timer.
  // Do not issue either while idle with sleep enabled, or while actually asleep.
  const poll = mayPollSlots({ props, active: gpuScheduler.busy(), sleepEnabled });
  const [slots, metricsText] = await Promise.all([
    poll ? fetchJson("/slots", []) : [],
    poll ? fetchText("/metrics") : "",
  ]);
  if (!props.model_path && !props.model_alias)
    throw Object.assign(new Error("The model is not returning telemetry. Retrying shortly."), { status: 503 });
  const metrics = parsePrometheusMetrics(metricsText);
  const gauge = metrics.get("llamacpp:predicted_tokens_seconds");
  const hasCounterPair =
    metrics.has("llamacpp:tokens_predicted_total") && metrics.has("llamacpp:tokens_predicted_seconds_total");
  const logs =
    props.is_sleeping !== true && (!metricsText.trim() || (!(Number.isFinite(gauge) && gauge > 0) && !hasCounterPair))
      ? await serviceLogs(serviceDefinition.id, service.startedAt)
      : [];
  const status = buildInferenceRuntimeStatus({ props, slots, metricsText, logs, service, metricsSuppressed: !poll });
  const tracked = inferenceRuntimeTracker(status, metricsText);
  observedThroughput = {
    at: Date.now(),
    value: tracked.sleeping || tracked.throughput.stale ? null : tracked.throughput.tokensPerSecond,
  };
  return tracked.requests
    ? {
        ...tracked,
        requests: {
          ...tracked.requests,
          lastActivityAt: latestGenerationActivity(
            tracked.requests.lastActivityAt,
            gatewayLastGenerationAt ? [{ status: "completed", finishedAt: gatewayLastGenerationAt }] : [],
          ),
        },
      }
    : tracked;
}

function validateLaunch(service) {
  if (!service.launch?.command || typeof service.launch.command !== "string")
    throw Object.assign(new Error("Service has no configured launch command"), { status: 400 });
  if (service.launch.args && !Array.isArray(service.launch.args))
    throw Object.assign(new Error("Launch args must be an array"), { status: 400 });
}

async function startService(service) {
  if (service.systemd?.unit) return systemdAction(service, "start");
  validateLaunch(service);
  const existing = processes.get(service.id);
  if (existing?.child.exitCode === null && !existing.child.killed) return checkService(service);
  const child = spawn(service.launch.command, service.launch.args ?? [], {
    cwd: service.launch.cwd || undefined,
    env: { ...process.env, ...(service.launch.env ?? {}) },
    shell: false,
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tracked = { child, startedAt: new Date().toISOString() };
  processes.set(service.id, tracked);
  appendLog(service.id, "orbit", `Starting ${service.launch.command} ${(service.launch.args ?? []).join(" ")}`);
  child.stdout.on("data", (chunk) => appendLog(service.id, "stdout", chunk));
  child.stderr.on("data", (chunk) => appendLog(service.id, "stderr", chunk));
  child.on("error", (error) => appendLog(service.id, "orbit", error.message));
  child.on("exit", (code, signal) =>
    appendLog(service.id, "orbit", `Process exited code=${code ?? "null"} signal=${signal ?? "none"}`),
  );
  await new Promise((resolveStart) => setTimeout(resolveStart, service.launch.startupDelayMs ?? 350));
  return checkService(service);
}

async function stopService(service) {
  expectedStops.mark(service.id);
  if (service.systemd?.unit) return systemdAction(service, "stop");
  const tracked = processes.get(service.id);
  if (service.stop?.command) {
    await run(service.stop.command, service.stop.args ?? [], {
      cwd: service.stop.cwd || undefined,
      timeoutMs: service.stop.timeoutMs ?? 8000,
    });
  } else if (tracked?.child.exitCode === null) {
    tracked.child.kill(service.stop?.signal ?? "SIGTERM");
    const deadline = Date.now() + (service.stop?.timeoutMs ?? 8000);
    while (tracked.child.exitCode === null && Date.now() < deadline)
      await new Promise((resolveStop) => setTimeout(resolveStop, 100));
    if (tracked.child.exitCode === null) tracked.child.kill("SIGKILL");
  }
  processes.delete(service.id);
  expectedStops.finish(service.id);
  appendLog(service.id, "orbit", "Service stopped");
  return checkService(service);
}

async function serviceAction(id, action) {
  const service = serviceById(id);
  if (!service) throw Object.assign(new Error("Unknown service"), { status: 404 });
  if (service.managed === false)
    throw Object.assign(
      new Error("This service is externally managed; Orbit will monitor it without stopping or restarting it"),
      { status: 409 },
    );
  if (action === "start") return startService(service);
  if (action === "stop") return stopService(service);
  if (action === "restart" && service.systemd?.unit) return systemdAction(service, "restart");
  if (action === "restart") {
    await stopService(service);
    return startService(service);
  }
  throw Object.assign(new Error("Unknown action"), { status: 404 });
}

async function inferenceLaunchState(serviceId = null) {
  const service = serviceId ? serviceById(serviceId) : inferenceService();
  if (!service) throw Object.assign(new Error("The llama.cpp service is not configured"), { status: 404 });
  if (!service.systemd?.unit || !service.launcher?.configPath) {
    throw Object.assign(new Error("The llama.cpp service has not been upgraded to Orbit's configurable launcher"), {
      status: 409,
    });
  }
  const pathname = resolve(service.launcher.configPath);
  let value;
  try {
    value = JSON.parse(await readFile(pathname, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT")
      throw Object.assign(new Error(`The managed launch configuration is missing: ${pathname}`), { status: 409 });
    throw Object.assign(new Error(`Unable to read the managed launch configuration: ${error.message}`), {
      status: 500,
    });
  }
  return { service, pathname, value };
}

async function writePrivateJson(pathname, value) {
  await mkdir(dirname(pathname), { recursive: true });
  const temporary = `${pathname}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, pathname);
}

async function requireIndexedModel(pathname, label = "Model") {
  let target;
  try {
    target = await realpath(pathname);
    const info = await stat(target);
    if (!info.isFile() || extname(target).toLowerCase() !== ".gguf") throw new Error("not a GGUF file");
  } catch (error) {
    throw Object.assign(new Error(`${label} is not a readable GGUF file: ${error.message}`), { status: 400 });
  }
  const roots = await Promise.all((config.modelDirectories ?? []).map((root) => realpath(root).catch(() => null)));
  const indexed = roots.some(
    (root) => root && !relative(root, target).startsWith("..") && !isAbsolute(relative(root, target)),
  );
  if (!indexed)
    throw Object.assign(new Error(`${label} must be inside one of Orbit's configured model directories`), {
      status: 400,
    });
  return target;
}

async function validateAuxiliaryModels(extraArgs) {
  for (let index = 0; index < extraArgs.length; index += 1) {
    if (["--mmproj", "--spec-draft-model"].includes(extraArgs[index])) {
      if (!extraArgs[index + 1])
        throw Object.assign(new Error(`${extraArgs[index]} needs a GGUF path`), { status: 400 });
      await requireIndexedModel(extraArgs[index + 1], extraArgs[index]);
      index += 1;
    }
  }
}

async function waitForHealthyService(service, since = null) {
  const deadline = Date.now() + (service.launcher?.startupTimeoutMs ?? 300_000);
  let latest;
  while (Date.now() < deadline) {
    latest = await checkService(service);
    if (latest.healthy) return latest;
    if (latest.state === "failed") {
      const logs = await serviceLogs(service.id, since);
      throw new Error(summarizeLaunchFailure(logs, latest.detail || "llama.cpp exited while loading"));
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 1500));
  }
  throw new Error(latest?.detail || "llama.cpp did not become healthy before the startup timeout");
}

async function waitForModelIdentity(expectedPath) {
  const deadline = Date.now() + 15_000;
  let detail = "Model identity unavailable";
  while (Date.now() < deadline) {
    try {
      const runtime = await inferenceRuntimeStatus({ freshService: true });
      if (runtime.healthy && runtime.model.path === expectedPath) return runtime;
      detail = `expected ${expectedPath}, found ${runtime.model.path || "unknown"}`;
    } catch (error) {
      detail = error.message;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 750));
  }
  throw new Error(`Model verification failed: ${detail}`);
}

async function applyInferenceLaunch(body) {
  if (
    startupRecovery ||
    gpuScheduler.busy() ||
    inferenceChecks.current() ||
    inferenceGateway.busy() ||
    launchPending ||
    launchJobs.current() ||
    benchmarkRunner.current() ||
    tuningRunner.current() ||
    shootoutRunner.current() ||
    judgeRunner.current()
  )
    throw Object.assign(new Error("Wait for active model work or checks to finish"), { status: 409 });
  launchPending = true;
  try {
    return await applyInferenceLaunchUnlocked(body);
  } finally {
    launchPending = false;
  }
}

async function applyInferenceLaunchUnlocked(body) {
  const { service, pathname, value: previous } = await inferenceLaunchState();
  const next = createLlamaLaunchConfig(body, previous, service.port ?? 1234);
  next.modelPath = await requireIndexedModel(next.modelPath);
  next.args[next.args.indexOf("--model") + 1] = next.modelPath;
  await validateAuxiliaryModels(next.extraArgs);
  const preflight = await checkLaunchPreflight(next, service);
  if (!preflight.ok)
    throw Object.assign(
      new Error(
        preflight.checks
          .filter((item) => !item.ok)
          .map((item) => `${item.name}: ${item.detail}`)
          .join("\n"),
      ),
      { status: 400 },
    );
  await writePrivateJson(pathname, next);
  appendLog(service.id, "orbit", `Applying launch configuration for ${next.modelPath}`);
  try {
    const launchStartedAt = new Date(Date.now() - 1000).toISOString();
    await systemdAction(service, "restart");
    const status = await waitForHealthyService(service, launchStartedAt);
    return { config: publicLaunchConfig(next), service: status };
  } catch (error) {
    appendLog(service.id, "orbit", `Launch failed; restoring previous configuration: ${error.message}`);
    await writePrivateJson(pathname, previous);
    try {
      const rollbackStartedAt = new Date(Date.now() - 1000).toISOString();
      await systemdAction(service, "restart");
      await waitForHealthyService(service, rollbackStartedAt);
    } catch (rollbackError) {
      throw Object.assign(new Error(`Launch failed and rollback also failed: ${rollbackError.message}`), {
        status: 502,
      });
    }
    throw Object.assign(new Error(`Launch failed; the previous working configuration was restored: ${error.message}`), {
      status: 502,
    });
  }
}

async function checkLaunchPreflight(next, service) {
  return launchPreflight(next, {
    run,
    requireModel: requireIndexedModel,
    port: service.port ?? 1234,
    gpuMemory: async () => {
      const gpus = await gpuTelemetry();
      return Array.isArray(gpus) && gpus.length === 1 ? gpus[0].memoryTotalMiB * 1024 ** 2 : null;
    },
    ownedPort: async (port) => {
      const current = await checkService(service);
      if (!current.pid) return false;
      // ProtectSystem's user namespace hides peer /proc fd ownership. Ask the
      // existing user service manager to run this fixed, read-only host query;
      // do not weaken the backend sandbox or trust a health URL as ownership.
      const { stdout } = await run("systemd-run", [
        "--user",
        "--quiet",
        "--wait",
        "--pipe",
        "--collect",
        "/usr/bin/ss",
        "-H",
        "-ltnp",
        `sport = :${port}`,
      ]);
      const listeners = stdout.trim().split("\n").filter(Boolean);
      return (
        listeners.length > 0 &&
        listeners.every((line) => {
          const pids = [...line.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1]));
          return pids.length > 0 && pids.every((pid) => pid === current.pid);
        })
      );
    },
  });
}

async function createService(body) {
  const name = requireString(body.name, "Service name", 80);
  const words = shellWords(requireString(body.command, "Start command", 2000));
  const portValue = body.port === "" || body.port == null ? null : Number(body.port);
  if (portValue !== null && (!Number.isInteger(portValue) || portValue < 1 || portValue > 65535)) {
    throw Object.assign(new Error("Port must be between 1 and 65535"), { status: 400 });
  }
  const cwd = body.cwd ? resolve(requireString(body.cwd, "Working directory", 1000)) : projectRoot;
  const healthUrl = loopbackHealthUrl(body.healthUrl);
  const baseId =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "service";
  let id = baseId;
  while (config.services.some((service) => service.id === id)) id = `${baseId}-${randomUUID().slice(0, 6)}`;
  const service = {
    id,
    name,
    type: typeof body.type === "string" && body.type.trim() ? body.type.trim().slice(0, 40) : "Custom",
    group: typeof body.group === "string" && body.group.trim() ? body.group.trim().slice(0, 40) : "Custom",
    port: portValue,
    managed: true,
    userDefined: true,
    launch: { command: words[0], args: words.slice(1), cwd, startupDelayMs: 800 },
    stop: { signal: "SIGTERM", timeoutMs: 10_000 },
    ...(healthUrl
      ? { health: { url: healthUrl, timeoutMs: 1500 } }
      : portValue
        ? { health: { host: "127.0.0.1", port: portValue, timeoutMs: 1500 } }
        : {}),
  };
  await persistConfig({ ...config, services: [...config.services, service] });
  appendLog(id, "orbit", "Service definition created");
  return checkService(service);
}

async function removeService(id) {
  const service = serviceById(id);
  if (!service) throw Object.assign(new Error("Unknown service"), { status: 404 });
  if (!service.userDefined)
    throw Object.assign(new Error("Built-in service definitions cannot be removed"), { status: 409 });
  if (processes.get(id)?.child.exitCode === null) await stopService(service);
  await persistConfig({ ...config, services: config.services.filter((item) => item.id !== id) });
  logBuffers.delete(id);
  return { ok: true, id };
}

async function completeChat(body, signal) {
  const inference = config.inference ?? {};
  const target = new URL(inferenceChatUrl("http://127.0.0.1:8080/v1/chat/completions"));
  const requestBody = { ...body, stream: false };
  const startedAt = performance.now();
  const upstream = await fetch(target, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(inference.apiKey ? { authorization: `Bearer ${inference.apiKey}` } : {}),
    },
    body: JSON.stringify(requestBody),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(inference.timeoutMs ?? 300_000)])
      : AbortSignal.timeout(inference.timeoutMs ?? 300_000),
  });
  const value = await upstream.json().catch(() => ({}));
  if (!upstream.ok)
    throw Object.assign(new Error(value.error?.message ?? value.error ?? `Inference returned ${upstream.status}`), {
      status: 502,
    });
  return { value, durationMs: Math.round(performance.now() - startedAt) };
}

const runBenchmark = (body, progress) => benchmarkRunner.run(body, progress);
function writeSse(response, event, value) {
  if (!response.destroyed && !response.writableEnded)
    response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
}

async function streamBenchmark(request, response) {
  const body = await readJsonBody(request);
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    "x-content-type-options": "nosniff",
  });
  try {
    const run = await runBenchmark(body, (progress) => writeSse(response, "progress", progress));
    writeSse(response, "complete", run);
  } catch (error) {
    writeSse(response, "error", { error: error.message ?? "Benchmark failed" });
  } finally {
    response.end();
  }
}

async function proxyChat(request, response) {
  const controller = new AbortController();
  const abort = () => {
    if (!response.writableFinished) controller.abort();
  };
  response.once("close", abort);
  request.once("aborted", abort);
  let body;
  try {
    if (startupRecovery || gatewayMaintenance || settingsRestore.busy())
      throw Object.assign(new Error("Orbit is recovering or saving settings; retry shortly"), {
        status: 503,
        code: "gateway_maintenance",
      });
    body = validateOrbitChatBody(await readJsonBody(request));
    body.stream ??= true;
    if (body.model !== "current" && !(await gatewayRegistry.getAlias(body.model)))
      throw Object.assign(new Error("This model alias no longer exists. Choose another model."), {
        status: 404,
        code: "model_not_found",
      });
    gatewayResponses.set(body, { response, trustedInternal: true });
    await inferenceGateway.submit({
      client: { id: "internal:chat", name: "Orbit chat" },
      alias: body.model,
      body,
      signal: controller.signal,
    });
  } catch (error) {
    gatewayError(response, error);
  } finally {
    if (body) gatewayResponses.delete(body);
    response.off("close", abort);
    request.off("aborted", abort);
  }
}

function proxyUi(request, response) {
  const target = new URL(request.url, config.uiTarget);
  const upstream = httpRequest(
    target,
    { method: request.method, headers: { ...request.headers, host: target.host } },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstream.on("error", (error) => json(response, 502, { error: "Orbit UI is unavailable", detail: error.message }));
  request.pipe(upstream);
}

// Read shared mutable state at the point of use, including after awaits.
const getConfig = () => config;
const getStartupRecovery = () => startupRecovery;
const getLaunchPending = () => launchPending;
const setLaunchPending = (value) => {
  launchPending = value;
};
const handleObservationHandler = createObservationHandler({ telemetryHistory, notifications });
const handleActivityHandler = createActivityHandler({ store });
// Keep contiguous handler segments in the original if-chain order.
const routeHandlers = [
  createGatewayOverviewHandler({
    gatewayRegistry,
    inferenceLaunchState,
    runtimeSample,
    foregroundConfig,
    gpuScheduler,
    stackForConfig,
    launcherServices,
    inferenceGateway,
  }),
  createWorkloadHandler({
    store,
    launchJobs,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    inferenceChecks,
    judgeRunner,
    gpuScheduler,
    inferenceGateway,
  }),
  createIdleHandler({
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
  }),
  createJudgeHandler({ judgeRunner, describeJudge, gatewayRegistry }),
  createChecksHandler({
    inferenceChecks,
    inferenceLaunchState,
    foregroundConfig,
    gatewayRegistry,
    launchFingerprint,
    getConfig,
    judgeRunner,
  }),
  createGatewayAliasesHandler({
    gatewayRegistry,
    inferenceGateway,
    getLaunchPending,
    launchJobs,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    inferenceLaunchState,
    checkService,
    store,
    checkLaunchPreflight,
  }),
  createShootoutsHandler({ store, shootoutRunner }),
  createTuningHandler({ store, tuningRunner, launchJobs }),
  createDownloadsHandler({ store, getConfig, modelDownloads }),
  createBackupHandler({
    getConfig,
    store,
    restorePreviews,
    inferenceGateway,
    getLaunchPending,
    launchJobs,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    settingsRestore,
  }),
  createDashboardHandler({ systemSample, serviceSample, runtimeSample }),
  createRecordingHandler({ getConfig, persistConfig }),
  createBenchmarkHistoryHandler({ benchmarkRunner, store, shootoutRunner }),
  createHostHandler({ systemSample }),
  createModelsHandler({ scanModels }),
  createServicesListHandler({ serviceSample }),
  createInferenceHandler({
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
  }),
  createHealthHistoryHandler({ store }),
  createLaunchHandler({ launchJobs, store }),
  createServiceHandler({ createService }),
  createStateHandler({ store }),
  createExperimentsHandler({ getConfig, store }),
  createPresetsHandler({ store }),
  createSuitesHandler({ store }),
  createPresetDeleteHandler({ store }),
  createBenchmarkExecutionHandler({ runBenchmark, streamBenchmark }),
  createConfigHandler({
    persistConfig,
    getConfig,
    reloadConfig: async () => {
      config = await loadConfig();
    },
  }),
  createChatHandler({ proxyChat }),
  createServiceActionHandler({
    removeService,
    serviceLogs,
    isInferenceId,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    inferenceGateway,
    getLaunchPending,
    launchJobs,
    selectInferenceService,
    inferenceLaunchState,
    checkService,
    setLaunchPending,
    serviceAction,
  }),
];

async function handleApi(request, response, url) {
  if (startupRecovery && !["GET", "HEAD", "OPTIONS"].includes(request.method))
    throw Object.assign(new Error("Orbit is recovering interrupted jobs; retry shortly"), { status: 503 });
  if (await handleObservationHandler(request, response, url)) return;
  if (
    request.method !== "GET" &&
    inferenceChecks.current() &&
    (/^\/api\/(config|settings\/restore|inference\/(idle|launch-config|launches|active)|gateway\/aliases)(\/|$)/.test(
      url.pathname,
    ) ||
      isInferenceId(decodeURIComponent(url.pathname.match(/^\/api\/services\/([^/]+)/)?.[1] ?? "")))
  )
    throw Object.assign(new Error("Wait for the compatibility or personal check to finish, or stop it first"), {
      status: 409,
    });
  if (request.method !== "GET" && inferenceGateway.busy() && /^\/api\/(config\/|settings\/restore)/.test(url.pathname))
    throw Object.assign(new Error("Wait for the active inference gateway request before changing host settings"), {
      status: 409,
    });
  if (await handleActivityHandler(request, response, url)) return;
  if (
    request.method !== "GET" &&
    (benchmarkRunner.current() || tuningRunner.current() || shootoutRunner.current() || judgeRunner.current()) &&
    /^\/api\/(config\/|settings\/restore|benchmark-suites|presets)/.test(url.pathname)
  )
    throw Object.assign(
      new Error("Wait for the active benchmark, tuning or shootout to finish and restore its configuration"),
      { status: 409 },
    );
  if (request.method !== "GET" && settingsRestore.busy())
    throw Object.assign(
      new Error(
        "Settings recovery must finish before further changes. Restart Orbit to recover the saved restore intent.",
      ),
      { status: 409 },
    );
  for (const handler of routeHandlers) if (await handler(request, response, url)) return;
  return json(response, 404, { error: "Unknown Orbit API route" });
}

// A backend restart must not leave persisted jobs appearing to run forever.
const startupState = await store.load();
if (startupState.launchJobs?.some((job) => activeLaunchStates.includes(job.status)))
  await store.update((state) => {
    for (const job of state.launchJobs)
      if (activeLaunchStates.includes(job.status)) {
        job.status = "interrupted";
        job.error =
          "Orbit restarted before verifying the launch. Check the current service and logs, or restore the last verified configuration.";
        job.finishedAt = new Date().toISOString();
      }
  });
if (startupState.benchmarkRuns.some((run) => run.status === "running"))
  await store.update((state) => {
    for (const run of state.benchmarkRuns)
      if (run.status === "running") {
        run.status = "interrupted";
        run.error = "Backend restarted before this run finished";
      }
  });

// Let the guard return the same JSON 421 for missing Host on all Node versions.
const server = createServer({ requireHostHeader: false }, async (request, response) => {
  try {
    const url = guardRequest(request);
    if (url.pathname === "/v1" || url.pathname.startsWith("/v1/")) return await handleGateway(request, response, url);
    if (!authorize(request)) return unauthorized(response);
    if (url.pathname.startsWith("/api/")) {
      if (
        ["GET", "HEAD", "OPTIONS"].includes(request.method) ||
        !/^\/api\/(settings|config|presets|benchmark-suites|services|gateway|inference\/idle|checks\/packs)(\/|$)/.test(
          url.pathname,
        )
      )
        await handleApi(request, response, url);
      else {
        const operation = apiMutationQueue.then(async () => {
          const blocksGateway = /^\/api\/(settings|config|gateway\/aliases|inference\/idle)(\/|$)/.test(url.pathname);
          if (blocksGateway) gatewayMaintenance = true;
          try {
            await handleApi(request, response, url);
          } finally {
            if (blocksGateway) gatewayMaintenance = false;
          }
        });
        apiMutationQueue = operation.catch(() => undefined);
        await operation;
      }
    } else proxyUi(request, response);
  } catch (error) {
    console.error(error);
    if (!response.headersSent)
      json(response, error.status ?? 500, {
        error: error.message ?? "Internal server error",
        // Only deliberate HTTP errors carry a client-facing code; errno codes stay server-side.
        ...(error.status && typeof error.code === "string" ? { code: error.code } : {}),
      });
    else response.end();
  }
});

function shutdown() {
  clearInterval(healthTimer);
  clearInterval(telemetryTimer);
  notifications.close();
  void inferenceGateway.close();
  inferenceChecks.close();
  judgeRunner.close();
  for (const { child } of processes.values()) if (child.exitCode === null) child.kill("SIGTERM");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
const observeHealth = () =>
  void (async () => {
    // Reconcile externally started stacks on the observer timer, never from GET.
    const running = (await serviceSample()).filter((item) => item.state === "running" && isInferenceId(item.id));
    if (running.length === 1 && running[0].id !== inferenceService()?.id && !launchPending && !launchJobs.current()) {
      await selectInferenceService(running[0].id).catch(() => undefined);
    }
    await healthHistory.observe();
  })().catch((error) => console.error("Health history observation failed", error.message));
const healthTimer = setInterval(observeHealth, 5000);
healthTimer.unref();
observeHealth();
const observeTelemetry = () =>
  void telemetryHistory.observe().catch(() => console.error("Telemetry history observation failed"));
const telemetryTimer = setInterval(observeTelemetry, 60000);
telemetryTimer.unref();
void (async () => {
  try {
    await tuningRunner.recover();
  } catch (error) {
    console.error("Tuning recovery failed", error.message);
  }
  try {
    await shootoutRunner.recover();
  } catch (error) {
    console.error("Shootout recovery failed", error.message);
  }
  try {
    await judgeRunner.recover();
  } catch (error) {
    console.error("Judge recovery failed", error.message);
  }
  startupRecovery = false;
  observeTelemetry();
})();
server.listen(port, host, () => console.log(`Orbit backend listening on http://${host}:${port} using ${configPath}`));
