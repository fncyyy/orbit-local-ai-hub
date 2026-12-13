import { httpError } from "../http-error.mjs";
import { json, readJsonBody } from "../http-utils.mjs";
import { gatewayPresetConfig } from "../gateway-launch.mjs";
import { rebaseLaunchConfig } from "../inference-launch.mjs";

export const createGatewayOverviewHandler =
  ({ gatewayRegistry, inferenceLaunchState, runtimeSample, foregroundConfig, gpuScheduler, stackForConfig, launcherServices, inferenceGateway }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/gateway") {
      const state = await gatewayRegistry.publicState();
      const current = await inferenceLaunchState().catch(() => null);
      const runtime = await runtimeSample().catch(() => null);
      const foreground = foregroundConfig();
      return json(response, 200, {
        ...state,
        scheduler: gpuScheduler.status(),
        limits: { maxQueued: 16, queueTimeoutSeconds: 120, requestTimeoutSeconds: 600 },
        aliases: [
          {
            name: "current",
            modelPath: foreground?.modelPath ?? (runtime?.healthy ? runtime.model.path : (current?.value.modelPath ?? null)),
            context: foreground?.context ?? (runtime?.healthy ? runtime.context.totalTokens : (current?.value.context ?? null)),
            serviceId: current?.service.id ?? null,
            reserved: true,
          },
          ...(await Promise.all(
            state.aliases.map(async (alias) =>
              alias.serviceId ? alias : { ...alias, serviceId: await stackForConfig((await gatewayRegistry.getAlias(alias.name))?.config) },
            ),
          )),
        ],
        stacks: launcherServices().map((service) => ({ id: service.id, name: service.name, group: service.group ?? "Ungrouped" })),
        activeStackId: current?.service.id ?? null,
        ...inferenceGateway.status(),
      });
    }
    if (request.method === "POST" && url.pathname === "/api/gateway/clients")
      return json(response, 201, await gatewayRegistry.createClient(await readJsonBody(request)));
    const clientProfile = url.pathname.match(/^\/api\/gateway\/clients\/([^/]+)\/profile$/);
    if (request.method === "PATCH" && clientProfile) {
      const client = await gatewayRegistry.updateClientProfile(decodeURIComponent(clientProfile[1]), await readJsonBody(request));
      if (!client) throw httpError(404, "Unknown application key");
      return json(response, 200, { client });
    }
    return false;
  };

export const createGatewayAliasesHandler =
  ({
    gatewayRegistry,
    inferenceGateway,
    getLaunchPending,
    launchJobs,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    inferenceLaunchState,
    runsLaunch,
    store,
    checkLaunchPreflight,
    isInferenceId,
  }) =>
  async (request, response, url) => {
    const revokeClient = url.pathname.match(/^\/api\/gateway\/clients\/([^/]+)\/revoke$/);
    if (request.method === "POST" && revokeClient) {
      if (!(await gatewayRegistry.revokeClient(decodeURIComponent(revokeClient[1])))) throw httpError(404, "Unknown application key");
      return json(response, 200, { ok: true });
    }
    const gatewayAlias = url.pathname.match(/^\/api\/gateway\/aliases\/([^/]+)$/);
    if (["PUT", "PATCH", "DELETE"].includes(request.method) && gatewayAlias) {
      const name = decodeURIComponent(gatewayAlias[1]);
      if (
        inferenceGateway.busy() ||
        inferenceGateway.status().queued.length ||
        getLaunchPending() ||
        launchJobs.current() ||
        benchmarkRunner.current() ||
        tuningRunner.current() ||
        shootoutRunner.current() ||
        judgeRunner.current()
      )
        throw httpError(409, "Wait for queued inference and model jobs before editing aliases");
      if (request.method === "DELETE") {
        if (!(await gatewayRegistry.removeAlias(name))) throw httpError(404, "Unknown model alias");
        return json(response, 200, { ok: true });
      }
      const body = await readJsonBody(request);
      if (body.serviceId !== undefined && (typeof body.serviceId !== "string" || !isInferenceId(body.serviceId)))
        throw httpError(400, "Choose a stack with managed launch settings");
      // The alias runs on the stack chosen here, never on whichever stack happens to be active.
      const { service, value } = await inferenceLaunchState(body.serviceId ?? null);
      const preflight = async (next) => {
        const checks = await checkLaunchPreflight(next, service);
        if (!checks.ok)
          throw httpError(
            400,
            checks.checks
              .filter((item) => !item.ok)
              .map((item) => `${item.name}: ${item.detail}`)
              .join("\n"),
          );
      };
      if (request.method === "PATCH") {
        const saved = await gatewayRegistry.getAlias(name);
        if (!saved) throw httpError(404, "Unknown model alias");
        if (body.serviceId === undefined) throw httpError(400, "Choose a stack");
        const next = rebaseLaunchConfig(saved.config, value, service.port ?? 1234);
        await preflight(next);
        return json(response, 200, await gatewayRegistry.saveAlias({ name, config: next, serviceId: service.id }));
      }
      let next;
      if (body.source === "active") {
        if (!(await runsLaunch(service, value))) throw httpError(409, "Launch a healthy matching configuration from Inference before capturing it");
        next = structuredClone(value);
      } else if (body.source === "preset") {
        const preset = (await store.load()).presets.find((item) => item.id === body.presetId);
        if (!preset) throw httpError(404, "Unknown saved preset");
        next = gatewayPresetConfig(preset, value, service.port ?? 1234);
      } else throw httpError(400, "Choose an active configuration or a saved preset");
      await preflight(next);
      return json(response, 200, await gatewayRegistry.saveAlias({ name, config: next, serviceId: service.id }));
    }
    return false;
  };
