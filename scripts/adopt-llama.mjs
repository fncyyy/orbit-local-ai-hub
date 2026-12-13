#!/usr/bin/env node
import { readFile, realpath, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  initializeSetup,
  newLaunchConfig,
  readJsonIfExists,
  renderUnits,
  setupOptions,
  validUnit,
} from "./setup-config.mjs";
import { parseSetupArgs } from "./setup.mjs";

const run = promisify(execFile);

export function adoptionOptions(input, capturedLaunch) {
  const capturedHost = capturedLaunch.host ?? "127.0.0.1";
  const options = setupOptions({ ...input, modelHost: capturedHost });
  if (input.modelHost && input.modelHost !== options.modelHost)
    throw new Error("PID bind host differs from --model-host; refusing adoption");
  return options;
}

export function declaredPort(args) {
  const ports = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--port") ports.push(args[++index]);
    else if (args[index].startsWith("--port=")) ports.push(args[index].slice(7));
  }
  if (ports.length !== 1 || !/^\d+$/.test(ports[0] ?? ""))
    throw new Error("Running command must declare exactly one --port");
  return Number(ports[0]);
}

export async function runningLaunch(pid, options) {
  if (!Number.isSafeInteger(pid) || pid < 2) throw new Error("--pid must identify a running unprivileged process");
  const processDir = `/proc/${pid}`;
  if ((await stat(processDir)).uid !== process.getuid()) throw new Error("The process belongs to a different user");
  const executable = await realpath(join(processDir, "exe"));
  if (executable !== (await realpath(options.executable)))
    throw new Error("PID executable differs from --executable; refusing adoption");
  const command = (await readFile(join(processDir, "cmdline"))).toString().split("\0");
  if (command.at(-1) === "") command.pop();
  const args = command.slice(1);
  if (declaredPort(args) !== options.modelPort)
    throw new Error("PID port differs from --model-port; refusing adoption");
  const cwd = await realpath(join(processDir, "cwd"));
  return { ...newLaunchConfig(options, { command: executable, cwd, args }), args };
}

export async function adoptLlama(args = process.argv.slice(2)) {
  if (args.includes("--help")) {
    console.log(
      "Usage: bash scripts/adopt-qwen-systemd.sh --pid NUMBER --executable /path/to/llama-server --model-port NUMBER [--handover] [setup options]\nChecks that the PID belongs to you and its executable/port match. Captures exact argv in private JSON.\nDefault only prepares migration; --handover explicitly stops that PID and starts the inference user unit.\nExisting launch JSON must match the process; move it aside manually before adopting a different command.",
    );
    return;
  }
  if (process.platform !== "linux") throw new Error("Adoption requires Linux /proc and systemd user services");
  let pid;
  let handover = false;
  const setupArgs = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--pid") pid = Number(args[++index]);
    else if (args[index] === "--handover") handover = true;
    else setupArgs.push(args[index]);
  }
  const input = parseSetupArgs(setupArgs);
  if (!input.executable) throw new Error("Specify the exact expected --executable path");
  const options = setupOptions(input);
  const capturedLaunch = await runningLaunch(pid, options);
  // Fresh setup must target the address the adopted server actually binds.
  // Reuse setup validation so unsupported LAN/IPv6 hosts fail before any writes.
  const capturedOptions = adoptionOptions(input, capturedLaunch);
  options.modelHost = capturedOptions.modelHost;
  const existingConfig = await readJsonIfExists(options.configPath);
  const existingService = existingConfig?.services?.find((entry) => entry.id === "llama-cpp");
  if (existingService?.systemd?.unit) options.unit = validUnit(existingService.systemd.unit);
  const previousLaunchPath = existingService?.launcher?.configPath ?? options.launchPath;
  const previousLaunch = await readJsonIfExists(previousLaunchPath);
  if (
    previousLaunch &&
    (previousLaunch.executable !== capturedLaunch.executable ||
      JSON.stringify(previousLaunch.args) !== JSON.stringify(capturedLaunch.args))
  )
    throw new Error(
      "Existing launcher differs from the running process. Preserve or move it aside manually; no process was stopped.",
    );
  if (handover) {
    await run("systemctl", ["--user", "show-environment"]);
    const result = await run("systemctl", ["--user", "is-active", options.unit]).catch((error) => ({
      stdout: error.stdout,
    }));
    if (String(result.stdout).trim() === "active")
      throw new Error("Inference user unit is already active; refusing to stop a different process");
  }
  const result = await initializeSetup({ ...input, modelHost: options.modelHost, upgrade: true, capturedLaunch });
  await renderUnits(result.options, join(homedir(), ".config/systemd/user"), { replace: true, onlyLlama: true });
  await run("systemctl", ["--user", "daemon-reload"]);
  if (handover) {
    // Recheck after preparing files, immediately before signaling the exact PID.
    const verified = await runningLaunch(pid, options);
    if (JSON.stringify(verified.args) !== JSON.stringify(capturedLaunch.args))
      throw new Error("Process command changed during preparation; nothing was stopped");
    process.kill(pid, "SIGTERM");
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error.code === "ESRCH") break;
        throw error;
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    }
    try {
      process.kill(pid, 0);
      throw new Error("Process did not stop in 60 seconds; inference unit was not started");
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
    await run("systemctl", ["--user", "start", result.options.unit]);
  }
  console.log(
    handover
      ? `Handed PID ${pid} over to ${result.options.unit}`
      : `Prepared ${result.options.unit}; PID ${pid} is still running. Use --handover for an intentional handover.`,
  );
  console.log("Reload Orbit configuration when ready: systemctl --user restart orbit-backend.service");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  adoptLlama().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
