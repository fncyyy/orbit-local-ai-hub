#!/usr/bin/env node

import { createSourceUpdate } from "./source-update.mjs";
import { httpError } from "./http-error.mjs";
import { spawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { createConnection } from "node:net";
import { createServer, request as httpRequest } from "node:http";
import { mkdir, readFile, realpath, rename, stat, writeFile, unlink } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { bindAddresses, connectHost, launchService, routeLaunch } from "./inference-endpoint.mjs";
import { displayArguments, requirePublicArguments } from "./credentials.mjs";
import { browserHeaders, uiRequest } from "./http-security.mjs";
import { clientIdentity, createAuthorizer, unauthorized, validateAccessConfig } from "./auth.mjs";
import { createRequestGuard } from "./request-guard.mjs";
import { createBenchmarkRunner, recordingSettings } from "./benchmark-runner.mjs";
import { cachedSampler, createCpuSampler, gpuMeasurement, fallbackGpuTelemetry, macMemoryUsed, optionalMeasurement } from "./telemetry.mjs";
import { createLlamaLaunchConfig, parseLaunchArguments, publicLaunchConfig, rebaseLaunchConfig } from "./inference-launch.mjs";
import { adaptLoadFlags, usesLegacyLoadFlags } from "./launch-capabilities.mjs";
import { summarizeLaunchFailure } from "./launch-failure.mjs";
import { detectPhysicalCores } from "./cpu-topology.mjs";
import { launchPreflight, simpleSupport, resolveManagedArguments } from "./launch-preflight.mjs";
import { scanModelFolders, validateModelSelection } from "./model-library.mjs";
import { createRemoteAccess } from "./remote-access.mjs";
import { createDesktopSettings } from "./desktop-update.mjs";
import { automaticLaunch, simpleOptions } from "./starter-models.mjs";
import { createMigration } from "./migration.mjs";
import { endpointMatches } from "./existing-engine.mjs";
import { createDiscovery } from "./discovery.mjs";
import { createLaunchJobs, activeLaunchStates } from "./launch-jobs.mjs";
import { createHealthHistory } from "./health-history.mjs";
import { parseJournalLine } from "./journal-lines.mjs";
import { createSettingsRestore } from "./settings-restore.mjs";
import { createModelDownloads } from "./model-downloads.mjs";
import { inspectMachine } from "./optimizer.mjs";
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
import { createGatewayHandler, forwardGatewayResponse, gatewayError, validateGatewayClientExecution } from "./gateway-http.mjs";
import { createGpuScheduler } from "./gpu-scheduler.mjs";
import { collectCheckedCompletion, validateOrbitChatBody } from "./checked-completion.mjs";
import { createInferenceChecks } from "./inference-checks.mjs";
import { createJudgeRunner } from "./judge-runner.mjs";
import { createJudgeCompletion } from "./judge-completion.mjs";
import { launchIdleSeconds, mayPollSlots, withIdlePolicy } from "./idle-policy.mjs";
import { createEnergyMeter } from "./energy.mjs";
import { createTelemetryHistory, historyValues } from "./telemetry-history.mjs";
import { createNotifications } from "./notifications.mjs";
import { createExpectedStops, withJobNotifications } from "./notification-events.mjs";

import { json, readJsonBody, requireString } from "./http-utils.mjs";
import { createObservationHandler, createBackupHandler, createRecordingHandler, createHostHandler, createConfigHandler } from "./routes/settings.mjs";
import { createActivityHandler, createSessionHandler } from "./routes/session.mjs";
import { createGatewayOverviewHandler, createGatewayAliasesHandler } from "./routes/gateway-admin.mjs";
import { createInferenceHandler, createPresetsHandler } from "./routes/inference.mjs";
import { createJudgeHandler } from "./routes/judge.mjs";
import { createChecksHandler } from "./routes/checks.mjs";
import { createBenchmarksHandler } from "./routes/benchmarks.mjs";
import { createTuningHandler } from "./routes/tuning.mjs";
import { createModelsHandler } from "./routes/models.mjs";
import { createServicesHandler, createServiceActionHandler } from "./routes/services.mjs";
import { createLocalSetup, verifyManagedLaunch, freeLocalPort } from "./local-setup.mjs";
import { createStackFollower } from "./stack-follow.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const configPath = resolve(process.env.ORBIT_CONFIG ?? join(projectRoot, "orbit.config.json"));
const statePath = resolve(process.env.ORBIT_STATE ?? join(projectRoot, "data", "orbit-state.json"));
const host = process.env.ORBIT_HOST ?? "127.0.0.1";
const port = Number(process.env.ORBIT_PORT ?? 9472);
const requireTailscaleIdentity = process.env.ORBIT_REQUIRE_TAILSCALE_IDENTITY === "true";
const basicAuthUser = process.env.ORBIT_BASIC_AUTH_USER ?? "";
const basicAuthPassword = process.env.ORBIT_BASIC_AUTH_PASSWORD ?? "";
validateAccessConfig({ host, requireTailscaleIdentity, basicAuthUser, basicAuthPassword });
const processes = new Map();
const logBuffers = new Map();
const restorePreviews = new Map();
let apiMutationQueue = Promise.resolve();
let gatewayMaintenance = false;
let startupRecovery = true;
let localSetup;
let clearStackSamples;

const fallbackConfig = { uiTarget: "http://127.0.0.1:3000", modelDirectories: ["/models"], services: [] };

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

// Work that can block model changes; busy(...kinds) is true while any listed kind is in flight.
const activity = {
  recovery: () => startupRecovery,
  maintenance: () => gatewayMaintenance || localSetup?.busy(),
  restore: () => settingsRestore.busy(),
  launchPending: () => launchPending,
  launchJob: () => launchJobs.current(),
  gpu: () => gpuScheduler.busy(),
  gateway: () => inferenceGateway.busy(),
  queued: () => inferenceGateway.status().queued.length,
  checks: () => inferenceChecks.current(),
  benchmark: () => benchmarkRunner.current(),
  tuning: () => tuningRunner.current(),
  shootout: () => shootoutRunner.current(),
  judge: () => judgeRunner.current(),
};
const busy = (...kinds) => kinds.some((kind) => activity[kind]());
// Host settings or a model launch in flight: the gateway, checks and judging all wait for these.
const settling = ["recovery", "maintenance", "restore", "launchPending", "launchJob"];
const modelJobs = ["benchmark", "tuning", "shootout", "judge"];
const idlePolicy = (value) => withIdlePolicy(value, config.inference?.idleSeconds);
const notifications = createNotifications({ path: join(dirname(statePath), "notifications-private.json") });
await notifications.ready();
const store = withJobNotifications(createStore(statePath), notifications.notify);
const expectedStops = createExpectedStops();
let observedThroughput = null;
const gatewayRegistry = createGatewayRegistry(resolve(process.env.ORBIT_GATEWAY_STATE ?? join(dirname(statePath), "gateway-private.json")));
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
    if (!roots.includes(root) || !(await stat(root)).isDirectory()) throw new Error("Download destination must be a configured model directory");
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
const physicalCores = detectPhysicalCores();
const systemSample = cachedSampler(systemTelemetry, 800);
const serviceSample = cachedSampler(listServices, 800);
const runtimeSample = cachedSampler(inferenceRuntimeStatus, 800);
const telemetryHistory = createTelemetryHistory({
  path: join(dirname(statePath), "telemetry-history.json"),
  databasePath: sqlitePath(statePath),
  onSample(point) {
    notifications.observeTelemetry(point);
    void energyMeter.observe(point).catch(() => console.error("Energy history observation failed"));
  },
  sample: async () => {
    const [system, disks] = await Promise.all([systemSample(), Promise.all(config.modelDirectories.map((path) => diskTelemetry(path)))]);
    return historyValues(system, disks, observedThroughput && Date.now() - observedThroughput.at < 90000 ? observedThroughput.value : null);
  },
});
const energyMeter = await createEnergyMeter(statePath + ".energy.json", await telemetryHistory.powerSamples());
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
    return { services, disks: [...new Map(disks.filter((disk) => !disk.unavailable).map((disk) => [disk.mount, disk])).values()] };
  },
});
const benchmarkRunner = createBenchmarkRunner({
  store,
  scheduler: gpuScheduler,
  complete: completeChat,
  settings: () => config.recording,
  available: (options) =>
    !inferenceChecks.current() && !judgeRunner.current() && (!shootoutRunner.current() || options.shootoutId === shootoutRunner.current()),
  resume: async (snapshot) => {
    if (!snapshot?.launch) throw new Error("The benchmark baseline configuration is unavailable; refusing to resume on another model");
    await restoreBackgroundConfig(snapshot.launch);
  },
  sampleHardware: systemSample,
  identity: async (options = {}) => {
    if (busy("restore", "launchPending", "launchJob", "tuning"))
      throw httpError(409, "Wait for the model launch, tuning, or settings restore to finish");
    const status = await inferenceRuntimeStatus({ freshService: true });
    if (!status.healthy) throw httpError(409, "Start a model before running benchmarks");
    const launch = await inferenceLaunchState().catch(() => null);
    if (launch) await requireRunningLaunchMatch(status, launch);
    const file = options.expectedModelPath ? await stat(options.expectedModelPath) : null;
    if (
      options.expectedModelFile &&
      (file?.size !== options.expectedModelFile.sizeBytes || file.mtime.toISOString() !== options.expectedModelFile.modifiedAt)
    ) {
      throw httpError(409, "The selected GGUF changed after shootout preflight; candidate result was not recorded");
    }
    const alias = isAbsolute(status.model.alias) ? basename(status.model.alias, extname(status.model.alias)) : status.model.alias;
    return {
      name: alias,
      path: status.model.path,
      sessionId: status.sessionId,
      launch: launch ? publicLaunchConfig(launch.value) : null,
      ...(file ? { file: { sizeBytes: file.size, modifiedAt: file.mtime.toISOString() } } : {}),
    };
  },
});
const automaticHelp = Symbol("automatic launch help");
async function engineHelp({ executable, workingDirectory }) {
  const { stdout, stderr } = await run(executable, ["--help"], { cwd: workingDirectory, timeoutMs: 15000 });
  return stdout + "\n" + stderr;
}
function automaticBackend(system) {
  return process.platform === "darwin" && /^Apple M/.test(system.cpu.model)
    ? "Metal"
    : Array.isArray(system.gpu) && system.gpu.length
      ? /AMD|Radeon/i.test(system.gpu[0].name)
        ? "Vulkan"
        : "CUDA"
      : "CPU";
}
const launchJobs = createLaunchJobs({
  store,
  notify: notifications.notify,
  available: () => !busy("gpu", "gateway", "checks", "restore", "launchPending", ...modelJobs),
  prepare: async (body) => {
    const { service, pathname, value } = await inferenceLaunchState();
    if (!body.modelPath && !value.modelPath) throw httpError(409, "Choose a model before starting this stack.");
    const next = idlePolicy(createLlamaLaunchConfig(body, value, body.port ?? service.port ?? 1234));
    if (body[automaticHelp]) next.args = resolveManagedArguments(next, body[automaticHelp]).args;
    await requirePreflight(next, service);
    // Capture the previous config only when the running process really matches it.
    const wasRunning = await runsLaunch(service, value);
    if (wasRunning) await rememberWorkingLaunch(value);
    return { service: launchService(service, next), original: service, pathname, config: next, previous: value, wasRunning };
  },
  restart: async ({ service, pathname, config: next }) => {
    await writePrivateJson(pathname, next);
    appendLog(service.id, "orbit", `Launching ${next.modelPath}`);
    await managedAction(service, "restart");
  },
  waitHealthy: ({ service }, since) => waitForHealthyService(service, since),
  preflight: requirePreflight,
  verify: async ({ service, original, config: next }) => {
    await verifyManagedLaunch(service, next, () => localAlive(service));
    await commitEndpoint(original, service);
  },
  rollback: async ({ pathname, previous, wasRunning, original: service }) => {
    await writePrivateJson(pathname, previous);
    if (wasRunning) await managedActionHealthy(service, "restart");
    else await managedAction(service, "stop");
  },
});
async function inspectTuning() {
  const state = await inferenceLaunchState();
  await requireIndexedModel(state.value.modelPath);
  return inspectMachine(state, await systemSample());
}
const tuningRunner = createPerformanceTuning({
  inspect: inspectTuning,
  sampleGpu: gpuTelemetry,
  stream: (body, signal) =>
    collectCheckedCompletion({
      body: { ...body, stream: true },
      signal,
      prepared: { upstreamModel: body.model },
      target: inferenceChatUrl("http://127.0.0.1:8080/v1/chat/completions"),
      apiKey: config.inference?.apiKey,
    }),
  store,
  scheduler: gpuScheduler,
  available: () => !busy("checks", "restore", "launchPending", "launchJob", "benchmark", "shootout", "judge"),
  baseline: async () => {
    const { runtime, state } = await idleMatchingBaseline({
      unhealthy: "Start a healthy model before tuning",
      requests: "Wait for active inference requests to finish before tuning",
    });
    return { model: runtime.model.alias, config: state.value };
  },
  prepare: async (body) => {
    const { value, service } = await inferenceLaunchState();
    const next = idlePolicy(createLlamaLaunchConfig(body, value, service.port ?? 1234));
    await requirePreflight(next, service, (item) => item.detail);
    return next;
  },
  launch: restoreBackgroundConfig,
  complete: completeChat,
  hardware: systemSample,
});
const shootoutRunner = createModelShootouts({
  store,
  scheduler: gpuScheduler,
  available: () => !busy("checks", "restore", "launchPending", "launchJob", "benchmark", "tuning", "judge"),
  recording: () => recordingSettings(config.recording),
  baseline: async () => {
    const { runtime, state } = await idleMatchingBaseline({
      unhealthy: "Start a healthy managed model before a shootout",
      requests: "Wait for active inference requests to finish before a shootout",
      mismatch: "The running model does not match Orbit's saved launch configuration; relaunch it from Inference before a shootout",
    });
    return { config: state.value, model: runtime.model.alias };
  },
  prepare: async (path, baselineConfig, profile) => {
    const { service } = await inferenceLaunchState();
    const modelPath = await requireIndexedModel(path);
    const next = idlePolicy(createLlamaLaunchConfig({ ...baselineConfig, ...profile, modelPath }, baselineConfig, service.port ?? 1234));
    await validateAuxiliaryModels(next.extraArgs);
    await requirePreflight(next, service);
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
  desiredConfig: ({ alias, body }) => gatewayResponses.get(body)?.desiredConfig ?? (alias === "current" ? foregroundConfig() : null),
  mapConfig: idlePolicy,
  inspectRuntime: () => inferenceRuntimeStatus({ freshService: true }),
  matchesRunningConfig: runsLaunch,
  validateConfig: async (value, { service, value: current }) => {
    if (value.executable !== current.executable || value.workingDirectory !== current.workingDirectory)
      throw httpError(409, "The installed launcher changed; capture this alias again", { code: "alias_launcher_changed" });
    const checks = await checkLaunchPreflight(value, service);
    if (!checks.ok)
      throw httpError(400, "Alias launch preflight failed. Inspect or re-save its model preset in Orbit.", { code: "alias_preflight_failed" });
  },
  waitForIdle: waitForGatewayIdle,
  launchConfig: launchGatewayConfig,
  waitModelIdentity: waitForModelIdentity,
  activate: selectInferenceService,
});
const inferenceGateway = createInferenceGateway({
  scheduler: gpuScheduler,
  canShare: (item, prepared) => prepareGatewayModel.canShare(item, prepared),
  available: () => !busy(...settling),
  prepare: async (item) => {
    if (!gatewayResponses.get(item.body)?.trustedInternal) await validateGatewayClientExecution({ registry: gatewayRegistry, ...item });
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
      target: item.endpoint === "embeddings" ? inferenceChatUrl().replace(/chat\/completions$/, "embeddings") : inferenceChatUrl(),
      apiKey: config.inference?.apiKey,
    };
    if (connection?.collect) {
      const forwardStarted = performance.now();
      const result = await collectCheckedCompletion(options);
      return {
        ...result,
        durationMs: Math.round(performance.now() - connection.startedMs),
        firstTokenMs: result.firstTokenMs == null ? null : Math.round(result.firstTokenMs + forwardStarted - connection.startedMs),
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
  admissionsAllowed: () => !busy("recovery", "maintenance", "restore"),
});
const gatewayLaunchTransition = createGatewayLaunchTransition({
  notify: notifications.notify,
  inspectBaseline: ({ service, value }) => runningLaunch(service, value),
  writeConfig: writePrivateJson,
  restart: (service) => managedAction(service, "restart"),
  stop: (service) => managedAction(service, "stop"),
  verify: async (service, modelPath) => {
    await waitForHealthyService(service, oneSecondAgo());
    await waitForModelIdentity(modelPath);
  },
  remember: rememberWorkingLaunch,
});

function foregroundConfig() {
  return judgeRunner.foregroundConfig() ?? shootoutRunner.foregroundConfig() ?? tuningRunner.foregroundConfig() ?? benchmarkRunner.foregroundConfig();
}
function launchFingerprint(value) {
  return createHash("sha256")
    .update(JSON.stringify({ executable: value.executable, args: value.args }))
    .digest("hex");
}
async function effectiveArgs(value) {
  if (!usesLegacyLoadFlags(value.args)) return value.args;
  const { stdout, stderr } = await run(value.executable, ["--help"], { cwd: value.workingDirectory, timeoutMs: 15000 });
  return adaptLoadFlags(value.args, stdout + "\n" + stderr);
}
// Whether the service is healthy and its process was started with exactly this launch config's arguments.
async function runningLaunch(service, value) {
  const current = await checkService(service);
  const child = processes.get(service.id)?.child;
  const args = service.localEngine
    ? child?.spawnfile === value.executable
      ? child.spawnargs.slice(1)
      : []
    : current.pid
      ? (await readFile(`/proc/${current.pid}/cmdline`, "utf8").catch(() => "")).split("\0").slice(1).filter(Boolean)
      : [];
  const matches =
    args.length > 0 &&
    (args.join("\0") === value.args.join("\0") || (usesLegacyLoadFlags(value.args) && args.join("\0") === (await effectiveArgs(value)).join("\0")));
  return { healthy: current.healthy, matches };
}
async function runsLaunch(service, value) {
  const current = await runningLaunch(service, value);
  return current.healthy && current.matches;
}
function rememberWorkingLaunch(value) {
  return store.update((state) => {
    state.lastWorkingLaunch = { config: value, verifiedAt: new Date().toISOString() };
  });
}
async function requireRunningLaunchMatch(
  runtime,
  state,
  message = "The running model does not match Orbit's saved launch configuration. Relaunch it from Inference before measuring it.",
) {
  if (!(await runsLaunch(state.service, state.value)) || runtime.model.path !== state.value.modelPath) throw httpError(409, message);
}
// The healthy, idle model running Orbit's saved launch config: the baseline tuning and shootouts restore.
async function idleMatchingBaseline({ unhealthy, requests, mismatch }) {
  const runtime = await inferenceRuntimeStatus({ freshService: true });
  if (!runtime.healthy) throw httpError(409, unhealthy);
  if (runtime.requests.active > 0) throw httpError(409, requests);
  const state = await inferenceLaunchState();
  await requireRunningLaunchMatch(runtime, state, mismatch);
  return { runtime, state };
}

async function restoreBackgroundConfig(next) {
  const state = await inferenceLaunchState();
  const desired = idlePolicy(next);
  if (await runsLaunch(state.service, desired)) return;
  await requirePreflight(desired, state.service, (check) => check.detail, null);
  await waitForGatewayIdle(state.service, new AbortController().signal);
  await gatewayLaunchTransition(desired, state);
}

const inferenceChecks = createInferenceChecks({
  store,
  describe: async (alias) => {
    requireSettled();
    const current = await inferenceLaunchState();
    const desired = alias === "current" ? (foregroundConfig() ?? current.value) : (await gatewayRegistry.getAlias(alias))?.config;
    if (!desired) throw httpError(404, "Unknown model alias");
    const configured = idlePolicy(desired);
    return { modelPath: configured.modelPath, configFingerprint: launchFingerprint(configured), config: structuredClone(configured) };
  },
  complete: async ({ body, signal, desiredConfig }) => {
    gatewayResponses.set(body, { trustedInternal: true, collect: true, desiredConfig, startedMs: performance.now() });
    try {
      return await inferenceGateway.submit({ client: { id: "internal:checks", name: "Orbit checks" }, alias: body.model, body, signal });
    } finally {
      gatewayResponses.delete(body);
    }
  },
});
await inferenceChecks.recover();

function requireSettled() {
  if (busy(...settling)) throw httpError(409, "Wait for host settings or model launch to finish");
}
async function describeJudge(alias) {
  requireSettled();
  const current = await inferenceLaunchState();
  const runtime = await inferenceRuntimeStatus({ freshService: true });
  if (!runtime.healthy) throw httpError(409, "Start a healthy managed model before judging");
  await requireRunningLaunchMatch(runtime, current);
  const saved =
    alias === "current" ? { config: current.value, serviceId: current.service.id } : await withAliasStack(await gatewayRegistry.getAlias(alias));
  if (!saved) throw httpError(404, "Unknown judge alias");
  const desired = idlePolicy(saved.config);
  return {
    modelPath: desired.modelPath,
    configFingerprint: launchFingerprint(desired),
    config: structuredClone(desired),
    serviceId: saved.serviceId ?? current.service.id,
    switchRequired: (saved.serviceId ?? current.service.id) !== current.service.id || launchFingerprint(desired) !== launchFingerprint(current.value),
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
      if (state.service.id !== description.serviceId) throw new Error("The judge alias changed stacks; restart judging");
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
  available: () => !busy(...settling, "benchmark", "tuning", "shootout", "checks"),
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
    return { supported: /(?:^|\s)--sleep-idle-seconds(?:\s|$)/m.test(`${help.stdout}\n${help.stderr}`), executable: value.executable };
  } catch {
    return { supported: false, reason: "Configure a readable llama.cpp executable in Inference first" };
  }
}, 60_000);

clearStackSamples = () => {
  serviceSample.clear();
  runtimeSample.clear();
  idleSupport.clear();
};

async function waitForGatewayIdle(service, signal) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const current = await checkService(service);
    if (!current.healthy && ["stopped", "failed"].includes(current.state)) return;
    if (current.healthy) {
      const props = await fetchInference(new URL("/props", inferenceChatUrl()), (result) => result.json(), signal);
      if (props?.is_sleeping === true) return;
      const slots = await fetchInference(new URL("/slots", inferenceChatUrl()), (result) => result.json(), signal);
      if (slots == null) signal.throwIfAborted();
      if (!Array.isArray(slots) || !slots.length || slots.some((slot) => typeof slot.is_processing !== "boolean"))
        throw httpError(503, "Cannot verify that the model is idle; enable llama.cpp slots before switching", { code: "model_idle_unavailable" });
      if (slots.every((slot) => !slot.is_processing)) return;
    }
    await delay(500);
  }
  throw httpError(503, "The model is still busy; no running request was interrupted", { code: "model_busy_timeout" });
}

// launchPending marks a direct model launch so jobs, gateway admissions and stack following wait for it.
async function withLaunchLock(task) {
  launchPending = true;
  try {
    return await task();
  } finally {
    launchPending = false;
  }
}

function launchGatewayConfig(next, state, previous = state) {
  return withLaunchLock(async () => {
    if (previous.service.id === state.service.id) return gatewayLaunchTransition(next, state);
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
          await managedActionHealthy(previous.service, "start");
        } catch {
          throw httpError(502, `${error.message} The previous stack could not be restarted; inspect Services.`, { code: "model_rollback_failed" });
        }
      }
      throw error;
    }
  });
}

async function persistConfig(nextConfig) {
  await writePrivateJson(configPath, nextConfig);
  config = nextConfig;
  clearStackSamples?.();
}

function loopbackHealthUrl(value) {
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw httpError(400, "Health URL must be a valid URL");
  }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    throw httpError(400, "Health checks must use a loopback HTTP URL");
  return url.toString();
}

function appendLog(id, stream, chunk, pid) {
  const entries = logBuffers.get(id) ?? [];
  const lines = String(chunk).split(/\r?\n/).filter(Boolean);
  for (const line of lines) entries.push({ at: new Date().toISOString(), stream, pid, message: line.slice(0, 4000) });
  if (entries.length > 600) entries.splice(0, entries.length - 600);
  logBuffers.set(id, entries);
}

function serviceEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("ORBIT_")));
}

function run(command, args = [], options = {}) {
  return new Promise((resolveRun, reject) => {
    // Inspect a discovered executable with the same environment it gets at launch.
    const env = basename(command) === "llama-server" ? serviceEnvironment() : process.env;
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env, ...options });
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
      else if (command === "nvidia-smi" && /driver\/library version mismatch/i.test(stdout + stderr))
        reject(new Error("NVIDIA driver/library version mismatch. Resolve the mismatch before restarting the model."));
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
  if (process.platform === "darwin") return { unavailable: true, reason: "Separate GPU readings are unavailable on macOS." };
  try {
    const { stdout } = await run(
      "nvidia-smi",
      ["--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,power.limit", "--format=csv,noheader,nounits"],
      { timeoutMs: 3000 },
    );
    return stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line, index) => {
        const [name, ...values] = line.split(",").map((part) => part.trim());
        const [utilization, memoryUsedMiB, memoryTotalMiB, temperatureC, powerDrawW, powerLimitW] = values.map(gpuMeasurement);
        return { index, name, utilization, memoryUsedMiB, memoryTotalMiB, temperatureC, powerDrawW, powerLimitW };
      });
  } catch (error) {
    return (
      (await fallbackGpuTelemetry()) ?? {
        unavailable: true,
        reason: error.code === "ENOENT" ? "No GPU readings available. CPU inference is supported." : error.message,
      }
    );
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
      availableBytes: Number(line[3]) * 1024,
      percent: Number.parseInt(line[4], 10),
      mount: line.slice(5).join(" "),
    };
  } catch (error) {
    return { unavailable: true, reason: error.message };
  }
}

const macMemory = cachedSampler(async () => {
  const [stats, pressure] = await Promise.all([
    run("/usr/bin/vm_stat")
      .then(({ stdout }) => macMemoryUsed(stdout, os.totalmem()))
      .catch(() => null),
    run("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"])
      .then(({ stdout }) => ({ 1: "normal", 2: "warning", 4: "critical" })[stdout.trim()])
      .catch(() => undefined),
  ]);
  return { stats, pressure };
}, 4000);

async function systemTelemetry() {
  const total = os.totalmem();
  const mac = process.platform === "darwin" ? await macMemory() : null;
  const used = mac?.stats ?? total - os.freemem();
  return {
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    uptimeSeconds: optionalMeasurement(() => os.uptime()),
    cpu: {
      model: os.cpus()[0]?.model ?? "Unknown CPU",
      cores: os.cpus().length,
      physicalCores: await physicalCores,
      load1: os.loadavg()[0],
      percent: sampleCpu(os.cpus()),
    },
    memory: { totalBytes: total, usedBytes: used, percent: Math.round((used / total) * 100), pressure: mac?.pressure },
    disk: await diskTelemetry(mac ? dirname(statePath) : "/"),
    gpu: await gpuTelemetry(),
    identity: null,
    sampledAt: new Date().toISOString(),
  };
}

function scanModels(roots = config.modelDirectories) {
  return scanModelFolders(roots);
}

function serviceById(id) {
  return config.services.find((service) => service.id === id);
}

// A configurable stack can use systemd or a local process with a private launcher file.
function launcherServices() {
  return config.services.filter((service) => (service.systemd?.unit || service.localEngine) && service.launcher?.configPath);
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
  if (!isInferenceId(id)) throw httpError(404, "That service has no managed launch settings");
  if (id === activeInferenceId) return inferenceService();
  await store.update((state) => {
    state.activeInferenceServiceId = id;
  });
  activeInferenceId = id;
  clearStackSamples();
  return inferenceService();
}

// Aliases saved before stacks existed carry no stack; the launcher executable identifies the owner
// only when exactly one stack runs it.
async function stackForConfig(launch) {
  const owners = [];
  for (const service of launcherServices()) {
    const state = await inferenceLaunchState(service.id).catch(() => null);
    if (state && state.value.executable === launch?.executable) owners.push(service.id);
  }
  return owners.length === 1 ? owners[0] : null;
}

// An alias without a known stack fails instead of loading onto whichever stack is active.
async function withAliasStack(alias) {
  if (alias?.serviceId && alias.config && (serviceById(alias.serviceId)?.localEngine || serviceById(alias.serviceId)?.bindHost)) {
    const { service, value } = await inferenceLaunchState(alias.serviceId);
    return { ...alias, config: rebaseLaunchConfig(alias.config, value, service.port) };
  }
  if (!alias || alias.serviceId) return alias;
  const serviceId = await stackForConfig(alias.config);
  if (!serviceId) throw httpError(409, `Choose a stack for the ${alias.name} alias in Gateway settings`, { code: "alias_stack_unknown" });
  return { ...alias, serviceId };
}

// Point the configured chat endpoint at the active stack when it targets any stack's port.
function inferenceChatUrl(fallback = "http://127.0.0.1:1234/v1/chat/completions") {
  const url = new URL(config.inference?.chatUrl ?? fallback);
  const active = inferenceService();
  if (
    active?.port &&
    launcherServices().some(
      (service) => service.port && String(service.port) === (url.port || "80") && [connectHost(service.bindHost), "localhost"].includes(url.hostname),
    )
  ) {
    url.port = String(active.port);
    url.hostname = connectHost(active.bindHost);
    if (!bindAddresses().includes(url.hostname)) throw httpError(409, "The selected network address is no longer available on this computer.");
  }
  return url.toString();
}

function inferenceAuth() {
  return config.inference?.apiKey ? { authorization: `Bearer ${config.inference.apiKey}` } : {};
}
// GET from the llama.cpp server with Orbit's API key and a 2.5s timeout; null when unavailable or not OK.
async function fetchInference(target, read, signal) {
  try {
    const timeout = AbortSignal.timeout(2500);
    const response = await fetch(target, {
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: inferenceAuth(),
    });
    return response.ok ? await read(response) : null;
  } catch {
    return null;
  }
}

async function systemdStatus(service) {
  const unit = requireUserServiceUnit(service.systemd?.unit);
  const properties = [
    "LoadState",
    "ActiveState",
    "SubState",
    "MainPID",
    "NRestarts",
    "ExecMainCode",
    "ExecMainStatus",
    "Result",
    "ExecMainStartTimestamp",
    "ExecMainStartTimestampMonotonic",
  ].map((property) => `--property=${property}`);
  const { stdout } = await run("systemctl", ["--user", "show", unit, ...properties, "--no-pager"], { timeoutMs: 5000 });
  return { unit, ...parseSystemdShow(stdout) };
}

function localAlive(service) {
  const child = processes.get(service.id)?.child;
  return !!child?.pid && child.exitCode === null && child.signalCode === null;
}

async function commitEndpoint(original, service) {
  if (service.port !== original.port || service.bindHost !== (original.bindHost ?? "127.0.0.1"))
    await persistConfig(routeLaunch(config, original, service));
}

async function startLocalEngine(service, launch) {
  if (!launch.modelPath) throw httpError(409, "Choose a model before starting this stack.");
  return startService({
    ...service,
    launch: { command: launch.executable, args: await effectiveArgs(launch), cwd: launch.workingDirectory, startupDelayMs: 100 },
  });
}

async function managedAction(service, action) {
  if (service.localEngine) {
    if (action !== "start") await stopService(service);
    if (action === "stop") return checkService(service);
    const { value } = await inferenceLaunchState(service.id);
    return startLocalEngine(service, value);
  }
  const unit = requireUserServiceUnit(service.systemd?.unit);
  if (!["start", "stop", "restart"].includes(action)) throw httpError(400, "Unsupported systemd action");
  if (action !== "start") expectedStops.mark(service.id);
  appendLog(service.id, "orbit", `systemctl --user ${action} ${unit}`);
  try {
    // A unit that hit its restart limit refuses new starts until its failed state is cleared;
    // a deliberate start from Orbit should always get a fresh attempt.
    if (action !== "stop") await run("systemctl", ["--user", "reset-failed", unit], { timeoutMs: 10_000 }).catch(() => {});
    await run("systemctl", ["--user", action, unit], { timeoutMs: service.systemd?.timeoutMs ?? 120_000 });
  } finally {
    if (action !== "start") expectedStops.finish(service.id);
  }
  if (action !== "stop") await delay(service.systemd?.startupDelayMs ?? 1200);
  return checkService(service);
}

// Starts or restarts a unit and waits for health; failure logs are read from just before the action.
async function managedActionHealthy(service, action) {
  const since = oneSecondAgo();
  await managedAction(service, action);
  if (action === "stop") return checkService(service);
  const result = await waitForHealthyService(service, since);
  if (service.localEngine && action !== "stop")
    await verifyManagedLaunch(service, (await inferenceLaunchState(service.id)).value, () => localAlive(service));
  return result;
}
function oneSecondAgo() {
  return new Date(Date.now() - 1000).toISOString();
}

function requireService(id) {
  const service = serviceById(id);
  if (!service) throw httpError(404, "Unknown service");
  return service;
}

async function serviceLogs(id, since = null) {
  const service = requireService(id);
  if (!service.systemd?.unit)
    return (logBuffers.get(id) ?? []).filter((entry) => !since || !Number.isFinite(Date.parse(since)) || Date.parse(entry.at) >= Date.parse(since));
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
  if (service.localEngine && !localAlive(service)) {
    detail = tracked ? "Engine exited" : "Ready to start";
  } else if (service.health?.url) {
    try {
      const response = await fetch(service.health.url, { redirect: "error", signal: AbortSignal.timeout(service.health.timeoutMs ?? 1500) });
      healthy = response.ok;
      await response.body?.cancel().catch(() => {});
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
  const managed = service.managed !== false && Boolean(service.systemd?.unit || service.launch?.command || service.localEngine);
  const state = unitState
    ? unitState.failed
      ? "failed"
      : unitState.active
        ? "running"
        : "stopped"
    : healthy || (service.localEngine && localAlive(service))
      ? "running"
      : tracked
        ? "failed"
        : "stopped";
  const command = service.systemd?.unit
    ? `systemctl --user status ${service.systemd.unit}`
    : service.launch?.command
      ? [service.launch.command, ...displayArguments(service.launch.args)].join(" ")
      : null;
  let name = service.name;
  let needsModel = false;
  if (isInferenceId(service.id)) {
    try {
      const { value } = await inferenceLaunchState(service.id);
      needsModel = !value.modelPath;
      if (needsModel) detail = "Choose a model";
      else name = `${basename(value.modelPath, extname(value.modelPath))} · llama.cpp`;
    } catch {
      /* Keep the configured service name if its launch state is unavailable. */
    }
  }
  const uptimeSeconds = unitState?.startMonotonicSeconds != null ? Math.max(0, Math.floor(os.uptime() - unitState.startMonotonicSeconds)) : null;
  return {
    id: service.id,
    name,
    type: service.type ?? "Custom",
    needsModel,
    bindHost: service.bindHost,
    group: service.group ?? "Ungrouped",
    port: service.port ?? null,
    managed,
    manager: service.systemd?.unit ? "systemd" : service.launch?.command || service.localEngine ? "process" : "external",
    unit: service.systemd?.unit ?? null,
    userDefined: Boolean(service.userDefined),
    localEngine: service.localEngine ?? null,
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
  if (!serviceDefinition) throw httpError(404, "The llama.cpp service is not configured");
  const service = freshService ? await checkService(serviceDefinition) : (await serviceSample()).find((item) => item.id === serviceDefinition.id);
  if (!service) throw httpError(409, "The active stack changed. Refresh its status.");
  if (!service.healthy) return inferenceRuntimeTracker(buildInferenceRuntimeStatus({ service }));
  const chatTarget = new URL(inferenceChatUrl());
  const base =
    serviceDefinition.bindHost && chatTarget.hostname === connectHost(serviceDefinition.bindHost) && bindAddresses().includes(chatTarget.hostname)
      ? chatTarget.origin
      : new URL(loopbackHealthUrl(new URL("/health", chatTarget).toString())).origin;
  const fetchJson = async (pathname, fallback) => (await fetchInference(new URL(pathname, base), (response) => response.json())) ?? fallback;
  const fetchText = async (pathname) => (await fetchInference(new URL(pathname, base), (response) => response.text())) ?? "";
  const props = await fetchJson("/props", {});
  const launch = await inferenceLaunchState().catch(() => null);
  const sleepEnabled = launchIdleSeconds(launch?.value) > 0;
  // GET /slots (and /metrics on some builds) resets native sleep's idle timer.
  // Do not issue either while idle with sleep enabled, or while actually asleep.
  const poll = mayPollSlots({ props, active: gpuScheduler.busy(), sleepEnabled });
  const [slots, metricsText] = await Promise.all([poll ? fetchJson("/slots", []) : [], poll ? fetchText("/metrics") : ""]);
  if (!props.model_path && !props.model_alias) throw httpError(503, "The model is not returning telemetry. Retrying shortly.");
  const metrics = parsePrometheusMetrics(metricsText);
  const gauge = metrics.get("llamacpp:predicted_tokens_seconds");
  const hasCounterPair = metrics.has("llamacpp:tokens_predicted_total") && metrics.has("llamacpp:tokens_predicted_seconds_total");
  const logs =
    props.is_sleeping !== true && (!metricsText.trim() || (!(Number.isFinite(gauge) && gauge > 0) && !hasCounterPair))
      ? await serviceLogs(serviceDefinition.id, service.startedAt)
      : [];
  const status = buildInferenceRuntimeStatus({ props, slots, metricsText, logs, service, metricsSuppressed: !poll });
  const tracked = inferenceRuntimeTracker(status, metricsText);
  observedThroughput = { at: Date.now(), value: tracked.sleeping || tracked.throughput.stale ? null : tracked.throughput.tokensPerSecond };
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
  if (!service.launch?.command || typeof service.launch.command !== "string") throw httpError(400, "Service has no configured launch command");
  if (service.launch.args && !Array.isArray(service.launch.args)) throw httpError(400, "Launch args must be an array");
}

async function startService(service) {
  if (service.systemd?.unit) return managedAction(service, "start");
  validateLaunch(service);
  const existing = processes.get(service.id);
  if (existing?.child.exitCode === null && existing.child.signalCode === null && !existing.child.killed) return checkService(service);
  const env = serviceEnvironment();
  const child = spawn(service.launch.command, service.launch.args ?? [], {
    cwd: service.launch.cwd || undefined,
    env: { ...env, ...(service.launch.env ?? {}) },
    shell: false,
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tracked = { child, startedAt: new Date().toISOString() };
  processes.set(service.id, tracked);
  appendLog(service.id, "orbit", `Starting ${service.name}`);
  child.stdout.on("data", (chunk) => appendLog(service.id, "stdout", chunk, child.pid));
  child.stderr.on("data", (chunk) => appendLog(service.id, "stderr", chunk, child.pid));
  child.on("error", (error) => appendLog(service.id, "orbit", error.message));
  child.on("exit", (code, signal) => appendLog(service.id, "orbit", `Process exited code=${code ?? "null"} signal=${signal ?? "none"}`));
  await delay(service.launch.startupDelayMs ?? 350);
  return checkService(service);
}

async function stopService(service) {
  expectedStops.mark(service.id);
  if (service.systemd?.unit) return managedAction(service, "stop");
  const tracked = processes.get(service.id);
  if (service.stop?.command) {
    await run(service.stop.command, service.stop.args ?? [], { cwd: service.stop.cwd || undefined, timeoutMs: service.stop.timeoutMs ?? 8000 });
  } else if (tracked?.child.exitCode === null && tracked.child.signalCode === null) {
    tracked.child.kill(service.stop?.signal ?? "SIGTERM");
    const deadline = Date.now() + (service.stop?.timeoutMs ?? 8000);
    while (localAlive(service) && Date.now() < deadline) await delay(100);
    if (localAlive(service)) tracked.child.kill("SIGKILL");
  }
  processes.delete(service.id);
  expectedStops.finish(service.id);
  appendLog(service.id, "orbit", "Service stopped");
  return checkService(service);
}

async function serviceAction(id, action) {
  const service = requireService(id);
  if (service.managed === false) throw httpError(409, "This service is externally managed; Orbit will monitor it without stopping or restarting it");
  if (service.localEngine) return managedActionHealthy(service, action);
  if (action === "start") return startService(service);
  if (action === "stop") return stopService(service);
  if (action === "restart" && service.systemd?.unit) return managedAction(service, "restart");
  if (action === "restart") {
    await stopService(service);
    return startService(service);
  }
  throw httpError(404, "Unknown action");
}

async function inferenceLaunchState(serviceId = null) {
  const service = serviceId ? serviceById(serviceId) : inferenceService();
  if (!service) throw httpError(404, "The llama.cpp service is not configured");
  if ((!service.systemd?.unit && !service.localEngine) || !service.launcher?.configPath)
    throw httpError(409, "The llama.cpp service has not been upgraded to Orbit's configurable launcher");
  const pathname = resolve(service.launcher.configPath);
  let value;
  try {
    value = JSON.parse(await readFile(pathname, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") throw httpError(409, `The managed launch configuration is missing: ${pathname}`);
    throw httpError(500, `Unable to read the managed launch configuration: ${error.message}`);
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
    throw httpError(400, `${label} is not a readable GGUF file: ${error.message}`);
  }
  const roots = await Promise.all((config.modelDirectories ?? []).map((root) => realpath(root).catch(() => null)));
  const indexed = roots.some((root) => root && !relative(root, target).startsWith("..") && !isAbsolute(relative(root, target)));
  if (!indexed) throw httpError(400, `${label} must be inside one of Orbit's configured model directories`);
  await validateModelSelection(target, label);
  return target;
}

async function validateAuxiliaryModels(extraArgs) {
  for (let index = 0; index < extraArgs.length; index += 1) {
    if (["--mmproj", "--spec-draft-model"].includes(extraArgs[index])) {
      if (!extraArgs[index + 1]) throw httpError(400, `${extraArgs[index]} needs a GGUF path`);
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
    if (latest.state === "failed" || (service.localEngine && !localAlive(service))) {
      const logs = await serviceLogs(service.id, since);
      throw new Error(summarizeLaunchFailure(logs, latest.detail || "llama.cpp exited while loading"));
    }
    await delay(1500);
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
    await delay(750);
  }
  throw new Error(`Model verification failed: ${detail}`);
}

async function applyInferenceLaunch(body) {
  if (busy("recovery", "gpu", "checks", "gateway", "launchPending", "launchJob", ...modelJobs))
    throw httpError(409, "Wait for active model work or checks to finish");
  return withLaunchLock(async () => {
    const { service, pathname, value: previous } = await inferenceLaunchState();
    const next = createLlamaLaunchConfig(body, previous, body.port ?? service.port ?? 1234);
    next.modelPath = await requireIndexedModel(next.modelPath);
    next.args[next.args.indexOf("--model") + 1] = next.modelPath;
    await validateAuxiliaryModels(next.extraArgs);
    await requirePreflight(next, service);
    await writePrivateJson(pathname, next);
    appendLog(service.id, "orbit", `Applying launch configuration for ${next.modelPath}`);
    try {
      const candidate = launchService(service, next);
      const result = await managedActionHealthy(candidate, "restart");
      await commitEndpoint(service, candidate);
      return { config: publicLaunchConfig(next), service: result };
    } catch (error) {
      appendLog(service.id, "orbit", `Launch failed; restoring previous configuration: ${error.message}`);
      await writePrivateJson(pathname, previous);
      try {
        await managedActionHealthy(service, "restart");
      } catch (rollbackError) {
        throw httpError(502, `Launch failed and rollback also failed: ${rollbackError.message}`);
      }
      throw httpError(502, `Launch failed; the previous working configuration was restored: ${error.message}`);
    }
  });
}

async function checkLaunchPreflight(next, service) {
  return launchPreflight(next, {
    managed: !!service.localEngine,
    run,
    requireModel: requireIndexedModel,
    port: next.port ?? service.port ?? 1234,
    gpuMemory: async () => {
      const gpus = await gpuTelemetry();
      return Array.isArray(gpus) && gpus.length === 1 ? gpus[0].memoryTotalMiB * 1024 ** 2 : null;
    },
    ownedPort: async (port) => {
      if (service.localEngine) return localAlive(service) && serviceById(service.id)?.port === port;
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

// Throws the failed preflight checks, one `label`-formatted line each.
async function requirePreflight(next, service, label = (item) => `${item.name}: ${item.detail}`, status = 400) {
  const preflight = await checkLaunchPreflight(next, service);
  if (preflight.ok) return;
  const message = preflight.checks
    .filter((item) => !item.ok)
    .map(label)
    .join("\n");
  throw status ? httpError(status, message) : new Error(message);
}

async function createService(body) {
  const name = requireString(body.name, "Service name", 80);
  const words = parseLaunchArguments(requireString(body.command, "Start command", 2000), "Start command has an unfinished quote or escape");
  if (!words.length) throw httpError(400, "Start command is required");
  requirePublicArguments(words);
  const portValue = body.port === "" || body.port == null ? null : Number(body.port);
  if (portValue !== null && (!Number.isInteger(portValue) || portValue < 1 || portValue > 65535))
    throw httpError(400, "Port must be between 1 and 65535");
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
  const service = requireService(id);
  if (!service.userDefined) throw httpError(409, "Built-in service definitions cannot be removed");
  const imported = service.localEngine?.source === "existing";
  if (imported && modelBusy()) throw httpError(409, "Wait for active work before removing this stack.");
  if (processes.get(id)?.child.exitCode === null) await stopService(service);
  const next = { ...config, services: config.services.filter((item) => item.id !== id) };
  if (imported && endpointMatches(service, config.inference?.chatUrl)) {
    const other = launcherServices().find((item) => item.id !== id);
    next.inference = { ...config.inference };
    if (other) next.inference.chatUrl = `http://${connectHost(other.bindHost)}:${other.port}/v1/chat/completions`;
    else {
      delete next.inference.chatUrl;
      delete next.inference.autoLoad;
    }
  }
  await persistConfig(next);
  if (imported) {
    if (activeInferenceId === id) {
      activeInferenceId = inferenceService()?.id ?? null;
      await store.update((state) => {
        state.activeInferenceServiceId = activeInferenceId;
      });
    }
    const file = service.launcher?.configPath;
    if (file && dirname(file) === localDirectory && /^launch-[a-f0-9-]+\.json$/.test(basename(file))) await unlink(file).catch(() => {});
  }
  logBuffers.delete(id);
  return { ok: true, id };
}

async function completeChat(body, signal) {
  const inference = config.inference ?? {};
  const target = new URL(inferenceChatUrl("http://127.0.0.1:8080/v1/chat/completions"));
  const requestBody = { ...body, stream: false };
  const startedAt = performance.now();
  const upstream = await fetch(target, {
    redirect: "error",
    method: "POST",
    headers: { "content-type": "application/json", ...inferenceAuth() },
    body: JSON.stringify(requestBody),
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(inference.timeoutMs ?? 300_000)])
      : AbortSignal.timeout(inference.timeoutMs ?? 300_000),
  });
  const value = await upstream.json().catch(() => ({}));
  if (!upstream.ok) throw httpError(502, value.error?.message ?? value.error ?? `Inference returned ${upstream.status}`);
  return { value, durationMs: Math.round(performance.now() - startedAt) };
}

const runBenchmark = (body, progress) => benchmarkRunner.run(body, progress);
function writeSse(response, event, value) {
  if (!response.destroyed && !response.writableEnded) response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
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
    if (busy("recovery", "maintenance", "restore"))
      throw httpError(503, "Orbit is recovering or saving settings; retry shortly", { code: "gateway_maintenance" });
    body = validateOrbitChatBody(await readJsonBody(request));
    if (!inferenceService()) throw httpError(409, "Set up a local model before sending a message.", { code: "setup_required" });
    body.stream ??= true;
    if (body.model !== "current" && !(await gatewayRegistry.getAlias(body.model)))
      throw httpError(404, "This model alias no longer exists. Choose another model.", { code: "model_not_found" });
    gatewayResponses.set(body, { response, trustedInternal: true });
    await inferenceGateway.submit({ client: { id: "internal:chat", name: "Orbit chat" }, alias: body.model, body, signal: controller.signal });
  } catch (error) {
    gatewayError(response, error);
  } finally {
    if (body) gatewayResponses.delete(body);
    response.off("close", abort);
    request.off("aborted", abort);
  }
}

function proxyUi(request, response) {
  if (!["GET", "HEAD"].includes(request.method)) throw httpError(405, "The dashboard accepts GET or HEAD requests.");
  const { target, headers } = uiRequest(
    request,
    process.env.ORBIT_DESKTOP === "1" ? (process.env.ORBIT_UI_TARGET ?? config.uiTarget) : config.uiTarget,
  );
  const upstream = httpRequest(target, { method: request.method, headers }, (upstreamResponse) => {
    const outgoing = { ...upstreamResponse.headers, ...browserHeaders };
    // Node manages the browser connection independently of the renderer's socket.
    for (const key of ["connection", "keep-alive", "transfer-encoding", "upgrade", "trailer", "set-cookie"]) delete outgoing[key];
    for (const name of Object.keys(outgoing)) if (name.startsWith("access-control-")) delete outgoing[name];
    response.writeHead(upstreamResponse.statusCode ?? 502, outgoing);
    upstreamResponse.pipe(response);
  });
  upstream.on("error", (error) => json(response, 502, { error: "Orbit UI is unavailable", detail: error.message }));
  upstream.end();
}

// Read shared mutable state at the point of use, including after awaits.
const getConfig = () => config;
const getStartupRecovery = () => startupRecovery;
const getLaunchPending = () => launchPending;
const setLaunchPending = (value) => {
  launchPending = value;
};
// Every route factory destructures what it needs from this one dependency set.
const localDirectory = join(dirname(statePath), "local-ai");
// Service changes and setup are serialized on apiMutationQueue. A restore
// already holds the gateway maintenance gate while handing off to setup.
const setupBlocked = () => busy("recovery", "restore", "launchPending", "launchJob", "gpu", "gateway", "queued", "checks", ...modelJobs);
const modelBusy = () => busy("maintenance") || setupBlocked();
let uploads = 0;
const updateBusy = async () =>
  modelBusy() || uploads > 0 || (await store.load()).downloadJobs?.some((j) => ["downloading", "verifying", "queued"].includes(j.status));
const desktopSettings = createDesktopSettings({ statePath, busy: updateBusy });
let activeWrites = 0;
const sourceUpdate = createSourceUpdate({ busy: updateBusy, active: () => activeWrites > 0 || modelBusy() });
const discovery = createDiscovery({
  directory: localDirectory,
  systemSample,
  run,
  getConfig,
  persistConfig,
  busy: modelBusy,
  getOwnedPids: () => Array.from(processes.values(), (item) => item.child.pid),
  begin: (body) => localSetup.begin(body),
});
const migration = createMigration({
  directory: localDirectory,
  launchState: inferenceLaunchState,
  scanModels,
  begin: (body) => localSetup.begin(body),
  getConfig,
});
const routeDeps = {
  run,
  migration,
  getConfig,
  reloadConfig: async () => {
    config = await loadConfig();
  },
  persistConfig,
  getStartupRecovery,
  getLaunchPending,
  setLaunchPending,
  busy,
  store,
  gatewayRegistry,
  restorePreviews,
  telemetryHistory,
  energyMeter,
  inspectTuning,
  notifications,
  settingsRestore,
  modelDownloads,
  gpuScheduler,
  inferenceGateway,
  inferenceChecks,
  launchJobs,
  benchmarkRunner,
  tuningRunner,
  shootoutRunner,
  judgeRunner,
  systemSample,
  serviceSample,
  runtimeSample,
  idleSupport,
  inferenceLaunchState,
  inferenceService,
  launcherServices,
  isInferenceId,
  selectInferenceService,
  stackForConfig,
  foregroundConfig,
  launchFingerprint,
  checkLaunchPreflight,
  requirePreflight,
  applyInferenceLaunch,
  describeJudge,
  checkService,
  runsLaunch,
  serviceAction,
  serviceLogs,
  createService,
  removeService,
  scanModels,
  runBenchmark,
  streamBenchmark,
  proxyChat,
};
// Observation and activity routes stay available while the mutation gates in handleApi block.
const handleObservationHandler = createObservationHandler(routeDeps);
const handleActivityHandler = createActivityHandler(routeDeps);
const routeHandlers = [
  createGatewayOverviewHandler,
  createSessionHandler,
  createJudgeHandler,
  createChecksHandler,
  createGatewayAliasesHandler,
  createBenchmarksHandler,
  createTuningHandler,
  createModelsHandler,
  createBackupHandler,
  createHostHandler,
  createRecordingHandler,
  createServicesHandler,
  createInferenceHandler,
  createPresetsHandler,
  createConfigHandler,
  createServiceActionHandler,
].map((create) => create(routeDeps));

localSetup = createLocalSetup({
  directory: localDirectory,
  mapLaunch: idlePolicy,
  engineSupport: async (engine) => simpleSupport(await engineHelp(engine)),
  systemSample,
  getConfig,
  persistConfig,
  store,
  downloads: modelDownloads,
  currentService: () => inferenceService() ?? config.services.find((s) => s.localEngine),
  launchState: inferenceLaunchState,
  busy: setupBlocked,
  writeLaunch: writePrivateJson,
  preflight: requirePreflight,
  start: startLocalEngine,
  stop: stopService,
  alive: localAlive,
  restore: (service) => managedActionHealthy(service, "start"),
  remember: rememberWorkingLaunch,
});

async function handleApi(request, response, url) {
  if (startupRecovery && !["GET", "HEAD", "OPTIONS"].includes(request.method))
    throw httpError(503, "Orbit is recovering interrupted jobs; retry shortly");
  if (url.pathname === "/api/setup" && request.method === "GET") return json(response, 200, await localSetup.status());
  if (url.pathname === "/api/setup" && request.method === "POST") {
    const body = await readJsonBody(request);
    const { action, modelId, libraryModel } = body;
    const options = simpleOptions(body);
    const localModelPath = libraryModel ? await requireIndexedModel(requireString(libraryModel, "Model file", 4000)) : undefined;
    if (localModelPath && action && action !== "install") throw httpError(400, "Only model setup accepts a library file.");
    return json(response, 202, await localSetup.begin({ action, modelId, ...options, localModelPath }));
  }
  if (url.pathname === "/api/setup/cancel" && request.method === "POST") {
    localSetup.cancel();
    return json(response, 200, { ok: true });
  }
  if (url.pathname === "/api/setup/check" && request.method === "POST") return json(response, 200, await localSetup.check());
  if (url.pathname === "/api/remote-access") {
    if (request.method === "GET") return json(response, 200, await remoteAccess.status(request));
    if (request.method === "POST") return json(response, 200, await remoteAccess.change(request, await readJsonBody(request)));
    throw httpError(405, "Use GET or POST for remote access.");
  }
  if (localSetup.busy() && url.pathname !== "/api/desktop" && !["GET", "HEAD", "OPTIONS"].includes(request.method))
    throw httpError(409, "Wait for local AI setup to finish or cancel it first.");
  if (url.pathname === "/api/desktop") {
    if (request.method === "GET") return json(response, 200, await desktopSettings.status());
    if (request.method === "POST") return json(response, 200, await desktopSettings.change(await readJsonBody(request)));
  }
  if (url.pathname === "/api/setup/library" && request.method === "POST") {
    if (modelBusy()) throw httpError(409, "Wait for active work before adding a library.");
    const library = join(localDirectory, "models");
    await mkdir(library, { recursive: true, mode: 0o700 });
    const root = await realpath(library);
    if (!config.modelDirectories.includes(root)) await persistConfig({ ...config, modelDirectories: [...config.modelDirectories, root] });
    return json(response, 200, { root });
  }
  if (url.pathname === "/api/setup/discover" && request.method === "POST") return json(response, 200, await discovery.list(request));
  if (url.pathname === "/api/setup/connect" && request.method === "POST")
    return json(response, 200, await discovery.connect(request, await readJsonBody(request)));
  if (url.pathname === "/api/setup/startup") {
    if (request.method === "GET") return json(response, 200, { enabled: config.inference?.autoLoad === true });
    if (request.method === "POST") {
      const { enabled } = await readJsonBody(request);
      if (typeof enabled !== "boolean" || !inferenceService()?.localEngine) throw httpError(400, "Set up a local model before changing startup.");
      if (modelBusy()) throw httpError(409, "Wait for model work to finish.");
      await persistConfig({ ...config, inference: { ...config.inference, autoLoad: enabled } });
      return json(response, 200, { enabled });
    }
  }
  if (await handleObservationHandler(request, response, url)) return;
  const mutating = request.method !== "GET";
  if (
    mutating &&
    busy("checks") &&
    (/^\/api\/(config|settings\/restore|inference\/(idle|launch-config|launches|active)|gateway\/aliases)(\/|$)/.test(url.pathname) ||
      isInferenceId(decodeURIComponent(url.pathname.match(/^\/api\/services\/([^/]+)/)?.[1] ?? "")))
  )
    throw httpError(409, "Wait for the compatibility or personal check to finish, or stop it first");
  if (mutating && busy("gateway") && /^\/api\/(config\/|settings\/restore)/.test(url.pathname))
    throw httpError(409, "Wait for the active inference gateway request before changing host settings");
  if (request.method === "GET" && url.pathname === "/api/inference/automatic") {
    const { value, service } = await inferenceLaunchState();
    const support = simpleSupport(await engineHelp(value));
    return json(response, 200, { support, backend: service.localEngine?.backend ?? automaticBackend(await systemSample()) });
  }
  if (request.method === "POST" && url.pathname === "/api/inference/automatic") {
    const body = await readJsonBody(request);
    const { libraryModel } = body;
    const options = simpleOptions(body);
    const path = await requireIndexedModel(requireString(libraryModel, "Model file", 4000));
    const { value } = await inferenceLaunchState();
    const model = (await scanModels()).models.find((m) => m.path === path && m.launchable);
    if (!model) throw httpError(400, "Choose a complete chat model from the library.");
    const system = await systemSample();
    const help = await engineHelp(value);
    const intent = automaticLaunch({ model, system, backend: automaticBackend(system), support: simpleSupport(help), ...options });
    return json(response, 202, await launchJobs.start({ ...intent, [automaticHelp]: help, host: value.host }));
  }
  if (await handleActivityHandler(request, response, url)) return;
  if (mutating && busy(...modelJobs) && /^\/api\/(config\/|settings\/restore|benchmark-suites|presets)/.test(url.pathname))
    throw httpError(409, "Wait for the active benchmark, tuning or shootout to finish and restore its configuration");
  if (mutating && busy("restore"))
    throw httpError(409, "Settings recovery must finish before further changes. Restart Orbit to recover the saved restore intent.");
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
        job.error = "Orbit restarted before verifying the launch. Check the current service and logs, or restore the last verified configuration.";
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
export const server = createServer({ requireHostHeader: false }, handleRequest);
const guardServe = createRequestGuard({ bindHost: "127.0.0.1", requireTailscaleIdentity: true });
const remoteAccess = createRemoteAccess({
  path: statePath + ".remote-access.json",
  handle: handleRequest,
  managed: requireTailscaleIdentity || Boolean(basicAuthUser || basicAuthPassword) || !["127.0.0.1", "::1", "localhost"].includes(host),
});
server.once("listening", () => void remoteAccess.resume().catch(() => console.error("Could not restore remote access.")));

async function handleRequest(request, response, viaServe = false) {
  let writing = false;
  for (const [name, value] of Object.entries(browserHeaders)) response.setHeader(name, value);
  try {
    const url = viaServe ? guardServe(request) : guardRequest(request);
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      if (sourceUpdate.draining()) throw httpError(503, "Orbit is restarting for an update. Try again shortly.");
      activeWrites++;
      writing = true;
    }
    if (url.pathname === "/v1" || url.pathname.startsWith("/v1/")) return await handleGateway(request, response, url);
    if (!authorize(request)) return unauthorized(response);
    if (url.pathname === "/api/source-update") return await sourceUpdate.handle(request, response, viaServe);
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname === "/api/models/import" && request.method === "POST") {
        uploads++;
        try {
          await handleApi(request, response, url);
        } finally {
          uploads--;
        }
        return;
      }
      if (
        ["GET", "HEAD", "OPTIONS"].includes(request.method) ||
        !/^\/api\/(desktop|setup|settings|config|presets|benchmark-suites|services|gateway|inference\/idle|checks\/packs)(\/|$)/.test(url.pathname)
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
    if (!response.headersSent) json(response, error.status ?? 500, { error: error.message ?? "Internal server error" });
    else response.end();
  } finally {
    if (writing) activeWrites--;
  }
}

// Uploading a multi-gigabyte local model can exceed Node's five-minute default.
server.requestTimeout = 2 * 60 * 60 * 1000;
function shutdown() {
  remoteAccess.close();
  localSetup.cancel();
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
if (process.connected && process.env.ORBIT_SOURCE_UPDATE) process.on("disconnect", shutdown);
const followStartedStack = createStackFollower();
const observeHealth = () =>
  void (async () => {
    // Reconcile externally started stacks on the observer timer, never from GET.
    const stacks = (await serviceSample()).filter((item) => isInferenceId(item.id));
    const follow = followStartedStack(stacks, { selectedId: activeInferenceId, busy: busy("launchPending", "launchJob") });
    if (follow) await selectInferenceService(follow).catch(() => undefined);
    await healthHistory.observe();
  })().catch((error) => console.error("Health history observation failed", error.message));
const healthTimer = setInterval(observeHealth, 5000);
healthTimer.unref();
observeHealth();
const observeTelemetry = () => void telemetryHistory.observe().catch(() => console.error("Telemetry history observation failed"));
const telemetryTimer = setInterval(observeTelemetry, 60000);
telemetryTimer.unref();
void (async () => {
  // A trial must not launch models or start repairs until the supervisor accepts it.
  await sourceUpdate.ready;
  const recoveries = { Tuning: tuningRunner, Shootout: shootoutRunner, Judge: judgeRunner };
  for (const [label, runner] of Object.entries(recoveries)) {
    try {
      await runner.recover();
    } catch (error) {
      console.error(`${label} recovery failed`, error.message);
    }
  }
  let needsRepair = false;
  const local = inferenceService() ?? config.services.find((s) => s.localEngine);
  if (local?.localEngine && !localAlive(local)) {
    try {
      // Automatically assigned ports may be reclaimed between sessions. Explicit ports stay fixed.
      const port = local.pinnedPort || (local.bindHost && local.bindHost !== "127.0.0.1") ? local.port : await freeLocalPort(local.port);
      if (port !== local.port) {
        const { value } = await inferenceLaunchState(local.id);
        const next = value.modelPath ? rebaseLaunchConfig(value, value, port) : { ...value, port };
        const configPath = join(localDirectory, `launch-${randomUUID()}.json`);
        await writePrivateJson(configPath, next);
        const service = {
          ...local,
          port,
          launcher: { ...local.launcher, configPath },
          health: { ...local.health, url: `http://127.0.0.1:${port}/health` },
        };
        await persistConfig({
          ...config,
          services: config.services.map((s) => (s === local ? service : s)),
          inference: {
            ...config.inference,
            chatUrl:
              !config.inference?.chatUrl || config.inference.chatUrl === `http://127.0.0.1:${local.port}/v1/chat/completions`
                ? `http://127.0.0.1:${port}/v1/chat/completions`
                : config.inference.chatUrl,
          },
        });
      }
      if (config.inference?.autoLoad === true && (await inferenceLaunchState(local.id)).value.modelPath) {
        needsRepair = (await localSetup.status()).installation === "incomplete";
        if (!needsRepair) await launchJobs.start((await inferenceLaunchState()).value);
      }
    } catch (error) {
      needsRepair = config.inference?.autoLoad === true;
      appendLog(local.id, "orbit", `Automatic startup needs attention: ${error.message}`);
    }
  }
  startupRecovery = false;
  if (needsRepair && local?.localEngine?.source !== "existing")
    await localSetup.begin({ action: "repair" }).catch((error) => appendLog(local.id, "orbit", error.message));
  observeTelemetry();
})();
server.listen(port, host, () => console.log(`Orbit backend listening on http://${host}:${port} using ${configPath}`));
