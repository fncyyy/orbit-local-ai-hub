import { desktopReleases } from "../../agent/desktop-update.mjs";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const xdg = process.env.XDG_DATA_HOME;
const profile =
  process.platform === "darwin"
    ? join(homedir(), "Library/Application Support/Orbit")
    : join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".local/share"), "orbit");
const managed = process.argv.includes("--managed");
const stop = process.argv.includes("--stop");
// Use a short relative name even if the user's home path exceeds the Unix socket limit.
const socketPath = "desktop.sock";
let url;
let worker;
let stopping = false;
let change;
const background = process.argv.includes("--background");

function openDashboard() {
  if (!url || process.argv.includes("--no-browser")) return;
  execFile(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [url], (error) => {
    if (error) console.error(`Open ${url} in your browser.`);
  });
}

function shutdown() {
  stopping = true;
  worker?.kill("SIGTERM");
}

async function claimProfile() {
  const control = createServer((client) => {
    client.on("error", () => {});
    client.setTimeout(3000, () => client.destroy());
    client.once("data", (data) => {
      client.end();
      if (data.toString() === "stop") shutdown();
      else openDashboard();
    });
  });
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!stop) {
      try {
        control.listen(socketPath);
        await once(control, "listening");
        process.once("exit", () => control.close());
        return true;
      } catch (error) {
        if (error.code !== "EADDRINUSE") throw error;
      }
    }
    const client = createConnection(socketPath);
    try {
      await once(client, "connect");
      client.on("error", () => {});
      client.end(stop ? "stop" : "open");
      return false;
    } catch (error) {
      if (!["ECONNREFUSED", "ENOENT"].includes(error.code)) throw error;
      if (stop) return false;
      // Recover a stale socket after an unclean shutdown. Never delete regular files.
      if (error.code === "ECONNREFUSED") {
        const previous = await lstat(socketPath);
        if (!previous.isSocket()) throw error;
        await unlink(socketPath);
      }
    }
  }
  throw new Error("Unable to start a single Orbit instance.");
}

async function launch() {
  process.umask(0o077);
  await mkdir(profile, { recursive: true, mode: 0o700 });
  process.chdir(profile);
  if (!(await claimProfile())) return;
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  if (managed) {
    // The Mac host owns this pipe, including on force quit.
    process.stdin.on("end", shutdown);
    process.stdin.on("data", openDashboard);
  }
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("ORBIT_") || key.startsWith("VINEXT_")) delete process.env[key];
  }
  const { version } = JSON.parse(await readFile(join(root, "package.json")));
  const release = JSON.parse(
    await readFile(join(root, "desktop-release.json")).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "{}";
    }),
  );
  const releases = desktopReleases(profile, { ...release, version });
  // An interrupted trial must be recovered before opening the database again.
  await releases.finish(false);
  await releases.reconcileInstaller();
  let first = true;
  while (!stopping) {
    const state = await releases.load();
    const selected = state.trial ? state.trial.candidate : state.active;
    let runtime,
      ready = false,
      code;
    change = null;
    try {
      runtime = selected ? await releases.extract(selected) : root;
      if (stopping) break;
      const env = {
        ...process.env,
        ORBIT_INSTALL_ROOT: root,
        ORBIT_RELEASE: JSON.stringify({ ...release, version }),
        ORBIT_APP_VERSION: releases.releaseVersion(selected),
        ORBIT_MIGRATE: state.trial ? "1" : "0",
        ORBIT_PORT: url ? new URL(url).port : "9475",
      };
      const current = fork(join(runtime, "scripts/desktop/runtime.mjs"), [], { env, stdio: ["ignore", "inherit", "inherit", "ipc"] });
      worker = current;
      const limit = setTimeout(() => current.kill("SIGKILL"), 60000);
      worker.on("message", (message) => {
        if (message.action === "ready") {
          ready = true;
          clearTimeout(limit);
          url = message.url;
        } else if (message.action === "quit") shutdown();
        else if (["apply", "rollback"].includes(message.action) && !change && ready) {
          change = message.action;
          worker.kill("SIGTERM");
        }
      });
      const exited = once(worker, "exit");
      await Promise.race([exited, once(worker, "message")]);
      if (ready) {
        if (state.trial) await releases.finish(true);
        console.log(`Orbit desktop ready at ${url}`);
        if (process.platform === "darwin" && !process.argv.includes("--no-browser")) {
          execFile("/usr/bin/defaults", ["write", "local.orbit.widgets", "desktopEndpoint", "-string", url], () => {});
        }
        if (first && !background) openDashboard();
        first = false;
      }
      [code] = await exited;
      clearTimeout(limit);
      worker = null;
    } catch (error) {
      worker?.kill("SIGTERM");
      if (worker && worker.exitCode === null && !worker.signalCode) await once(worker, "exit");
      if (!state.trial) throw error;
      ready = false;
      console.error(error);
    } finally {
      if (runtime && runtime !== root) await rm(runtime, { recursive: true, force: true });
    }
    if (!ready && state.trial) {
      await releases.finish(false);
      continue;
    }
    if (stopping || !change) return stopping ? 0 : ready ? (code ?? 1) : 1;
    if (code !== 0) throw new Error("Orbit could not stop cleanly. The pending update was not installed.");
    await releases.trial(change === "rollback");
  }
  return 0;
}

launch()
  .then((code) => process.exit(code ?? 0))
  .catch(async (error) => {
    console.error(error);
    await writeFile(join(profile, "desktop-error.log"), String(error.stack ?? error), { mode: 0o600 }).catch(() => {});
    process.exit(1);
  });
