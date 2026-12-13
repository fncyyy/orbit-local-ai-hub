import { access, chmod, copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function cleanText(value, label) {
  if (typeof value !== "string" || /[\0\r\n]/.test(value)) throw new Error(`${label} must be a single line of text`);
  return value;
}

export function absolutePath(value, label) {
  cleanText(value, label);
  if (!isAbsolute(value)) throw new Error(`${label} must be an absolute path`);
  return resolve(value);
}

export function validPort(value, label = "Port") {
  if (!/^\d+$/.test(String(value))) throw new Error(`${label} must be an integer from 1 to 65535`);
  const port = Number(value);
  if (port < 1 || port > 65535) throw new Error(`${label} must be an integer from 1 to 65535`);
  return port;
}

export function validUnit(value) {
  if (!/^[A-Za-z0-9_.@-]+\.service$/.test(value ?? "")) throw new Error("Unit must be a plain user .service name");
  if (["orbit-ui.service", "orbit-backend.service"].includes(value))
    throw new Error("Inference unit cannot use a reserved Orbit UI/backend service name");
  return value;
}

export function systemdQuote(value, exec = false) {
  cleanText(String(value), "systemd value");
  let escaped = String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%");
  if (exec) escaped = escaped.replaceAll("$", () => "$$");
  return `"${escaped}"`;
}

export function setupOptions(input = {}) {
  const root = absolutePath(input.root ?? projectRoot, "Project directory");
  const dataDir = absolutePath(input.dataDir ?? join(root, "data"), "Data directory");
  const modelHost = input.modelHost ?? "127.0.0.1";
  cleanText(modelHost, "Model host");
  const octets = modelHost.split(".").map(Number);
  const tailnetIp =
    /^\d+\.\d+\.\d+\.\d+$/.test(modelHost) &&
    octets.every((value) => Number.isInteger(value) && value >= 0 && value <= 255) &&
    octets[0] === 100 &&
    octets[1] >= 64 &&
    octets[1] <= 127;
  if (!["127.0.0.1", "0.0.0.0"].includes(modelHost) && !tailnetIp)
    throw new Error("Model bind address must be 127.0.0.1, 0.0.0.0, or a Tailscale IPv4 address");
  const directories = input.modelDirs ?? [join(dataDir, "models")];
  if (!Array.isArray(directories)) throw new Error("Model directories must be an array");
  return {
    ...input,
    root,
    dataDir,
    configPath: absolutePath(input.configPath ?? join(root, "orbit.config.json"), "Config path"),
    statePath: absolutePath(input.statePath ?? join(dataDir, "orbit-state.json"), "State path"),
    launchPath: absolutePath(input.launchPath ?? join(dataDir, "llama-launch.json"), "Launch config path"),
    modelDirs: [...new Set(directories.map((directory) => absolutePath(directory, "Model directory")))],
    executable: input.executable ? absolutePath(input.executable, "Executable") : "",
    model: input.model ? absolutePath(input.model, "Model") : "",
    workingDirectory: absolutePath(input.workingDirectory ?? root, "Working directory"),
    modelHost,
    modelPort: validPort(input.modelPort ?? 8080, "Model port"),
    uiPort: validPort(input.uiPort ?? 3000, "UI port"),
    backendPort: validPort(input.backendPort ?? 9472, "Backend port"),
    unit: validUnit(input.unit ?? "orbit-llama-cpp.service"),
    nodePath: absolutePath(input.nodePath ?? process.execPath, "Node executable"),
    requireIdentity: input.requireIdentity === true,
  };
}

export function newLaunchConfig(options, legacy = null) {
  const args =
    legacy?.args ??
    (options.model
      ? [
          "--model",
          options.model,
          "--ctx-size",
          "32768",
          "--n-gpu-layers",
          "all",
          "--host",
          options.modelHost,
          "--port",
          String(options.modelPort),
          "-t",
          "4",
          "-tb",
          "4",
          "-b",
          "512",
          "-ub",
          "128",
          "--flash-attn",
          "on",
          "--cont-batching",
          "--parallel",
          "1",
          "--slots",
          "--metrics",
        ]
      : []);
  if (legacy) {
    return {
      version: 1,
      executable:
        options.executable ||
        absolutePath(legacy.command, "Legacy executable (use --executable for commands previously found through PATH)"),
      workingDirectory: legacy.cwd ? resolve(options.root, legacy.cwd) : options.workingDirectory,
      ...launchMetadataFromArgs(args),
      args,
    };
  }
  return {
    version: 1,
    executable: legacy?.command ?? options.executable,
    workingDirectory: legacy?.cwd ?? options.workingDirectory,
    modelPath: options.model,
    host: options.modelHost,
    context: 32768,
    gpuLayers: -1,
    threads: 4,
    batch: 512,
    microBatch: 128,
    parallel: 1,
    embeddings: false,
    flashAttention: true,
    memoryMap: true,
    continuousBatching: true,
    metrics: true,
    extraArgs: ["--slots"],
    args,
  };
}

export function launchMetadataFromArgs(args) {
  if (!Array.isArray(args)) throw new Error("Legacy launch args must be an array");
  for (const argument of args) cleanText(argument, "Legacy launch argument");
  const fields = {
    "--model": "modelPath",
    "-m": "modelPath",
    "--ctx-size": "context",
    "-c": "context",
    "--n-gpu-layers": "gpuLayers",
    "-ngl": "gpuLayers",
    "--host": "host",
    "--port": "port",
    "--threads": "threads",
    "-t": "threads",
    "--threads-batch": "batchThreads",
    "-tb": "batchThreads",
    "--batch-size": "batch",
    "-b": "batch",
    "--ubatch-size": "microBatch",
    "-ub": "microBatch",
    "--parallel": "parallel",
    "-np": "parallel",
  };
  const booleans = {
    "--metrics": ["metrics", true],
    "--no-metrics": ["metrics", false],
    "--embedding": ["embeddings", true],
    "--embeddings": ["embeddings", true],
    "--mmap": ["memoryMap", true],
    "--no-mmap": ["memoryMap", false],
    "--cont-batching": ["continuousBatching", true],
    "--no-cont-batching": ["continuousBatching", false],
  };
  const result = { metrics: false, embeddings: false, extraArgs: [] };
  for (let index = 0; index < args.length; index += 1) {
    const [flag, inline] = args[index].split(/=(.*)/s);
    if (flag in fields) {
      const value = inline ?? args[++index];
      if (value === undefined) throw new Error(`${flag} is missing a value in the legacy command`);
      const field = fields[flag];
      if (["modelPath", "host"].includes(field)) result[field] = value;
      else {
        const number = field === "gpuLayers" && value === "all" ? -1 : Number(value);
        if (!Number.isInteger(number)) throw new Error(`${flag} is not an integer in the legacy command`);
        result[field] = number;
      }
    } else if (flag in booleans) {
      const [field, enabled] = booleans[flag];
      result[field] = inline === undefined ? enabled : enabled && ["true", "1", "on"].includes(inline);
    } else if (["--flash-attn", "-fa"].includes(flag)) {
      const explicit =
        inline ?? (["on", "off", "auto", "true", "false", "1", "0"].includes(args[index + 1]) ? args[++index] : "on");
      if (explicit !== "auto") result.flashAttention = ["on", "true", "1"].includes(explicit);
    } else result.extraArgs.push(args[index]);
  }
  return result;
}

function upstreamHost(host) {
  if (host === "0.0.0.0") return "127.0.0.1";
  return host;
}

export async function newOrbitConfig(options) {
  const template = JSON.parse(await readFile(join(options.root, "orbit.config.example.json"), "utf8"));
  const upstream = `http://${upstreamHost(options.modelHost)}:${options.modelPort}`;
  const service = template.services.find((item) => item.id === "llama-cpp");
  if (!service) throw new Error("Example configuration is missing the llama-cpp service");
  service.port = options.modelPort;
  service.systemd = { unit: options.unit };
  service.launcher.configPath = options.launchPath;
  service.health.url = `${upstream}/health`;
  template.modelDirectories = options.modelDirs;
  template.uiTarget = `http://127.0.0.1:${options.uiPort}`;
  template.inference.chatUrl = `${upstream}/v1/chat/completions`;
  return template;
}

export async function readJsonIfExists(pathname) {
  try {
    const value = JSON.parse(await readFile(pathname, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON must be an object");
    return value;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`Unable to read ${pathname}: ${error.message}`);
  }
}

export async function writePrivateJson(pathname, value, exclusive = false) {
  await mkdir(dirname(pathname), { recursive: true, mode: 0o700 });
  if (exclusive) {
    await writeFile(pathname, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    return;
  }
  const temporary = `${pathname}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await rename(temporary, pathname);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw new Error(`Unable to write ${pathname}: ${error.message}`);
  }
}

export async function initializeSetup(input = {}) {
  const options = setupOptions(input);
  if (!(await stat(options.root)).isDirectory()) throw new Error("Project directory does not exist");
  if (!(await stat(options.workingDirectory)).isDirectory()) throw new Error("Working directory does not exist");
  if (options.executable) await access(options.executable, constants.X_OK);
  if (options.model) {
    if (!options.model.toLowerCase().endsWith(".gguf") || !(await stat(options.model)).isFile())
      throw new Error("Model must be an existing GGUF file");
    if (
      !options.modelDirs.some((root) => {
        const path = relative(root, options.model);
        return path && !path.startsWith("..") && !isAbsolute(path);
      })
    )
      throw new Error("Model must be inside a configured model directory");
  }
  // Only the default local model directory is created. Other roots must already exist.
  for (const directory of options.modelDirs) {
    if (directory === join(options.dataDir, "models")) await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await stat(directory)).isDirectory()) throw new Error(`Model directory does not exist: ${directory}`);
  }
  let config = await readJsonIfExists(options.configPath);
  const created = !config;
  let changed = false;
  if (created) config = await newOrbitConfig(options);
  if (!Array.isArray(config.services)) throw new Error("Orbit configuration must contain a services array");
  let service = config.services.find((item) => item.id === "llama-cpp");
  if (options.upgrade) {
    if (!service) {
      service = (await newOrbitConfig(options)).services[0];
      config.services.push(service);
    }
    // An explicitly requested migration preserves legacy executable/argv/cwd.
    options.legacyLaunch = service.launch;
    service.systemd = { ...service.systemd, unit: service.systemd?.unit ?? options.unit };
    service.launcher = {
      ...service.launcher,
      configPath: service.launcher?.configPath ?? options.launchPath,
      startupTimeoutMs: service.launcher?.startupTimeoutMs ?? 300000,
    };
    service.managed = true;
    delete service.launch;
    delete service.stop;
    changed = true;
  }
  if (service?.launcher?.configPath)
    options.launchPath = absolutePath(service.launcher.configPath, "Configured launch path");
  if (service?.systemd?.unit) options.unit = validUnit(service.systemd.unit);
  if (service?.port !== undefined) options.modelPort = validPort(service.port, "Configured model port");
  if (config.uiTarget) {
    const target = new URL(config.uiTarget);
    if (target.protocol === "http:" && ["127.0.0.1", "localhost"].includes(target.hostname))
      options.uiPort = validPort(target.port || 80, "Configured UI port");
  }
  let launchCreated = false;
  const existingLaunch = service?.launcher?.configPath && (await readJsonIfExists(options.launchPath));
  const incomplete = existingLaunch?.version === 1 && existingLaunch.executable === "" && options.executable;
  if (incomplete) {
    // Complete a scaffold without overwriting user-selected models, arguments or other settings.
    await writePrivateJson(options.launchPath, { ...existingLaunch, executable: options.executable });
    changed = true;
  }
  if (service?.launcher?.configPath && !existingLaunch) {
    await writePrivateJson(
      options.launchPath,
      options.capturedLaunch ?? newLaunchConfig(options, options.legacyLaunch),
      true,
    );
    launchCreated = true;
  }
  if (created) await writePrivateJson(options.configPath, config, true);
  else if (options.upgrade) {
    const backup = join(options.dataDir, "backups", `orbit.config.${Date.now()}.json`);
    await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
    await copyFile(options.configPath, backup, constants.COPYFILE_EXCL);
    await chmod(backup, 0o600);
    await writePrivateJson(options.configPath, config);
  }
  return { options, config, created, changed, launchCreated };
}

export async function renderUnits(input, directory, { replace = false, onlyLlama = false } = {}) {
  const options = setupOptions(input);
  directory = absolutePath(directory, "User unit directory");
  const nodeBin = dirname(options.nodePath);
  if (nodeBin.includes(":")) throw new Error("Node directory cannot contain ':' in a service PATH");
  const env = (name, value) => systemdQuote(`${name}=${value}`);
  const tokens = {
    // WorkingDirectory takes an absolute path, not an ExecStart command token.
    ORBIT_ROOT: options.root.replaceAll("%", "%%"),
    NODE_PATH: systemdQuote(options.nodePath, true),
    BACKEND_SCRIPT: systemdQuote(join(options.root, "agent/server.mjs"), true),
    VINEXT_CLI: systemdQuote(join(options.root, "node_modules/vinext/dist/cli.js"), true),
    LAUNCH_SCRIPT: systemdQuote(join(options.root, "scripts/launch-llama-from-config.sh"), true),
    LAUNCH_CONFIG: systemdQuote(options.launchPath, true),
    UI_PORT: String(options.uiPort),
    BACKEND_PORT_ENV: env("ORBIT_PORT", options.backendPort),
    NODE_PATH_ENV: env("ORBIT_NODE_PATH", options.nodePath),
    CONFIG_ENV: env("ORBIT_CONFIG", options.configPath),
    STATE_ENV: env("ORBIT_STATE", options.statePath),
    IDENTITY_ENV: env("ORBIT_REQUIRE_TAILSCALE_IDENTITY", options.requireIdentity),
    PATH_ENV: env("PATH", `${nodeBin}:/usr/local/bin:/usr/bin:/bin`),
  };
  const names = onlyLlama
    ? ["orbit-llama-cpp.service"]
    : ["orbit-ui.service", "orbit-backend.service", "orbit-llama-cpp.service"];
  const result = [];
  const targets = names.map((name) => join(directory, name === "orbit-llama-cpp.service" ? options.unit : name));
  if (new Set(targets).size !== targets.length) throw new Error("Service rendering would overwrite a duplicate target");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const name of names) {
    const target = join(directory, name === "orbit-llama-cpp.service" ? options.unit : name);
    const template = await readFile(join(options.root, "deploy/systemd/user", name), "utf8");
    const rendered = template.replace(/__([A-Z_]+)__/g, (_, key) => {
      if (!(key in tokens)) throw new Error(`Unknown service template token: ${key}`);
      return tokens[key];
    });
    let previous = null;
    try {
      previous = await readFile(target, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (previous === rendered) {
      result.push({ target, status: "unchanged" });
      continue;
    }
    if (previous !== null && !replace) {
      result.push({ target, status: "preserved" });
      continue;
    }
    if (previous !== null) {
      const backup = join(options.dataDir, "backups", `${name}.${Date.now()}.bak`);
      await mkdir(dirname(backup), { recursive: true, mode: 0o700 });
      await writeFile(backup, previous, { mode: 0o600, flag: "wx" });
    }
    await writeFile(target, rendered, { mode: 0o644, flag: previous === null ? "wx" : "w" });
    result.push({ target, status: previous === null ? "created" : "replaced" });
  }
  return result;
}
