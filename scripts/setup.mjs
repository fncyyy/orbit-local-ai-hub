#!/usr/bin/env node
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { initializeSetup, renderUnits } from "./setup-config.mjs";

export const setupHelp = `Usage: node scripts/setup.mjs [options]
  --root PATH              Checkout directory (default: this checkout)
  --config PATH            Private Orbit JSON (default: <root>/orbit.config.json)
  --data-dir PATH          Private state/launcher directory (default: <root>/data)
  --model-dir PATH         Existing model directory; repeat for multiple roots
  --executable PATH        Absolute llama-server executable
  --working-directory PATH Absolute llama-server working directory
  --model PATH             Existing GGUF inside a model directory (optional)
  --model-host IP          llama-server bind address (default: 127.0.0.1)
  --model-port NUMBER      llama-server port (default: 8080)
  --ui-port NUMBER         UI port (default: 3000)
  --backend-port NUMBER    Backend port (default: 9472)
  --unit NAME.service      Managed inference user unit name
  --upgrade                Migrate legacy llama-cpp config; back up original
  --render-units PATH      Install user unit files into this directory
  --replace-units          Back up and replace differing existing units
  --strict-units           Fail if a differing existing unit was preserved
  --only-llama              Render only the inference unit
  --require-identity       Require Tailscale identity at the backend
  --help                   Show this help

Existing JSON and units are preserved by default. Nothing is started or restarted.
Options configure newly created files; edit existing private JSON to change settings.`;

export function parseSetupArgs(args, env = process.env) {
  const options = {
    ...(env.ORBIT_CONFIG ? { configPath: resolve(env.ORBIT_CONFIG) } : {}),
    ...(env.ORBIT_DATA_DIR ? { dataDir: resolve(env.ORBIT_DATA_DIR) } : {}),
    ...(env.ORBIT_STATE ? { statePath: resolve(env.ORBIT_STATE) } : {}),
    ...(env.ORBIT_NODE_PATH ? { nodePath: env.ORBIT_NODE_PATH } : {}),
    ...(env.ORBIT_UI_PORT ? { uiPort: env.ORBIT_UI_PORT } : {}),
    ...(env.ORBIT_PORT ? { backendPort: env.ORBIT_PORT } : {}),
  };
  const values = {
    "--root": "root",
    "--config": "configPath",
    "--data-dir": "dataDir",
    "--executable": "executable",
    "--working-directory": "workingDirectory",
    "--model": "model",
    "--model-host": "modelHost",
    "--model-port": "modelPort",
    "--ui-port": "uiPort",
    "--backend-port": "backendPort",
    "--unit": "unit",
    "--render-units": "unitDir",
  };
  const booleans = {
    "--upgrade": "upgrade",
    "--replace-units": "replaceUnits",
    "--strict-units": "strictUnits",
    "--only-llama": "onlyLlama",
    "--require-identity": "requireIdentity",
    "--help": "help",
  };
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag in booleans) {
      options[booleans[flag]] = true;
      continue;
    }
    if (!(flag in values) && flag !== "--model-dir") throw new Error(`Unknown setup option: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`${flag} requires a value`);
    if (flag === "--model-dir") (options.modelDirs ??= []).push(value);
    else options[values[flag]] = value;
  }
  return options;
}

export async function runSetup(args = process.argv.slice(2)) {
  const input = parseSetupArgs(args);
  if (input.help) {
    console.log(setupHelp);
    return;
  }
  const result = await initializeSetup(input);
  console.log(`${result.created ? "Created" : result.changed ? "Upgraded" : "Preserved"} ${result.options.configPath}`);
  if (result.launchCreated) console.log(`Created private launcher ${result.options.launchPath}`);
  if (input.unitDir) {
    const units = await renderUnits(
      result.options,
      input.unitDir === "default" ? join(homedir(), ".config/systemd/user") : input.unitDir,
      { replace: input.replaceUnits, onlyLlama: input.onlyLlama },
    );
    for (const unit of units) console.log(`${unit.status}: ${unit.target}`);
    if (input.strictUnits && units.some((unit) => unit.status === "preserved"))
      throw new Error(
        "Existing units differ and were preserved. Review them; use --replace-units to explicitly back up and replace them. No services were started.",
      );
  }
  console.log("No services started. Configure the executable and model before starting inference.");
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runSetup().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
