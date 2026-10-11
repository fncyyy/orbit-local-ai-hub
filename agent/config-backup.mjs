import { isAbsolute } from "node:path";
import { isIP } from "node:net";
import { parseLaunchArguments, quoteLaunchArgument } from "./inference-launch.mjs";

const settingsKeys = [
  "preset",
  "context",
  "gpuLayers",
  "threads",
  "batch",
  "microBatch",
  "host",
  "flashAttention",
  "memoryMap",
  "continuousBatching",
  "metrics",
];
const settingRanges = {
  context: [512, 1048576],
  gpuLayers: [-1, 999],
  threads: [1, 256],
  batch: [32, 8192],
  microBatch: [1, 8192],
};
const safeExtraFlags = new Set([
  "--cache-type-k",
  "--cache-type-v",
  "-ctk",
  "-ctv",
  "--mmproj",
  "--spec-draft-model",
  "--spec-draft-ngl",
  "--spec-type",
  "--spec-draft-n-max",
  "--spec-draft-p-min",
  "--jinja",
  "-np",
  "--parallel",
  "--kv-unified",
  "--temp",
  "--top-p",
  "--top-k",
  "--min-p",
  "--reasoning",
  "--reasoning-format",
  "--reasoning-effort",
  "--reasoning-preserve",
  "--split-mode",
]);
const fail = (message) => {
  throw Object.assign(new Error(message), { status: 400 });
};
function text(value, name, max = 4000) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    fail(`${name} must be nonempty text of at most ${max} characters`);
  return value;
}
function list(value, name, max) {
  if (!Array.isArray(value) || value.length > max) fail(`${name} must be a list of at most ${max} items`);
  return value;
}
function extra(value, warnings) {
  const args = parseLaunchArguments(value ?? "");
  const kept = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].split("=", 1)[0];
    if (!safeExtraFlags.has(flag)) {
      warnings.add(
        "Credential-bearing and unrecognized additional arguments are omitted. Review launch presets after restoring.",
      );
      if (!args[i].includes("=") && args[i + 1] && !/^--?[a-zA-Z]/.test(args[i + 1])) i++;
      continue;
    }
    kept.push(args[i]);
    if (!args[i].includes("=") && args[i + 1] && !/^--?[a-zA-Z]/.test(args[i + 1])) kept.push(args[++i]);
  }
  return kept.map(quoteLaunchArgument).join(" ");
}

export function validateBackup(input) {
  if (!input || input.format !== "orbit-settings" || input.version !== 1)
    fail("This is not an Orbit settings backup (version 1)");
  const warnings = new Set();
  const directories = list(input.modelDirectories, "Model directories", 100).map((path) => {
    text(path, "Model directory");
    if (!isAbsolute(path) || path.includes("\0")) fail("Model directories must be absolute paths");
    return path;
  });
  const recording = {};
  for (const key of ["telemetry", "capturePrompts", "captureBackend"]) {
    if (typeof input.recording?.[key] !== "boolean") fail(`Recording option ${key} must be a boolean`);
    recording[key] = input.recording[key];
  }
  const presets = list(input.presets, "Presets", 500).map((preset) => {
    if (!preset || typeof preset !== "object" || Array.isArray(preset)) fail("Each preset must be an object");
    if (preset.settings != null && (typeof preset.settings !== "object" || Array.isArray(preset.settings)))
      fail("Preset settings must be an object");
    const settings = {};
    for (const key of settingsKeys)
      if (preset.settings?.[key] !== undefined) {
        const value = preset.settings[key];
        if (settingRanges[key]) {
          const [min, max] = settingRanges[key];
          if (!Number.isInteger(value) || value < min || value > max)
            fail(`Preset ${key} must be an integer between ${min} and ${max}`);
        } else if (key === "preset") text(value, "Preset label", 120);
        else if (key === "host") {
          if (typeof value !== "string" || !isIP(value)) fail("Preset host must be an IP address");
        } else if (typeof value !== "boolean") fail(`Preset ${key} must be a boolean`);
        settings[key] = value;
      }
    if (settings.batch != null && settings.microBatch > settings.batch) fail("Preset microBatch cannot exceed batch");
    if (
      preset.settings?.extra != null &&
      (typeof preset.settings.extra !== "string" || preset.settings.extra.length > 16000)
    )
      fail("Preset extra must be text of at most 16000 characters");
    settings.extra = extra(preset.settings?.extra, warnings);
    if (
      !isAbsolute(text(preset.modelPath, "Preset model path")) ||
      preset.modelPath.includes("\0") ||
      !preset.modelPath.toLowerCase().endsWith(".gguf")
    )
      fail("Preset model path must be an absolute GGUF path");
    return {
      id: text(preset.id, "Preset id", 100),
      name: text(preset.name, "Preset name", 120),
      modelPath: text(preset.modelPath, "Preset model path"),
      settings,
      ...(typeof preset.createdAt === "string" ? { createdAt: preset.createdAt } : {}),
    };
  });
  const benchmarkSuites = list(input.benchmarkSuites, "Suites", 200).map((suite) => {
    const tests = list(suite.tests, "Suite tests", 50).map((test) => {
      const scoring = test.scoring == null ? undefined : JSON.parse(JSON.stringify(test.scoring));
      if (scoring && (typeof scoring !== "object" || Array.isArray(scoring))) fail("Scoring must be an object");
      return {
        id: text(test.id, "Test id", 100),
        category: text(test.category, "Category", 80),
        prompt: text(test.prompt, "Prompt", 100000),
        ...(scoring ? { scoring } : {}),
        ...(typeof test.sourceId === "string" ? { sourceId: test.sourceId } : {}),
        ...(test.maxTokens != null
          ? { maxTokens: Math.min(8192, Math.max(4096, Number(test.maxTokens) || 4096)) }
          : {}),
      };
    });
    if (!tests.length) fail("Each suite needs at least one test");
    const source = {};
    for (const key of ["name", "url", "dataset", "split", "snapshot", "license"])
      if (typeof suite.source?.[key] === "string") source[key] = suite.source[key];
    return {
      id: text(suite.id, "Suite id", 100),
      name: text(suite.name, "Suite name", 160),
      description: typeof suite.description === "string" ? suite.description.slice(0, 2000) : "",
      builtIn: suite.builtIn === true,
      tests,
      source,
      ...(suite.generation
        ? {
            generation: {
              maxTokens: Math.min(8192, Math.max(4096, Number(suite.generation.maxTokens) || 4096)),
              reasoning: suite.generation.reasoning === "off" ? "off" : "on",
            },
          }
        : {}),
    };
  });
  for (const [name, items] of [
    ["Presets", presets],
    ["Suites", benchmarkSuites],
  ])
    if (new Set(items.map((item) => item.id)).size !== items.length) fail(`${name} contain duplicate ids`);
  return {
    backup: {
      format: "orbit-settings",
      version: 1,
      modelDirectories: [...new Set(directories)],
      recording,
      presets,
      benchmarkSuites,
    },
    warnings: [...warnings],
  };
}

export function exportBackup(config, state) {
  // Allow-list only. notifications-private.json and gateway-private.json are
  // separate registries and must never be merged into settings exports.
  return validateBackup({
    format: "orbit-settings",
    version: 1,
    modelDirectories: config.modelDirectories,
    recording: {
      telemetry: config.recording?.telemetry !== false,
      capturePrompts: config.recording?.capturePrompts !== false,
      captureBackend: config.recording?.captureBackend !== false,
    },
    presets: state.presets,
    benchmarkSuites: state.benchmarkSuites,
  });
}

export function backupPreview(backup, config, state) {
  return {
    directories: { before: config.modelDirectories, after: backup.modelDirectories },
    presets: { before: state.presets.length, after: backup.presets.length },
    suites: { before: state.benchmarkSuites.length, after: backup.benchmarkSuites.length },
    recording: { before: config.recording, after: backup.recording },
    note: "Replaces these settings, presets, and suites. Existing run history and model files are kept. Does not restart inference.",
  };
}
