import { basename, dirname, join, isAbsolute, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import { starterModels } from "./starter-models.mjs";
import { validateModelDirectories } from "./model-folders.mjs";
import { validateBackup } from "./config-backup.mjs";
import { httpError } from "./http-error.mjs";

const catalog = starterModels();
const invalid = () => {
  throw httpError(400, "Orbit could not read this installation manifest. Choose an original backup.");
};
// Only portable controls are restored automatically. No binaries, raw command
// lines, remote origins, environment variables or filesystem commands from a backup.
function portableOptions(source) {
  const keys = ["context", "gpuLayers", "threads", "batch", "microBatch", "parallel", "flashAttention", "memoryMap", "continuousBatching", "metrics"];
  const settings = Object.fromEntries(keys.filter((key) => source?.[key] !== undefined).map((key) => [key, source[key]]));
  const checked = validateBackup({
    format: "orbit-settings",
    version: 1,
    modelDirectories: [],
    recording: { telemetry: false, capturePrompts: false, captureBackend: false },
    benchmarkSuites: [],
    presets: [{ id: "launch", name: "Saved launch", modelPath: "/saved.gguf", settings }],
  });
  const result = checked.backup.presets[0].settings;
  delete result.extra;
  return result;
}

export function readManifest(raw) {
  if (!raw) return null;
  if (
    raw.schema !== 1 ||
    typeof raw.version !== "string" ||
    !/^b[1-9]\d{0,8}$/.test(raw.version) ||
    typeof raw.library !== "string" ||
    !isAbsolute(raw.library) ||
    raw.library.includes("\0") ||
    !Array.isArray(raw.catalog) ||
    raw.catalog.length > catalog.length ||
    raw.catalog.some((id) => !catalog.some((m) => m.id === id)) ||
    !Array.isArray(raw.files) ||
    raw.files.length > 5000
  )
    invalid();
  const files = raw.files.map((file) => {
    if (!file || typeof file !== "object") invalid();
    const { name, sizeBytes } = file;
    if (
      typeof name !== "string" ||
      name.length > 512 ||
      basename(name) !== name ||
      name.includes("\0") ||
      !name.toLowerCase().endsWith(".gguf") ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 1
    )
      invalid();
    return { name, sizeBytes };
  });
  const selected = raw.selected;
  if (selected !== null && (!Number.isInteger(selected) || !files[selected])) invalid();
  if (raw.activeId != null && !raw.catalog.includes(raw.activeId)) invalid();
  return {
    version: raw.version,
    library: raw.library,
    catalog: [...new Set(raw.catalog)],
    files,
    selected,
    activeId: raw.activeId ?? null,
    settings: portableOptions(raw.settings),
  };
}

export function createMigration({ directory, launchState, scanModels, begin, getConfig }) {
  const library = async () => realpath(join(directory, "models")).catch(() => resolve(directory, "models"));
  return {
    async export(result) {
      const current = await launchState().catch(() => null);
      if (!current?.service.localEngine || current.service.localEngine.source === "existing") return result;
      const root = await library();
      const { models } = await scanModels();
      const list = models.filter((m) => m.launchable !== false);
      const owned = new Set([...(current.service.localEngine.catalogIds ?? []), current.service.localEngine.modelId]);
      const known = catalog.filter((m) => owned.has(m.id) && list.some((f) => f.path === join(root, m.filename) && m.sizeBytes === f.sizeBytes));
      const activeId = known.find((m) => join(root, m.filename) === current.value.modelPath)?.id ?? null;
      const selected = list.findIndex((m) => m.path === current.value.modelPath);
      result.backup.installation = {
        schema: 1,
        version: current.service.localEngine.version,
        library: root,
        catalog: known.map((m) => m.id),
        activeId,
        files: list.map((m) => ({ name: m.filename, sizeBytes: m.sizeBytes })),
        selected: selected < 0 ? null : selected,
        settings: portableOptions(current.value),
      };
      if (current.value.extraArgs?.length || current.value.embeddings)
        result.warnings.push("Review custom launch flags, idle sleep and embedding mode separately after moving.");
      return result;
    },
    async plan(request, raw, backup, warnings) {
      const saved = readManifest(raw);
      const config = getConfig();
      const target = await library();
      const roots = new Set();
      for (const path of backup.modelDirectories) {
        if (saved && path === saved.library) {
          if (config.modelDirectories.includes(target)) roots.add(target);
          continue;
        }
        try {
          const [normalized] = await validateModelDirectories([path], { request, configured: config.modelDirectories });
          roots.add(normalized);
        } catch {
          warnings.push("Reconnect this folder in Settings — " + path);
        }
      }
      if (saved && (await realpath(target).catch(() => null))) roots.add(target);
      const managed = config.services.some((s) => s.localEngine);
      if (saved || managed) for (const path of config.modelDirectories) roots.add(path);
      if (roots.size > 30) throw httpError(400, "The combined library would exceed 30 folders. Remove unused locations before restoring.");
      backup.modelDirectories = [...roots];
      if (!saved) return null;
      const { models } = await scanModels(backup.modelDirectories);
      const found = saved.files.map((file) => {
        const matches = models.filter((m) => m.launchable !== false && m.filename === file.name && m.sizeBytes === file.sizeBytes);
        return matches.length === 1 ? matches[0].path : null;
      });
      const starters = catalog.filter((m) => saved.catalog.includes(m.id));
      for (const [index, file] of saved.files.entries()) {
        if (!found[index] && !starters.some((m) => m.filename === file.name && m.sizeBytes === file.sizeBytes))
          warnings.push("Import or reconnect " + file.name + " in Models.");
      }
      for (const preset of backup.presets) {
        const name = basename(preset.modelPath);
        const starter = starters.find((m) => m.filename === name && dirname(preset.modelPath) === saved.library);
        const mapped = saved.files.flatMap((f, i) => (f.name === name && found[i] ? [found[i]] : []));
        if (starter) preset.modelPath = join(target, name);
        else if (models.some((m) => m.path === preset.modelPath)) continue;
        else if (mapped.length === 1 && saved.files.filter((file) => file.name === name).length === 1) preset.modelPath = mapped[0];
        else warnings.push("Check the model for preset " + preset.name + ".");
      }
      const localModelPath = saved.selected !== null && !saved.activeId ? found[saved.selected] : null;
      const available = managed || (!config.inference?.chatUrl && !config.services.some((s) => s.id === "llama-cpp" || s.launcher));
      const modelId = saved.activeId ?? (!localModelPath ? starters[0]?.id : null);
      const canRebuild = !!(available && (modelId || localModelPath));
      if (!available) warnings.push("Your existing external engine will stay in place.");
      else if (!canRebuild) warnings.push("Import your model in Models to finish reconnecting this installation.");
      else if (!saved.activeId && !localModelPath) warnings.push("The active model is missing. Orbit will open the first available starter instead.");
      const downloadBytes = starters
        .filter((m) => !models.some((f) => f.path === join(target, m.filename) && f.sizeBytes === m.sizeBytes))
        .reduce((n, m) => n + m.sizeBytes, 0);
      return {
        summary: {
          version: saved.version,
          models: starters.map((m) => m.name),
          downloadBytes,
          canRebuild,
          selected: catalog.find((m) => m.id === modelId)?.name ?? (localModelPath ? basename(localModelPath) : null),
        },
        options: canRebuild
          ? {
              action: "install",
              modelId,
              localModelPath,
              additionalModelIds: saved.catalog.filter((id) => id !== modelId),
              version: saved.version,
              settings: saved.activeId || localModelPath ? saved.settings : undefined,
            }
          : null,
      };
    },
    async rebuild(plan, automatic) {
      if (!plan?.options) throw httpError(409, "This installation cannot be rebuilt from the selected backup.");
      return begin({ ...plan.options, ...(automatic ? { settings: undefined } : {}) });
    },
  };
}
