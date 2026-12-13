#!/usr/bin/env node
import { spawn } from "node:child_process";
import { checkSource, registerLauncher, installSource, recoverSource, verifyCandidate, verifyStartup, updateMessage } from "./source-update.mjs";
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
    server.once("error", () => reject(new Error(`Port ${port} is already in use. Choose another --ui-port/--backend-port.`)));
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
  const registered = await registerLauncher(projectRoot);
  const recovered = registered && (await recoverSource(projectRoot));
  const configPath = options.configPath ?? join(profileDir, `orbit.config.${options.uiPort}.json`);
  if (options.configPath) {
    if (!(await readJsonIfExists(configPath))) throw new Error(`Config file does not exist: ${configPath}`);
  } else {
    // Keep developer runs separate from production credentials, models, and state.
    const previous = await readJsonIfExists(configPath);
    await writePrivateJson(configPath, { ...(previous ?? localDevProfile(options.uiPort)), uiTarget: `http://127.0.0.1:${options.uiPort}` });
  }
  const env = localDevEnvironment(options, configPath);
  let pair;
  let closing = false;
  let updating = false;
  let candidate;
  function stop(code) {
    closing = true;
    process.exitCode = code;
    void pair?.stop();
  }

  function publish(status) {
    if (pair.backend.connected) pair.backend.send({ type: "source-status", status });
  }

  async function onMessage(message) {
    if (closing || updating || options.configPath) return;
    if (message?.type === "source-check") {
      candidate = null;
      try {
        candidate = await checkSource(projectRoot);
        publish(candidate);
      } catch (error) {
        publish({ phase: "error", message: updateMessage(error) });
      }
    } else if (message?.type === "source-install" && candidate?.phase === "available") {
      updating = true;
      let trialStarted = false;
      const update = candidate;
      candidate = null;
      try {
        await verifyCandidate(projectRoot, update);
        if (!(await pair.stop())) throw new Error("Unclean shutdown");
        if (closing) return;
        await installSource(projectRoot, update, async () => {
          if (closing) throw new Error("Shutdown requested");
          trialStarted = true;
          pair = launch({ phase: "restarting", current: update.target });
          await verifyStartup(projectRoot, options.uiPort, options.backendPort, update.target, pair.alive);
          return pair.alive;
        });
        publish({ phase: "updated", current: update.target });
      } catch (error) {
        const failed = { phase: "error", message: updateMessage(error) };
        if (pair.alive() && !trialStarted) publish(failed);
        else {
          await pair.stop();
          const restored = await recoverSource(projectRoot);
          if (!closing) pair = launch(restored ? { phase: "rolledBack", current: update.current, message: failed.message } : failed);
        }
      } finally {
        updating = false;
      }
    }
  }

  function launch(status) {
    const cli = fileURLToPath(new URL("bin/vite.js", import.meta.resolve("vite/package.json")));
    const backend = spawn(process.execPath, [join(projectRoot, "agent/server.mjs")], {
      cwd: projectRoot,
      env: { ...env, ORBIT_SOURCE_UPDATE: JSON.stringify(status) },
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    const ui = spawn(process.execPath, [cli, "dev", "--host", "127.0.0.1", "--port", String(options.uiPort)], {
      cwd: projectRoot,
      env,
      stdio: "inherit",
    });
    const children = [backend, ui];
    let stopping;
    const running = (child) => child.exitCode === null && child.signalCode === null;
    const alive = () => !stopping && children.every(running);
    const closed = Promise.all(
      children.map(
        (child) =>
          new Promise((resolveExit) => {
            child.once("close", (code, signal) => {
              resolveExit();
              if (!stopping && !updating) stop(code ?? (signal === "SIGINT" ? 130 : 1));
            });
            child.on("error", (error) => console.error(error.message));
          }),
      ),
    );
    backend.on("message", (message) => {
      if (!stopping)
        void onMessage(message).catch((error) => {
          console.error("Could not recover the Orbit update. The private backup was kept.", error.message);
          stop(1);
        });
    });
    return {
      backend,
      alive,
      stop() {
        if (stopping) return stopping;
        for (const child of children) if (running(child)) child.kill("SIGTERM");
        const timer = setTimeout(() => {
          for (const child of children) if (running(child)) child.kill("SIGKILL");
        }, 7000);
        stopping = closed.then(() => {
          clearTimeout(timer);
          return backend.exitCode === 0;
        });
        return stopping;
      },
    };
  }
  pair = launch(
    !registered
      ? { phase: "disabled", message: "Updates need a Git clone of the official Orbit repository." }
      : options.configPath
        ? { phase: "disabled", message: "Automatic updates require the default development profile." }
        : recovered
          ? { phase: "rolledBack", message: "An earlier update was interrupted." }
          : { phase: "idle" },
  );
  process.once("SIGINT", () => stop(130));
  process.once("SIGTERM", () => stop(143));
  console.log(`Orbit local dev: http://127.0.0.1:${options.uiPort} (backend ${options.backendPort})`);
  console.log(options.configPath ? `Using explicitly selected configuration: ${configPath}` : "Using the isolated local development profile.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startLocalDev().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
