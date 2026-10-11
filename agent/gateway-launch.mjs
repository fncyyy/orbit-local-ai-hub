// Host integration is injected so switching guarantees can be tested without
// restarting a user's real model. Callers must hold the gateway inference lease.
import { launchCapabilities, stripCapabilityArguments } from "./launch-capabilities.mjs";
import { createLlamaLaunchConfig, parseLaunchArguments } from "./inference-launch.mjs";

export function gatewayPresetConfig(preset, current, port) {
  const inherited = launchCapabilities({ args: [...(current.args ?? []), ...(current.extraArgs ?? [])] });
  const settings = {
    ...current,
    parallel: current.parallel ?? inherited.slots,
    embeddings: current.embeddings ?? inherited.embeddings,
    extraArgs: stripCapabilityArguments(current.extraArgs),
    ...preset.settings,
    modelPath: preset.modelPath,
  };
  if (typeof preset.settings.extra === "string" && !Array.isArray(preset.settings.extraArgs)) delete settings.extraArgs;
  else if (!Array.isArray(preset.settings.extraArgs) && preset.modelPath !== current.modelPath) {
    // Library-created presets can omit extras. Never inherit another model's
    // projector, draft model, or hard-coded runtime identity in that case.
    const modelSpecific = new Set(["--mmproj", "--spec-draft-model", "--model-draft", "-md", "--alias"]);
    settings.extraArgs = stripCapabilityArguments(current.extraArgs).filter(
      (argument, index, all) => !modelSpecific.has(argument.split("=", 1)[0]) && !modelSpecific.has(all[index - 1]),
    );
  }
  const extras = settings.extraArgs ?? parseLaunchArguments(settings.extra);
  const legacy = launchCapabilities({ args: extras });
  if (preset.settings.parallel === undefined && extras.some((arg) => /^(?:--parallel|-np)(?:=|$)/.test(arg)))
    settings.parallel = legacy.slots;
  if (preset.settings.embeddings === undefined && extras.some((arg) => /^--embeddings?(?:=|$)/.test(arg)))
    settings.embeddings = legacy.embeddings;
  settings.extraArgs = stripCapabilityArguments(extras, {
    parallel: preset.settings.parallel === undefined,
    embeddings: preset.settings.embeddings === undefined,
  });
  return createLlamaLaunchConfig(settings, current, port);
}

export function createGatewayModelLoader({
  getLaunchState,
  getAlias,
  inspectRuntime,
  matchesRunningConfig,
  validateConfig,
  waitForIdle,
  launchConfig,
  waitModelIdentity,
  desiredConfig = () => null,
  mapConfig = (value) => value,
  activate = async () => undefined,
  notify = () => {},
}) {
  const identity = (config, service) =>
    JSON.stringify([service?.id ?? null, config.executable, config.workingDirectory, config.modelPath, config.args]);
  const preparedConfig = (runtime, config, service, loadMs = 0) => ({
    modelPath: runtime.model.path,
    upstreamModel: runtime.model.alias,
    loadMs,
    ...launchCapabilities(config),
    configKey: identity(config, service),
  });
  const loader = async ({ alias, signal, body }) => {
    signal.throwIfAborted();
    const state = await getLaunchState();
    const pinned = await desiredConfig({ alias, body }, state);
    let runtime = await inspectRuntime();
    if (alias === "current" && runtime.healthy && !pinned) {
      // Only trust slots/features when the saved arguments match the process.
      const verified =
        runtime.model.path === state.value.modelPath && (await matchesRunningConfig(state.service, state.value));
      return verified
        ? preparedConfig(runtime, state.value, state.service)
        : { modelPath: runtime.model.path, upstreamModel: runtime.model.alias, loadMs: 0, slots: 1, embeddings: false };
    }
    const saved = pinned ? { config: pinned } : alias === "current" ? { config: state.value } : await getAlias(alias);
    if (!saved) throw Object.assign(new Error("Unknown model alias"), { status: 404, code: "model_not_found" });
    const desired = mapConfig(saved.config);
    // An alias captured on another stack loads that stack; it never rewrites the active stack's launch file.
    const crossing = Boolean(!pinned && saved.serviceId && saved.serviceId !== state.service.id);
    const target = crossing ? await getLaunchState(saved.serviceId) : state;
    if (crossing) {
      if (await matchesRunningConfig(target.service, desired)) {
        await activate(target.service.id);
        runtime = await inspectRuntime();
        if (runtime.healthy && runtime.model.path === desired.modelPath)
          return preparedConfig(runtime, desired, target.service);
      }
    } else if (
      runtime.healthy &&
      runtime.model.path === desired.modelPath &&
      (await matchesRunningConfig(state.service, desired))
    ) {
      return preparedConfig(runtime, desired, target.service);
    }
    try {
      await validateConfig(desired, target);
    } catch (error) {
      try {
        notify({ type: "modelSwitchFailure", key: target.service.id, status: "failed" });
      } catch {
        /* Preserve preflight failure. */
      }
      throw error;
    }
    signal.throwIfAborted();
    // Wait for the stack that is serving now, not the one about to start.
    await waitForIdle(state.service, signal);
    signal.throwIfAborted();
    if (!crossing) {
      // Recheck after waiting: a process might have finished loading on its own.
      runtime = await inspectRuntime();
      if (
        runtime.healthy &&
        runtime.model.path === desired.modelPath &&
        (await matchesRunningConfig(state.service, desired))
      ) {
        return preparedConfig(runtime, desired, target.service);
      }
    }
    const started = performance.now();
    // Do not abandon a partially applied systemd/config transition on abort.
    // launchConfig must finish health verification or rollback before settling.
    await launchConfig(desired, target, state);
    runtime = await waitModelIdentity(desired.modelPath);
    signal.throwIfAborted();
    return preparedConfig(runtime, desired, target.service, Math.round(performance.now() - started));
  };
  loader.canShare = async ({ alias, body }, prepared) => {
    if (!prepared.configKey) return false;
    const state = await getLaunchState();
    const pinned = await desiredConfig({ alias, body }, state);
    const saved = pinned ? { config: pinned } : alias === "current" ? { config: state.value } : await getAlias(alias);
    if (!saved) return false;
    return identity(mapConfig(saved.config), { id: saved.serviceId ?? state.service.id }) === prepared.configKey;
  };
  return loader;
}

export function createGatewayLaunchTransition({
  inspectBaseline,
  writeConfig,
  restart,
  stop,
  verify,
  remember,
  notify = () => {},
}) {
  return async (next, state) => {
    const before = await inspectBaseline(state);
    if (before.healthy && !before.matches)
      throw Object.assign(
        new Error("The running model differs from the saved launch; relaunch it in Inference before switching aliases"),
        { status: 409, code: "model_baseline_unverified" },
      );
    await writeConfig(state.pathname, next);
    try {
      await restart(state.service);
      await verify(state.service, next.modelPath);
      await remember(next);
    } catch {
      try {
        await writeConfig(state.pathname, state.value);
        if (before.healthy) {
          await restart(state.service);
          await verify(state.service, state.value.modelPath);
        } else await stop(state.service);
      } catch {
        try {
          notify({ type: "modelSwitchFailure", key: state.service.id, status: "restore_failed" });
        } catch {
          /* Preserve rollback failure. */
        }
        throw Object.assign(new Error("Alias launch and rollback failed; inspect Inference logs"), {
          status: 502,
          code: "model_rollback_failed",
        });
      }
      try {
        notify({ type: "modelSwitchFailure", key: state.service.id, status: "rolled_back" });
      } catch {
        /* Preserve switch failure. */
      }
      throw Object.assign(
        new Error(
          before.healthy
            ? "Alias failed to load; the previous model configuration was restored"
            : "Alias failed to load; the saved configuration was restored and the service was left stopped",
        ),
        { status: 502, code: "model_load_failed" },
      );
    }
  };
}
