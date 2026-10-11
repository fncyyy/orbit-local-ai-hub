import { json, readJsonBody } from "../http-utils.mjs";

export const createJudgeHandler =
  ({ judgeRunner, describeJudge, gatewayRegistry }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/judge")
      return json(response, 200, await judgeRunner.state());
    if (request.method === "GET" && url.pathname === "/api/judge/options") {
      const alias = url.searchParams.get("alias") ?? "current";
      const { baseline, config: judgeConfig, ...description } = await describeJudge(alias);
      void baseline;
      void judgeConfig;
      const gateway = await gatewayRegistry.publicState();
      return json(response, 200, {
        ...description,
        aliases: gateway.aliases.map(({ name, modelPath }) => ({ name, modelPath })),
      });
    }
    if (request.method === "POST" && url.pathname === "/api/judge/start")
      return json(response, 202, await judgeRunner.start(await readJsonBody(request)));
    const judgeMatch = url.pathname.match(/^\/api\/judge\/([^/]+)(?:\/(cancel))?$/);
    if (judgeMatch && request.method === "GET" && !judgeMatch[2])
      return json(response, 200, await judgeRunner.get(decodeURIComponent(judgeMatch[1])));
    if (judgeMatch && request.method === "POST" && judgeMatch[2] === "cancel")
      return json(response, 200, judgeRunner.cancel(decodeURIComponent(judgeMatch[1])));
    return false;
  };
