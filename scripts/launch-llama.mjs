#!/usr/bin/env node
import { readFile, access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { absolutePath, cleanText } from "./setup-config.mjs";
import { adaptLoadFlags, usesLegacyLoadFlags } from "../agent/launch-capabilities.mjs";

export async function validateLaunchConfig(config) {
  const executable = absolutePath(config.executable, "llama.cpp executable");
  const cwd = absolutePath(config.workingDirectory, "llama.cpp working directory");
  if (!Array.isArray(config.args) || config.args.length === 0)
    throw new Error("Launch config has no arguments; configure a model in Orbit first");
  for (const argument of config.args) cleanText(argument, "Launch argument");
  await access(executable, constants.X_OK);
  if (!(await stat(cwd)).isDirectory()) throw new Error("llama.cpp working directory does not exist");
  return { executable, cwd, args: adaptForExecutable(executable, cwd, config.args) };
}

// Saved configs may predate the executable they now run on (e.g. after a llama.cpp update).
function adaptForExecutable(executable, cwd, args) {
  if (!usesLegacyLoadFlags(args)) return args;
  const help = spawnSync(executable, ["--help"], { cwd, encoding: "utf8", timeout: 15000 });
  const adapted = adaptLoadFlags(args, `${help.stdout ?? ""}\n${help.stderr ?? ""}`);
  if (adapted !== args) console.error("Translated --mmap/--no-mmap to --load-mode for this llama.cpp build.");
  return adapted;
}

export async function launchFromConfig(pathname) {
  if (!pathname) throw new Error("Usage: node scripts/launch-llama.mjs /absolute/path/to/llama-launch.json");
  const config = JSON.parse(await readFile(absolutePath(pathname, "Launch config"), "utf8"));
  const { executable, cwd, args } = await validateLaunchConfig(config);
  // An argv array preserves spaces and empty arguments without shell evaluation.
  const child = spawn(executable, args, { cwd, stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 143);
  });
}

export async function printLaunchConfigNull(pathname) {
  if (!pathname) throw new Error("Specify an absolute launch config path");
  const config = JSON.parse(await readFile(absolutePath(pathname, "Launch config"), "utf8"));
  const { executable, cwd, args } = await validateLaunchConfig(config);
  // The shell consumes NUL-delimited strings as argv, then execs the model so
  // systemd's MainPID remains the actual llama-server (required by /proc checks).
  process.stdout.write([String(args.length), executable, cwd, ...args].join("\0") + "\0");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const action =
    process.argv[2] === "--print-null" ? printLaunchConfigNull(process.argv[3]) : launchFromConfig(process.argv[2]);
  action.catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
