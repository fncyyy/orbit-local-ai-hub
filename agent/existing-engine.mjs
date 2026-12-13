import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, realpath, stat, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { httpError } from "./http-error.mjs";
import { createLlamaLaunchConfig } from "./inference-launch.mjs";
import { connectHost } from "./inference-endpoint.mjs";
import { inspectLaunchFlags, resolveManagedArguments, simpleSupport } from "./launch-preflight.mjs";
import { freeLocalPort } from "./local-setup.mjs";
import { automaticLaunch } from "./starter-models.mjs";
import { writePrivateJson } from "./private-json.mjs";

// Searching must never execute a program. Only offer a local, executable file
// owned by this account or root, collapsing Homebrew and other symlink aliases.
export async function findEngines(home, runningPaths = []) {
  const paths = [
    "/opt/homebrew/bin/llama-server",
    "/usr/local/bin/llama-server",
    "/usr/bin/llama-server",
    "/opt/llama.cpp/build/bin/llama-server",
    join(home, "llama.cpp/build/bin/llama-server"),
    join(home, "llama.cpp/bin/llama-server"),
    join(home, ".local/bin/llama-server"),
    join(home, "bin/llama-server"),
    ...runningPaths,
  ];
  const found = new Map();
  for (const path of new Set(paths)) {
    try {
      const executable = await realpath(path);
      if (basename(executable) !== "llama-server") continue;
      const info = await stat(executable);
      // Ubuntu's default umask can leave a source build writable by the
      // user's primary group. Still reject other owners and public writes.
      const ownBuild = info.uid === process.getuid() && info.gid === process.getgid();
      if (!info.isFile() || ![0, process.getuid()].includes(info.uid) || info.mode & (ownBuild ? 0o6002 : 0o6022)) continue;
      await access(executable, constants.X_OK);
      const identity = [info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs].join("-");
      if (!found.has(identity))
        found.set(identity, {
          executable,
          id: createHash("sha256")
            .update(executable + identity)
            .digest("hex")
            .slice(0, 24),
        });
    } catch {
      // Common install locations are optional.
    }
  }
  return [...found.values()];
}

export async function inspectEngine(executable, run) {
  const workingDirectory = dirname(executable);
  const probe = async (flag) => {
    const { stdout, stderr } = await run(executable, [flag], { cwd: workingDirectory, timeoutMs: 15000 });
    return stdout + "\n" + (stderr ?? "");
  };
  try {
    const help = await probe("--help");
    if (!["--model", "--host", "--port", "--ctx-size"].every((flag) => help.includes(flag))) throw new Error();
    const identity = await probe("--version");
    const version = identity.match(/\bbuild (\d+)\b/i)?.[1] ?? identity.match(/version:\s*(\d+)(?![.\d])/i)?.[1];
    const devices = await probe("--list-devices").catch(() => "");
    const backend = /^\s*CUDA\d+:/im.test(devices)
      ? "CUDA"
      : /^\s*(Metal|MTL)\d+:/im.test(devices)
        ? "Metal"
        : /^\s*Vulkan\d+:/im.test(devices)
          ? "Vulkan"
          : "CPU";
    return { executable, workingDirectory, version: version ? "b" + version : "local", backend, help };
  } catch {
    throw httpError(409, "This llama-server couldn’t run or lacks required options. Check its installation or use Orbit’s engine.");
  }
}

export function endpointMatches(service, chatUrl) {
  if (!chatUrl || !service.port) return false;
  const url = new URL(chatUrl);
  return Number(url.port || 80) === service.port && [connectHost(service.bindHost), "localhost"].includes(url.hostname);
}

// Record an independent, stopped stack. Never replay a discovered process's
// arguments, replace its executable, reuse its port or stop its process.
export async function registerEngine({ engine, model, modelDirectories, directory, system, getConfig, persistConfig, busy }) {
  const config = getConfig();
  const chat = config.inference?.chatUrl;
  if (config.inference?.apiKey || (chat && !config.services.some((s) => s.launcher && endpointMatches(s, chat))))
    throw httpError(409, "Your current chat endpoint is configured separately. Keep it in place with Monitor only.");
  const ports = new Set(config.services.map((s) => s.port));
  let port = await freeLocalPort();
  while (ports.has(port)) port = await freeLocalPort();
  const base = `http://127.0.0.1:${port}`;
  const group = "llama.cpp " + engine.version;
  const id = "llama-local-" + randomUUID();
  const service = {
    id,
    name: "llama.cpp",
    type: "Inference",
    group: config.services.some((s) => s.group === group) ? group + " · " + port : group,
    managed: true,
    userDefined: true,
    port,
    bindHost: "127.0.0.1",
    health: { url: base + "/health", timeoutMs: 1500 },
    launcher: { configPath: join(directory, `launch-${randomUUID()}.json`), startupTimeoutMs: 180000 },
    localEngine: { source: "existing", version: engine.version, backend: engine.backend, modelPath: model?.path ?? "", modelId: null },
  };
  const settings = automaticLaunch({
    system,
    model: model ?? { path: "", sizeBytes: 0 },
    backend: engine.backend,
    support: simpleSupport(engine.help),
  });
  const launch = model
    ? createLlamaLaunchConfig(settings, engine, port)
    : {
        ...settings,
        executable: engine.executable,
        workingDirectory: engine.workingDirectory,
        port,
        args: [],
        updatedAt: new Date().toISOString(),
        version: 1,
      };
  if (model) {
    launch.args = resolveManagedArguments(launch, engine.help).args;
    const errors = inspectLaunchFlags(launch.args, engine.help);
    if (errors.length) throw httpError(409, errors.join("\n"));
  }
  await writePrivateJson(service.launcher.configPath, launch);
  try {
    if (busy() || config !== getConfig()) throw httpError(409, "Orbit is busy or settings changed. Try again.");
    await persistConfig({
      ...config,
      modelDirectories,
      services: [...config.services, service],
      inference: { ...config.inference, chatUrl: chat || base + "/v1/chat/completions" },
    });
  } catch (error) {
    await unlink(service.launcher.configPath).catch(() => {});
    throw error;
  }
  return { serviceId: id, needsModel: !model };
}
