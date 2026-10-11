import { json, readJsonBody } from "../http-utils.mjs";
import { readFile } from "node:fs/promises";
import { gatewayPresetConfig } from "../gateway-launch.mjs";

export const createGatewayOverviewHandler =
  ({
    gatewayRegistry,
    inferenceLaunchState,
    runtimeSample,
    foregroundConfig,
    gpuScheduler,
    stackForConfig,
    launcherServices,
    inferenceGateway,
  }) =>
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
            modelPath:
              foreground?.modelPath ?? (runtime?.healthy ? runtime.model.path : (current?.value.modelPath ?? null)),
            context:
              foreground?.context ??
              (runtime?.healthy ? runtime.context.totalTokens : (current?.value.context ?? null)),
            serviceId: current?.service.id ?? null,
            reserved: true,
          },
          ...(await Promise.all(
            state.aliases.map(async (alias) =>
              alias.serviceId
                ? alias
                : { ...alias, serviceId: await stackForConfig((await gatewayRegistry.getAlias(alias.name))?.config) },
            ),
          )),
        ],
        stacks: launcherServices().map((service) => ({
          id: service.id,
          name: service.name,
          group: service.group ?? "Ungrouped",
        })),
        activeStackId: current?.service.id ?? null,
        ...inferenceGateway.status(),
      });
    }
    if (request.method === "POST" && url.pathname === "/api/gateway/clients")
      return json(response, 201, await gatewayRegistry.createClient(await readJsonBody(request)));
    const clientProfile = url.pathname.match(/^\/api\/gateway\/clients\/([^/]+)\/profile$/);
    if (request.method === "PATCH" && clientProfile) {
      const client = await gatewayRegistry.updateClientProfile(
        decodeURIComponent(clientProfile[1]),
        await readJsonBody(request),
      );
      if (!client) throw Object.assign(new Error("Unknown application key"), { status: 404 });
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
    checkService,
    store,
    checkLaunchPreflight,
  }) =>
  async (request, response, url) => {
    const revokeClient = url.pathname.match(/^\/api\/gateway\/clients\/([^/]+)\/revoke$/);
    if (request.method === "POST" && revokeClient) {
      if (!(await gatewayRegistry.revokeClient(decodeURIComponent(revokeClient[1]))))
        throw Object.assign(new Error("Unknown application key"), { status: 404 });
      return json(response, 200, { ok: true });
    }
    const gatewayAlias = url.pathname.match(/^\/api\/gateway\/aliases\/([^/]+)$/);
    if (["PUT", "DELETE"].includes(request.method) && gatewayAlias) {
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
        throw Object.assign(new Error("Wait for queued inference and model jobs before editing aliases"), {
          status: 409,
        });
      if (request.method === "DELETE") {
        if (!(await gatewayRegistry.removeAlias(name)))
          throw Object.assign(new Error("Unknown model alias"), { status: 404 });
        return json(response, 200, { ok: true });
      }
      const body = await readJsonBody(request);
      const { service, value } = await inferenceLaunchState();
      let next;
      if (body.source === "active") {
        const current = await checkService(service);
        const args = current.pid
          ? (await readFile(`/proc/${current.pid}/cmdline`, "utf8").catch(() => ""))
              .split("\0")
              .slice(1)
              .filter(Boolean)
          : [];
        if (!current.healthy || args.join("\0") !== value.args.join("\0"))
          throw Object.assign(new Error("Launch a healthy matching configuration from Inference before capturing it"), {
            status: 409,
          });
        next = structuredClone(value);
      } else if (body.source === "preset") {
        const preset = (await store.load()).presets.find((item) => item.id === body.presetId);
        if (!preset) throw Object.assign(new Error("Unknown saved preset"), { status: 404 });
        next = gatewayPresetConfig(preset, value, service.port ?? 1234);
      } else throw Object.assign(new Error("Choose an active configuration or a saved preset"), { status: 400 });
      const checks = await checkLaunchPreflight(next, service);
      if (!checks.ok)
        throw Object.assign(
          new Error(
            checks.checks
              .filter((item) => !item.ok)
              .map((item) => `${item.name}: ${item.detail}`)
              .join("\n"),
          ),
          { status: 400 },
        );
      return json(response, 200, await gatewayRegistry.saveAlias({ name, config: next, serviceId: service.id }));
    }
    return false;
  };
