import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { readFile, realpath } from "node:fs/promises";
import { folderRoots, localRequest, mountRoots, validateModelDirectories } from "./model-folders.mjs";
import { scanModelFolders, validateModelSelection } from "./model-library.mjs";
import { findEngines, inspectEngine, registerEngine } from "./existing-engine.mjs";
import { bindAddresses, connectHost } from "./inference-endpoint.mjs";
import { httpError } from "./http-error.mjs";

// Only inspect this user's llama-server processes. Never persist or replay
// command lines: they can include passwords, network flags and arbitrary paths.
export function serverProcesses(text, uid, owned = []) {
  return text
    .split("\n")
    .flatMap((line) => {
      const row = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
      if (!row || +row[1] !== uid || owned.includes(+row[2]) || basename(row[3]) !== "llama-server") return [];
      return [+row[2]];
    })
    .slice(0, 20);
}
const key = (...value) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
const localOnly = (request) => {
  if (!localRequest(request)) throw httpError(403, "Open Orbit directly on the host computer to discover local installations.");
};

export function createDiscovery({
  run,
  getConfig,
  persistConfig,
  getOwnedPids,
  busy,
  begin,
  directory,
  systemSample,
  home = homedir(),
  mounts = mountRoots,
  fetchImpl = fetch,
}) {
  let choices = new Map();
  async function installed(runningPaths) {
    const engines = await findEngines(home, runningPaths);
    const registered = new Map();
    for (const service of getConfig().services) {
      if (!service.launcher?.configPath) continue;
      try {
        const { executable } = JSON.parse(await readFile(service.launcher.configPath, "utf8"));
        registered.set(await realpath(executable), service.id);
      } catch {
        // A missing stack should not hide working installations.
      }
    }
    return engines.map((engine) => ({ ...engine, serviceId: registered.get(engine.executable) }));
  }
  async function running() {
    const listing = await run("/bin/ps", ["-axww", "-o", "uid=,pid=,comm="]);
    const pids = serverProcesses(listing.stdout, process.getuid(), getOwnedPids());
    const runningPaths = [];
    const addresses = bindAddresses();
    const candidates = await Promise.all(
      pids.map(async (pid) => {
        try {
          const path =
            process.platform === "linux" ? "/proc/" + pid + "/exe" : (await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "comm="])).stdout.trim();
          if (isAbsolute(path)) runningPaths.push(path);
          const { stdout } = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="]);
          const port = Number(stdout.match(/(?:^|\s)--port(?:=|\s+)(\d+)(?:\s|$)/)?.[1] ?? 8080);
          if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
          const host = stdout.match(/(?:^|\s)--host(?:=|\s+)(\S+)/)?.[1];
          const address = connectHost(addresses.includes(host) ? host : undefined);
          const response = await fetchImpl(`http://${address}:${port}/props`, { signal: AbortSignal.timeout(2000), redirect: "error" });
          if (!response.ok) {
            await response.body?.cancel();
            return null;
          }
          const props = await response.json();
          if (!props.model_path && !props.model_alias) return null;
          const name = basename(props.model_path || props.model_alias);
          let modelPath =
            props.model_path && isAbsolute(props.model_path) && stdout.includes(props.model_path) && /\.gguf$/i.test(props.model_path)
              ? await realpath(props.model_path).catch(() => null)
              : null;
          if (modelPath) {
            try {
              await validateModelSelection(modelPath);
            } catch {
              modelPath = null; // Monitoring remains available without a usable local model.
            }
          }
          return {
            id: key(pid, address, port, name, modelPath),
            name,
            address,
            port,
            modelPath,
            serviceId: getConfig().services.find((s) => s.port === port)?.id,
          };
        } catch {
          return null;
        }
      }),
    );
    const servers = candidates.filter(Boolean).map((s) => ({ ...s, watched: !!s.serviceId }));
    return { servers, runningPaths };
  }
  async function list(request) {
    localOnly(request);
    const configured = getConfig().modelDirectories ?? [];
    const userHome = await realpath(home);
    const roots = await folderRoots({ request, configured }, { home: userHome, mounts });
    const nearby = roots.filter((root) => [userHome, ...mounts].includes(root));
    const libraries = new Set(roots.filter((root) => !nearby.includes(root)));
    for (const suffix of ["models", "Models", "llama.cpp/models"]) {
      const path = join(userHome, suffix);
      if ((await realpath(path).catch(() => null)) === path) libraries.add(path);
    }
    const [{ servers, runningPaths }, scanned] = await Promise.all([
      running().catch(() => ({ servers: [], runningPaths: [] })),
      scanModelFolders([...libraries], { nearby }),
    ]);
    const models = scanned.models
      .filter((m) => m.launchable && !servers.some((s) => s.modelPath === m.path))
      .slice(0, 100)
      .map((m) => ({ name: m.filename, id: key(m.path, m.sizeBytes), modelPath: m.path, sizeBytes: m.sizeBytes }));
    const engines = await installed(runningPaths);
    choices = new Map([...models, ...servers, ...engines].map((item) => [item.id, item]));
    return { servers, models, engines, binaries: engines.map((item) => item.executable) };
  }
  async function connect(request, { id, mode, modelId }) {
    localOnly(request);
    if (!["monitor", "manage", "stack"].includes(mode) || typeof id !== "string") throw httpError(400, "Choose a discovered installation.");
    const changed = () => httpError(409, "The installation changed. Search again to reconnect.");
    const selected = choices.get(id);
    if (!selected) throw changed();
    if (busy()) throw httpError(409, "Wait for active work before connecting.");
    // Recheck the selected executable and model, without scanning every drive twice.
    const { servers } = selected.port ? await running().catch(() => ({ servers: [] })) : {};
    const config = getConfig();
    let match = selected.port ? servers.find((item) => item.id === id) : selected;
    if (!match) throw changed();
    let engine;
    if (mode === "stack") {
      if (!selected.executable) throw changed();
      engine = (await installed([selected.executable])).find((item) => item.id === id);
      if (!engine) throw changed();
      if (engine.serviceId) return { serviceId: engine.serviceId };
      match = modelId == null ? null : choices.get(modelId);
      if (modelId != null && !match?.modelPath) throw changed();
    } else if (selected.executable) throw changed();
    if (mode === "monitor") {
      if (!match.port || match.watched) throw httpError(409, "This server is already listed or no longer running.");
      const service = {
        id: "monitor-" + id,
        type: "Inference",
        name: match.name,
        group: "Existing servers",
        managed: false,
        userDefined: true,
        port: match.port,
        bindHost: match.address,
        health: { url: `http://${match.address}:${match.port}/health`, timeoutMs: 1500 },
      };
      await persistConfig({ ...config, services: [...config.services, service] });
      return { monitor: true, serviceId: service.id };
    }
    let model;
    let modelDirectories = config.modelDirectories ?? [];
    if (match) {
      if (!match.modelPath) throw httpError(409, "This server does not report a usable local model. Import a GGUF in Models.");
      const folder = dirname(match.modelPath);
      if (!modelDirectories.includes(folder))
        modelDirectories = await validateModelDirectories([...modelDirectories, folder], { request, configured: modelDirectories }, { home, mounts });
      try {
        if ((await realpath(match.modelPath)) !== match.modelPath) throw changed();
        model = await validateModelSelection(match.modelPath);
        if (match.sizeBytes != null && model.sizeBytes !== match.sizeBytes) throw changed();
      } catch {
        throw changed();
      }
    }
    if (busy() || config !== getConfig()) throw httpError(409, "Wait for active model work and try again.");
    if (engine) {
      const checked = await inspectEngine(engine.executable, run);
      const system = await systemSample();
      if (config !== getConfig()) throw changed();
      return registerEngine({ engine: checked, model, modelDirectories, directory, system, getConfig, persistConfig, busy });
    }
    if (
      config.services.some((s) => !s.localEngine && (s.id === "llama-cpp" || s.launcher)) ||
      (config.inference?.chatUrl && !config.services.some((s) => s.localEngine))
    )
      throw httpError(409, "Orbit will preserve your existing external engine. Use monitor mode instead.");
    await persistConfig({ ...config, modelDirectories });
    const job = await begin({ action: "install", localModelPath: match.modelPath });
    return { jobId: job.id };
  }
  return { list, connect };
}
