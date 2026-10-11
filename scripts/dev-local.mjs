#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { absolutePath, projectRoot, readJsonIfExists, validPort, writePrivateJson } from "./setup-config.mjs";

export function devOptions(args = [], env = process.env) {
  const options = {
    uiPort: validPort(env.ORBIT_UI_PORT ?? 5191, "UI port"),
    backendPort: validPort(env.ORBIT_PORT ?? 9472, "Backend port"),
    configPath: env.ORBIT_CONFIG ? absolutePath(resolve(env.ORBIT_CONFIG), "Config path") : null,
  };
  const flags = { "--ui-port": "uiPort", "--backend-port": "backendPort", "--config": "configPath" };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--help") {
      options.help = true;
      continue;
    }
    if (!(flag in flags)) throw new Error(`Unknown dev option: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    options[flags[flag]] = flag === "--config" ? absolutePath(resolve(value), "Config path") : validPort(value, flag);
  }
  if (options.uiPort === options.backendPort) throw new Error("UI and backend ports must differ");
  return options;
}

export function checkAvailablePort(port) {
  return new Promise((resolveCheck, reject) => {
    const server = createServer();
    server.once("error", () =>
      reject(new Error(`Port ${port} is already in use. Choose another --ui-port/--backend-port.`)),
    );
    server.listen(port, "127.0.0.1", () => server.close(resolveCheck));
  });
}

export function localDevProfile(uiPort) {
  return { uiTarget: `http://127.0.0.1:${validPort(uiPort, "UI port")}`, modelDirectories: [], services: [] };
}

export function localDevEnvironment(options, configPath, env = process.env) {
  const profileDir = join(projectRoot, "data/dev");
  // Installed ORBIT_STATE/ORBIT_GATEWAY_STATE never select developer credentials or SQLite.
  const statePath = join(profileDir, `orbit-state.${options.backendPort}.json`);
  return {
    ...env,
    ORBIT_HOST: "127.0.0.1",
    ORBIT_PORT: String(options.backendPort),
    ORBIT_CONFIG: configPath,
    ORBIT_STATE: statePath,
    ORBIT_GATEWAY_STATE: join(dirname(statePath), `gateway-dev.${options.backendPort}.json`),
    ORBIT_REQUIRE_TAILSCALE_IDENTITY: "false",
    ORBIT_BASIC_AUTH_USER: "",
    ORBIT_BASIC_AUTH_PASSWORD: "",
    ORBIT_DEV_BACKEND: `http://127.0.0.1:${options.backendPort}`,
    ORBIT_DEV_IDENTITY: "orbit-local-dev",
  };
}

export async function startLocalDev(args = process.argv.slice(2)) {
  const options = devOptions(args);
  if (options.help) {
    console.log(
      "Usage: npm run dev -- [--ui-port 5191] [--backend-port 9472] [--config /absolute/orbit.config.json]\nDefaults to an isolated local profile with no model endpoints. --config or ORBIT_CONFIG explicitly uses your configured services.",
    );
    return;
  }
  await Promise.all([checkAvailablePort(options.uiPort), checkAvailablePort(options.backendPort)]);
  const profileDir = join(projectRoot, "data/dev");
  const configPath = options.configPath ?? join(profileDir, `orbit.config.${options.uiPort}.json`);
  if (options.configPath) {
    if (!(await readJsonIfExists(configPath))) throw new Error(`Config file does not exist: ${configPath}`);
  } else {
    // Keep developer runs separate from production credentials, models, and state.
    const previous = await readJsonIfExists(configPath);
    await writePrivateJson(configPath, {
      ...(previous ?? localDevProfile(options.uiPort)),
      uiTarget: `http://127.0.0.1:${options.uiPort}`,
    });
  }
  const env = localDevEnvironment(options, configPath);
  const cli = fileURLToPath(new URL("bin/vite.js", import.meta.resolve("vite/package.json")));
  const backend = spawn(process.execPath, [join(projectRoot, "agent/server.mjs")], {
    cwd: projectRoot,
    env,
    stdio: "inherit",
  });
  const ui = spawn(process.execPath, [cli, "dev", "--host", "127.0.0.1", "--port", String(options.uiPort)], {
    cwd: projectRoot,
    env,
    stdio: "inherit",
  });
  const children = [backend, ui];
  let stopping = false;
  let killTimer;
  const stop = (code) => {
    if (stopping) return;
    stopping = true;
    process.exitCode = code;
    for (const child of children) if (child.exitCode === null) child.kill("SIGTERM");
    killTimer = setTimeout(() => {
      for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
    }, 5000);
    killTimer.unref();
  };
  for (const child of children) {
    child.on("error", (error) => {
      console.error(error.message);
      stop(1);
    });
    child.on("exit", (code, signal) => {
      if (!stopping) stop(code ?? (signal === "SIGINT" ? 130 : 1));
      if (children.every((entry) => entry.exitCode !== null || entry.signalCode !== null)) clearTimeout(killTimer);
    });
  }
  process.on("SIGINT", () => stop(130));
  process.on("SIGTERM", () => stop(143));
  console.log(`Orbit local dev: http://127.0.0.1:${options.uiPort} (backend ${options.backendPort})`);
  console.log(
    options.configPath
      ? `Using explicitly selected configuration: ${configPath}`
      : "Isolated profile; no model services or remote endpoints configured.",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startLocalDev().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
