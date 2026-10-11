import { json, readJsonBody } from "../http-utils.mjs";
import { withIdlePolicy } from "../idle-policy.mjs";

export const createChecksHandler =
  ({
    inferenceChecks,
    inferenceLaunchState,
    foregroundConfig,
    gatewayRegistry,
    launchFingerprint,
    getConfig,
    judgeRunner,
  }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/checks") {
      const state = await inferenceChecks.state();
      const alias = url.searchParams.get("alias") ?? "current";
      const launch = await inferenceLaunchState().catch(() => null);
      const desired =
        alias === "current" ? (foregroundConfig() ?? launch?.value) : (await gatewayRegistry.getAlias(alias))?.config;
      return json(response, 200, {
        ...state,
        currentConfigFingerprint: desired
          ? launchFingerprint(withIdlePolicy(desired, getConfig().inference?.idleSeconds))
          : null,
      });
    }
    if (request.method === "POST" && url.pathname === "/api/checks/packs")
      return json(response, 201, await inferenceChecks.savePack(await readJsonBody(request)));
    const checkPack = url.pathname.match(/^\/api\/checks\/packs\/([^/]+)$/);
    if (checkPack) {
      const id = decodeURIComponent(checkPack[1]);
      if (request.method === "GET") return json(response, 200, await inferenceChecks.getPack(id));
      if (request.method === "PUT")
        return json(response, 200, await inferenceChecks.savePack(await readJsonBody(request), id));
      if (request.method === "DELETE") {
        await inferenceChecks.deletePack(id);
        return json(response, 200, { ok: true });
      }
    }
    if (request.method === "POST" && url.pathname === "/api/checks/start") {
      if (judgeRunner.current())
        throw Object.assign(new Error("Wait for judging to restore its model"), { status: 409 });
      return json(response, 202, await inferenceChecks.start(await readJsonBody(request)));
    }
    const checkRun = url.pathname.match(/^\/api\/checks\/runs\/([^/]+)(?:\/(cancel))?$/);
    if (checkRun && request.method === "GET" && !checkRun[2])
      return json(response, 200, await inferenceChecks.getRun(decodeURIComponent(checkRun[1])));
    if (checkRun && request.method === "POST" && checkRun[2])
      return json(response, 200, inferenceChecks.cancel(decodeURIComponent(checkRun[1])));
    return false;
  };
