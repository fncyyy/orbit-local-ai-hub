import { connectHost } from "./inference-endpoint.mjs";
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, lstat, mkdir, realpath, rename, statfs, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createLlamaLaunchConfig } from "./inference-launch.mjs";
import { readGgufMetadata } from "./gguf-metadata.mjs";
import { collectCheckedCompletion } from "./checked-completion.mjs";
import { httpError } from "./http-error.mjs";
import { starterModels, automaticLaunch } from "./starter-models.mjs";
import { upgradePresets } from "./launch-presets.mjs";
import { installEngine, checkEngineUpdate } from "./managed-engine.mjs";

// A fresh profile owns its own engine, models and launch snapshots. Neither
// runtime paths nor download URLs come from the browser.
export function freeLocalPort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const listener = createServer();
    listener.once("error", (error) => {
      if (preferred && error.code === "EADDRINUSE") resolve(freeLocalPort());
      else reject(error);
    });
    listener.listen(preferred, "127.0.0.1", () => {
      const port = listener.address().port;
      listener.close(() => resolve(port));
    });
  });
}

async function fileExists(file) {
  try {
    const info = await lstat(file);
    if (!info.isFile()) throw new Error("The model destination is not a regular file. Choose another model.");
    return info;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// Only Orbit's own catalog downloads can be restored by Repair. A library
// model may simply be on a volume that has not been mounted since login.
async function checkModel(path, managed) {
  const name = basename(path);
  try {
    const file = await fileExists(path);
    if (file) {
      await access(path, constants.R_OK);
      return { file };
    }
  } catch {
    return { problem: { repairable: false, message: `Orbit can’t read “${name}”. Check file permissions or choose another model` } };
  }
  if (managed) return { problem: { repairable: true, message: `“${name}” is missing. Repair can download it again` } };
  const volume = path.match(/^\/(?:run\/media\/[^/]+|media\/[^/]+|Volumes|mnt)\/[^/]+(?=\/)/)?.[0];
  if (volume && !(await realpath(volume).catch(() => null))) {
    return {
      problem: { repairable: false, message: `“${name}” is on “${basename(volume)}”. Open that drive in your file manager or choose another model` },
    };
  }
  return { problem: { repairable: false, message: `“${name}” isn’t in its saved folder. Find it in Models or choose another model` } };
}

async function requireAvailableModel(path, managed) {
  const { file, problem } = await checkModel(path, managed);
  if (problem) throw httpError(409, problem.message + ".", { modelUnavailable: true });
  return file;
}

async function downloadModel({ model, root, downloads, store, signal, progress }) {
  const path = join(root, model.filename);
  const existing = await fileExists(path);
  if (existing) {
    progress({ message: "Checking the saved model" });
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
    if (hash.digest("hex") === model.sha256) return path;
    signal.throwIfAborted();
    progress({ message: "Replacing a damaged download" });
    // Keep an unexpected file intact, outside the GGUF library scan.
    await rename(path, path + ".unverified-" + randomUUID() + ".bak");
  }
  const jobs = (await store.load()).downloadJobs ?? [];
  const previous = jobs.findLast(
    (job) =>
      job.root === root &&
      job.filename === model.filename &&
      job.url === model.url &&
      job.expectedSha256 === model.sha256 &&
      job.status !== "completed",
  );
  const job = previous ?? (await downloads.add({ root, filename: model.filename, url: model.url, sha256: model.sha256 }));
  if (previous && ["failed", "cancelled", "interrupted"].includes(previous.status)) await downloads.resume(job.id);
  try {
    while (true) {
      signal.throwIfAborted();
      const current = (await store.load()).downloadJobs.find((entry) => entry.id === job.id);
      if (current?.status === "completed" && current.checksumVerified) return path;
      if (!current || ["failed", "cancelled", "interrupted"].includes(current.status))
        throw new Error(current?.error || "Model download stopped. Try again to resume.");
      progress({
        message:
          current.status === "verifying"
            ? "Verifying the model"
            : current.status === "queued"
              ? "Waiting for another download"
              : "Downloading the model",
        bytes: current.bytes,
        totalBytes: current.totalBytes ?? model.sizeBytes,
      });
      await delay(450, undefined, { signal });
    }
  } finally {
    if (signal.aborted) await downloads.cancel(job.id).catch(() => {});
  }
}

export async function verifyLocalChat({ service, launch, alive, signal }) {
  const base = new URL(service.health.url);
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
  while (true) {
    timeout.throwIfAborted();
    if (!alive()) throw new Error("The AI engine closed before it could load the model.");
    const props = await fetch(new URL("/props", base), { redirect: "error", signal: AbortSignal.any([timeout, AbortSignal.timeout(3000)]) })
      .then(async (result) => {
        if (result.ok) return result.json();
        await result.body?.cancel();
        return null;
      })
      .catch(() => null);
    if (props?.model_path) {
      if (props.model_path !== launch.modelPath) throw new Error("A different model answered the startup check.");
      const { value } = await collectCheckedCompletion({
        target: new URL("/v1/chat/completions", base),
        signal: timeout,
        prepared: { modelPath: launch.modelPath, upstreamModel: props.model_alias || "local" },
        body: { stream: true, messages: [{ role: "user", content: "Reply with just the word OK." }], temperature: 0 },
      });
      if (!alive() || !value.choices[0].message?.content?.trim()) throw new Error("The model did not return a chat reply.");
      return;
    }
    await delay(350, undefined, { signal: timeout });
  }
}

export async function verifyManagedLaunch(service, launch, alive) {
  if (!service.localEngine || launch.embeddings) return;
  await verifyLocalChat({ service, launch, alive, signal: AbortSignal.timeout(180000) });
}

export function createLocalSetup({
  directory,
  systemSample,
  getConfig,
  persistConfig,
  store,
  downloads,
  currentService,
  launchState,
  busy,
  writeLaunch,
  preflight,
  start,
  stop,
  alive,
  restore,
  remember,
  mapLaunch = (launch) => launch,
  engineSupport = async () => ({}),
  install = installEngine,
  verify = verifyLocalChat,
}) {
  const engines = join(directory, "engines");
  const library = join(directory, "models");
  let controller = null;
  let job = null;
  const eligible = (service) =>
    service ? !!service.localEngine && !service.systemd?.unit && !service.launch?.command : !getConfig().inference?.chatUrl;
  async function installationIssues(service) {
    if (!service?.localEngine || !eligible(service)) return { issues: [] };
    const issues = [];
    const has = (path) => path && fileExists(path).catch(() => null);
    const launch = await launchState()
      .then((state) => state.value)
      .catch(() => null);
    if (!launch || !Array.isArray(launch.args)) issues.push("Launch settings are missing");
    if (!(await has(launch?.executable))) issues.push("The engine file is missing");
    const path = launch?.modelPath || service.localEngine.modelPath;
    const catalog = starterModels().find((entry) => entry.id === service.localEngine.modelId);
    const managed = catalog && path === join(library, catalog.filename);
    const modelProblem = path ? (await checkModel(path, managed)).problem : null;
    if (modelProblem) issues.push(modelProblem.message);
    else if (!launch?.modelPath && launch) issues.push("Choose a model to start using this stack");
    const base = `http://${connectHost(service.bindHost)}:${service.port}`;
    if (
      !service.port ||
      !service.managed ||
      !service.localEngine.version ||
      service.health?.url !== base + "/health" ||
      !getConfig().inference?.chatUrl
    )
      issues.push("Local service settings are incomplete");
    return { issues, modelProblem };
  }
  const status = async () => {
    const system = await systemSample();
    const service = currentService();
    const engine = service?.localEngine;
    const { issues, modelProblem } = await installationIssues(service);
    const models = await Promise.all(
      starterModels(system).map(async ({ id, name, description, sizeBytes, recommended, filename }) => ({
        id,
        name,
        description,
        sizeBytes,
        recommended,
        downloaded: (await fileExists(join(library, filename)).catch(() => null))?.size === sizeBytes,
      })),
    );
    return {
      eligible: eligible(service),
      installed: !!engine,
      existingEngine: engine?.source === "existing",
      installation: !eligible(service) ? "custom" : !engine ? "empty" : issues.length ? "incomplete" : "valid",
      issues,
      modelProblem,
      version: engine?.version,
      backend: engine?.backend,
      flashPairs: engine?.flashPairs,
      flashReason: engine?.flashReason,
      modelId: engine?.modelId,
      usage: engine?.usage ?? "shared",
      previousVersion: engine?.previousVersion,
      system: {
        cpu: system.cpu.model,
        physicalCores: system.cpu.physicalCores,
        memory: system.memory.totalBytes,
        gpu: Array.isArray(system.gpu) ? system.gpu[0]?.name : null,
        acceleration:
          engine?.backend === "Metal" || /^Apple M/.test(system.cpu.model)
            ? "Apple unified memory"
            : Array.isArray(system.gpu) && system.gpu.length
              ? system.gpu.some((device) => !Number.isFinite(device.memoryTotalMiB) || !Number.isFinite(device.memoryUsedMiB))
                ? "GPU memory readings unavailable"
                : "GPU memory measured"
              : engine?.backend === "CPU"
                ? "CPU mode"
                : "No separate GPU readings",
      },
      models,
      job,
    };
  };
  async function run(action, selected, signal, { localModelPath, preference, usage, cache, context, version, settings, additionalModelIds = [] }) {
    const old = currentService();
    const prior = old?.localEngine;
    usage ??= prior?.usage ?? "shared";
    cache ??= prior?.cache ?? "q8_0";
    if (action !== "install") {
      preference ??= prior?.preference;
      context ??= prior?.customContext;
    }

    const oldLaunch = old
      ? await launchState()
          .then((state) => state.value)
          .catch((error) => {
            if (!["repair", "install"].includes(action)) throw error;
            return null;
          })
      : null;
    const system = await systemSample();
    const catalog = starterModels(system);
    const model = catalog.find((entry) => entry.id === selected);
    const stage = (phase, message) => Object.assign(job, { phase, message, bytes: 0, totalBytes: 0 });
    const progress = (value) => Object.assign(job, value);
    await mkdir(library, { recursive: true, mode: 0o700 });
    const root = await realpath(library);
    const disk = await statfs(root);
    let path = localModelPath || oldLaunch?.modelPath || prior?.modelPath;
    const owned = new Set([...(prior?.catalogIds ?? []), prior?.modelId].filter(Boolean));
    const saved = catalog.find((entry) => owned.has(entry.id) && join(root, entry.filename) === path);
    const requested = action === "install" ? model : action === "repair" ? (path ? saved : model) : null;
    if (!requested && path) await requireAvailableModel(path, !!saved);
    const pending = catalog.filter((entry) => entry === requested || (action === "install" && additionalModelIds.includes(entry.id)));
    let needed = 0;
    for (const entry of pending) {
      if ((await fileExists(join(root, entry.filename)))?.size !== entry.sizeBytes) needed += entry.sizeBytes;
    }
    if (disk.bavail * disk.bsize < needed + 512 * 1024 ** 2)
      throw new Error("There is not enough free space for this model and engine. Choose a smaller model or free up storage.");
    stage("engine", "Preparing the AI engine");
    const existing = prior?.source === "existing";
    if (existing && !oldLaunch?.executable) throw httpError(409, "Add this llama.cpp installation again in Settings.");
    const engine = existing
      ? { executable: oldLaunch.executable, workingDirectory: oldLaunch.workingDirectory, version: prior.version, backend: prior.backend }
      : await install({
          directory: engines,
          signal,
          onProgress: progress,
          update: action === "update",
          repair: action === "repair",
          version: action === "rollback" ? prior.previousVersion : action === "update" ? undefined : (version ?? prior?.version),
        });
    signal.throwIfAborted();
    if (action === "update" && engine.version === prior.version && engine.executable === oldLaunch.executable && alive(old)) {
      job.message = engine.flashReason ? "Your engine is current. The standard CUDA kernels are still in use." : "Your AI engine is up to date.";
      return;
    }
    if (pending.length || saved) {
      const config = getConfig();
      const roots = config.modelDirectories ?? [];
      if (!roots.includes(root)) await persistConfig({ ...config, modelDirectories: [...roots, root] });
      for (const entry of pending) {
        stage("model", "Preparing " + entry.name);
        const verified = await downloadModel({ model: entry, root, downloads, store, signal, progress });
        if (entry === requested) path = verified;
      }
    }
    if (!path) throw new Error("Choose a model to finish repairing this installation.");
    const file = await requireAvailableModel(path, !!(requested || saved));
    const { metadata } = await readGgufMetadata(path);
    const support = await engineSupport(engine);
    signal.throwIfAborted();
    const wasRunning = old && alive(old);
    const bindHost = old?.bindHost ?? "127.0.0.1";
    const port = (wasRunning || old?.pinnedPort || bindHost !== "127.0.0.1") && old?.port ? old.port : await freeLocalPort(old?.port);
    const base = `http://${connectHost(bindHost)}:${port}`;
    for (const entry of pending) owned.add(entry.id);
    const activeCatalog = catalog.find((entry) => owned.has(entry.id) && join(root, entry.filename) === path);
    const managedId = activeCatalog?.id ?? null;
    const service = {
      ...old,
      id: old?.id ?? "llama-cpp",
      name: old?.name ?? "Local AI",
      type: old?.type ?? "Inference",
      group: old?.group ?? "Local AI",
      port,
      managed: true,
      health: { ...old?.health, url: `${base}/health`, timeoutMs: old?.health?.timeoutMs ?? 1500 },
      launcher: {
        ...old?.launcher,
        configPath: join(directory, `launch-${randomUUID()}.json`),
        startupTimeoutMs: old?.launcher?.startupTimeoutMs ?? 180000,
      },
      localEngine: {
        ...(existing ? { source: "existing" } : {}),
        version: engine.version,
        backend: engine.backend,
        flashPairs: engine.flashPairs,
        flashReason: engine.flashReason,
        modelId: managedId,
        catalogIds: [...owned],
        preference: preference ?? "balanced",
        usage,
        cache,
        customContext: context,
        modelPath: path,
        previousVersion: prior?.version && prior.version !== engine.version ? prior.version : prior?.previousVersion,
      },
    };
    let changed = false;
    try {
      for (const conservative of ["install", "repair"].includes(action) ? [false, true] : [false]) {
        signal.throwIfAborted();
        stage("launch", conservative ? "Trying lower memory settings" : "Configuring your model");
        const automatic = automaticLaunch({
          system,
          model: { path, sizeBytes: file.size, metadata },
          backend: engine.backend,
          conservative,
          preference,
          usage,
          cache,
          context,
          support,
        });
        const intent = action === "install" ? settings : oldLaunch;
        const body = { ...automatic, ...intent, ...(conservative ? automatic : {}), modelPath: path, host: bindHost };
        const launch = mapLaunch(createLlamaLaunchConfig(body, engine, port));
        if (action === "install" || conservative) {
          service.localEngine.cache = launch.extraArgs.includes("q8_0") ? "q8_0" : "f16";
          if (conservative || (launch.context !== context && context !== undefined)) service.localEngine.customContext = launch.context;
        }
        await preflight(launch, service);
        signal.throwIfAborted();
        if (!changed && wasRunning) await stop(old);
        changed = true;
        try {
          await start(service, launch);
          stage("verify", "Testing a first reply");
          await verify({ service, launch, signal, alive: () => alive(service) });
          signal.throwIfAborted();
        } catch (error) {
          await stop(service);
          if (!conservative && ["install", "repair"].includes(action) && !signal.aborted) continue;
          throw error;
        }
        // Only publish the new launcher pointer after a real streamed completion.
        await writeLaunch(service.launcher.configPath, launch);
        const config = getConfig();
        const chatUrl = config.inference?.chatUrl;
        const localChat = !chatUrl || !old || chatUrl === `http://${connectHost(bindHost)}:${old.port}/v1/chat/completions`;
        await persistConfig({
          ...config,
          services: old ? config.services.map((item) => (item.id === service.id ? service : item)) : [...config.services, service],
          inference: { ...config.inference, chatUrl: localChat ? `${base}/v1/chat/completions` : chatUrl },
        });
        await remember(launch).catch((error) => console.error("Could not save launch history", error.message));
        if (store.update && prior?.version !== engine.version)
          await store.update(upgradePresets).catch((error) => console.error("Could not upgrade launch presets", error.message));
        if (old?.launcher?.configPath?.startsWith(directory + "/launch-")) await unlink(old.launcher.configPath).catch(() => {});
        job.message = action === "install" ? "Ready to chat" : "Engine verified and ready";
        return;
      }
    } catch (error) {
      if (changed) {
        await stop(service);
        await unlink(service.launcher.configPath).catch(() => {});
        if (wasRunning) await restore(old);
      }
      throw error;
    }
  }
  return {
    status,
    busy: () => !!controller,
    async check() {
      const current = currentService()?.localEngine;
      if (current?.source === "existing") throw httpError(409, "Update this installation with its original installer.");
      if (!current) throw httpError(409, "Set up a local engine first.");
      const { latestVersion } = await checkEngineUpdate({ directory: engines, signal: AbortSignal.timeout(20000) });
      return { latestVersion, updateAvailable: Number(latestVersion.slice(1)) > Number(current.version.slice(1)) };
    },
    cancel() {
      controller?.abort();
    },
    async begin(options) {
      const { action = "install", modelId, localModelPath, additionalModelIds = [] } = options;
      if (controller || busy()) throw httpError(409, "Wait for the current model task to finish and try again.");
      const service = currentService();
      if (service?.localEngine?.source === "existing" && action !== "install")
        throw httpError(409, "Update this installation with its original installer.");
      if (!eligible(service)) throw httpError(409, "This installation already has an external engine. Its settings were left untouched.");
      if (
        !["install", "update", "rollback", "repair"].includes(action) ||
        (action !== "install" && !service?.localEngine) ||
        (action === "rollback" && !service.localEngine.previousVersion)
      )
        throw httpError(400, "Choose an available engine action.");
      if (action !== "install" && localModelPath) throw httpError(400, "Only model setup accepts a library file.");
      const selected = action === "install" ? (localModelPath ? null : modelId) : service.localEngine.modelId;
      if (
        action === "install" &&
        (!Array.isArray(additionalModelIds) ||
          [...additionalModelIds, ...(localModelPath ? [] : [selected])].some((id) => !starterModels().some((model) => model.id === id)))
      )
        throw httpError(400, "Choose a model from the list.");
      if (controller || busy()) throw httpError(409, "Another task has already started.");
      controller = new AbortController();
      const { signal } = controller;
      job = {
        id: randomUUID(),
        action,
        modelId: selected,
        modelName: localModelPath ? basename(localModelPath) : null,
        status: "running",
        phase: "engine",
        message: "Checking your computer",
      };
      void run(action, selected, signal, options)
        .then(
          () => {
            job.status = "ready";
          },
          (error) => {
            job.status = signal.aborted ? "cancelled" : "failed";
            job.message = signal.aborted
              ? "Setup paused. You can resume whenever you’re ready."
              : error.code === "ENOSPC"
                ? "Your drive is full. Free up some space and try again."
                : error.message === "fetch failed"
                  ? "Couldn’t reach the download server. Check your connection and try again."
                  : error.message;
            if (!signal.aborted && error.modelUnavailable) job.modelUnavailable = true;
            else if (!signal.aborted && (/command failed|ENOENT|EACCES|\n|\/.*\//i.test(job.message) || job.message.length > 200)) {
              job.detail = job.message.slice(0, 4000);
              job.message =
                job.phase === "model"
                  ? "The model download could not be verified. Try again."
                  : job.phase === "engine"
                    ? "The AI engine could not be installed. Try again or repair the installation."
                    : "The model could not start with these settings. Try a smaller model or repair the installation.";
            }
          },
        )
        .finally(() => {
          controller = null;
        });
      return job;
    },
  };
}
