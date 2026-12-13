import { json, readJsonBody } from "../http-utils.mjs";

export const createModelsHandler =
  ({ store, getConfig, modelDownloads, scanModels }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/downloads")
      return json(response, 200, { jobs: (await store.load()).downloadJobs ?? [], roots: getConfig().modelDirectories });
    if (request.method === "POST" && url.pathname === "/api/downloads")
      return json(response, 202, await modelDownloads.add(await readJsonBody(request)));
    const downloadAction = url.pathname.match(/^\/api\/downloads\/([^/]+)\/(cancel|resume|dismiss|discard)$/);
    if (request.method === "POST" && downloadAction) {
      await modelDownloads[downloadAction[2]](decodeURIComponent(downloadAction[1]));
      return json(response, 200, { ok: true });
    }
    if (request.method === "GET" && url.pathname === "/api/models") return json(response, 200, await scanModels());
    return false;
  };
