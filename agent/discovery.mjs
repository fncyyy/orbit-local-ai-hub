import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { access, realpath } from "node:fs/promises";
import { folderRoots, localRequest, mountRoots, validateModelDirectories } from "./model-folders.mjs";
import { scanModelFolders, validateModelSelection } from "./model-library.mjs";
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
  home = homedir(),
  mounts = mountRoots,
  fetchImpl = fetch,
}) {
  async function running() {
    const listing = await run("/bin/ps", ["-axww", "-o", "uid=,pid=,comm="]);
    const pids = serverProcesses(listing.stdout, process.getuid(), getOwnedPids());
    const candidates = await Promise.all(
      pids.map(async (pid) => {
        try {
          const { stdout } = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="]);
          const port = Number(stdout.match(/(?:^|\s)--port(?:=|\s+)(\d+)(?:\s|$)/)?.[1] ?? 8080);
          if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
          const response = await fetchImpl(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(2000), redirect: "error" });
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
          return { id: key(pid, port, name, modelPath), name, port, modelPath, watched: getConfig().services.some((s) => s.port === port) };
        } catch {
          return null;
        }
      }),
    );
    return candidates.filter(Boolean);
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
    const [servers, scanned] = await Promise.all([running(), scanModelFolders([...libraries], { nearby })]);
    const models = scanned.models
      .filter((m) => m.launchable && !servers.some((s) => s.modelPath === m.path))
      .slice(0, 100)
      .map((m) => ({ name: m.filename, id: key(m.path, m.sizeBytes), modelPath: m.path, sizeBytes: m.sizeBytes }));
    const binaries = [];
    for (const path of [
      "/opt/homebrew/bin/llama-server",
      "/usr/local/bin/llama-server",
      "/usr/bin/llama-server",
      join(home, "llama.cpp/build/bin/llama-server"),
      join(home, ".local/bin/llama-server"),
    ]) {
      if (
        await access(path).then(
          () => true,
          () => false,
        )
      )
        binaries.push(path);
    }
    return { servers, models, binaries };
  }
  async function connect(request, { id, mode }) {
    localOnly(request);
    if (!["monitor", "manage"].includes(mode) || typeof id !== "string") throw httpError(400, "Choose a discovered installation.");
    const { servers, models } = await list(request);
    const match = [...servers, ...models].find((s) => s.id === id);
    if (!match) throw httpError(409, "The installation changed. Search again to reconnect.");
    if (busy()) throw httpError(409, "Wait for active work before connecting.");
    const config = getConfig();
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
        health: { url: `http://127.0.0.1:${match.port}/health`, timeoutMs: 1500 },
      };
      await persistConfig({ ...config, services: [...config.services, service] });
      return { monitor: true };
    }
    if (!match.modelPath) throw httpError(409, "This server does not report a usable local model. Import a GGUF in Models.");
    if (
      config.services.some((s) => !s.localEngine && (s.id === "llama-cpp" || s.launcher)) ||
      (config.inference?.chatUrl && !config.services.some((s) => s.localEngine))
    )
      throw httpError(409, "Orbit will preserve your existing external engine. Use monitor mode instead.");
    const modelDirectories = await validateModelDirectories(
      [...new Set([...config.modelDirectories, dirname(match.modelPath)])],
      { request, configured: config.modelDirectories },
      { home, mounts },
    );
    await validateModelSelection(match.modelPath);
    if (busy()) throw httpError(409, "Wait for active model work.");
    await persistConfig({ ...config, modelDirectories });
    const job = await begin({ action: "install", localModelPath: match.modelPath });
    return { jobId: job.id };
  }
  return { list, connect };
}
