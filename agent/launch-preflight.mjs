import { access, open, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { createServer } from "node:net";
import { readGgufMetadata } from "./gguf-metadata.mjs";
import { memoryWarnings } from "../app/memory-plan.mjs";

export function inspectLaunchFlags(args, help) {
  const aliases = new Map();
  for (const line of help.split("\n")) {
    if (!/^\s*-/.test(line)) continue;
    const declaration = line.trim().match(/^--?[a-zA-Z][\w-]*(?:,\s*--?[a-zA-Z][\w-]*)*/)?.[0] ?? "";
    const flags = declaration.match(/--?[a-zA-Z][\w-]*/g) ?? [];
    for (const flag of flags) aliases.set(flag, flags[0]);
  }
  const seen = new Set();
  const errors = [];
  for (const argument of args) {
    if (!/^--?[a-zA-Z]/.test(argument)) continue;
    const flag = argument.split("=", 1)[0];
    const canonical = aliases.get(flag);
    if (!canonical)
      errors.push(`${flag} is not advertised by this llama.cpp executable. Remove it or update llama.cpp.`);
    else if (seen.has(canonical))
      errors.push(`${flag} repeats an option already supplied (possibly through an alias). Keep only one value.`);
    else seen.add(canonical);
  }
  return errors;
}

async function readableGguf(pathname) {
  await access(pathname, constants.R_OK);
  const file = await open(pathname, "r");
  try {
    const header = Buffer.alloc(4);
    await file.read(header, 0, 4, 0);
    if (header.toString() !== "GGUF") throw new Error("file does not have a GGUF header");
  } finally {
    await file.close();
  }
}

export function probeLaunchPort(host, port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen({ host, port, exclusive: true }, () => server.close((error) => (error ? reject(error) : resolve())));
  });
}

export async function launchPreflight(
  config,
  { run, requireModel, port, ownedPort = async () => false, gpuMemory = async () => null },
) {
  const checks = [];
  const check = async (name, action) => {
    try {
      const detail = await action();
      checks.push({ name, ok: true, detail: detail || "Passed" });
    } catch (error) {
      checks.push({ name, ok: false, detail: error.message });
    }
  };
  await check("Model file", async () => {
    await requireModel(config.modelPath);
    await readableGguf(config.modelPath);
    return "Readable GGUF in your model library";
  });
  await check("Projector and draft models", async () => {
    for (let index = 0; index < config.extraArgs.length; index++) {
      const [flag, inline] = config.extraArgs[index].split(/=(.*)/s);
      if (!["--mmproj", "--spec-draft-model", "--model-draft", "-md"].includes(flag)) continue;
      const pathname = inline ?? config.extraArgs[++index];
      if (!pathname || pathname.startsWith("-")) throw new Error(`${flag} needs a GGUF path`);
      await requireModel(pathname, flag);
      await readableGguf(pathname);
    }
    return "All referenced auxiliary files checked";
  });
  await check("Executable and arguments", async () => {
    await access(config.executable, constants.X_OK);
    if (!(await stat(config.workingDirectory)).isDirectory()) throw new Error("Working directory is not a directory");
    const result = await run(config.executable, ["--help"], { cwd: config.workingDirectory, timeoutMs: 15000 });
    const errors = inspectLaunchFlags(config.args, `${result.stdout}\n${result.stderr}`);
    if (errors.length) throw new Error(errors.join("\n"));
    return "Flags supported by the installed executable; no duplicates";
  });
  await check("Bind address and port", async () => {
    try {
      await probeLaunchPort(config.host, port);
      return `${config.host}:${port} is available`;
    } catch (error) {
      if (error.code === "EADDRINUSE" && (await ownedPort(port)))
        return "Port belongs to the managed model; restart will release it";
      if (error.code === "EADDRINUSE")
        throw new Error(
          `Port ${port} is occupied by another or unverified process. Stop that process or change the service port.`,
        );
      throw new Error(`Cannot bind ${config.host}:${port}: ${error.message}`);
    }
  });
  // Advisory only. Unreadable metadata/telemetry must never veto a launch.
  let warnings = [];
  if (checks.find((item) => item.name === "Model file")?.ok) {
    try {
      const [{ metadata }, info, gpuTotalBytes] = await Promise.all([
        readGgufMetadata(config.modelPath),
        stat(config.modelPath),
        gpuMemory().catch(() => null),
      ]);
      warnings = memoryWarnings({ metadata, sizeBytes: info.size, gpuTotalBytes, config });
    } catch {
      /* File disappeared or estimate unavailable. */
    }
  }
  return { ok: checks.every((item) => item.ok), checkedAt: new Date().toISOString(), checks, warnings };
}
