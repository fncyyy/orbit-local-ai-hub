import { json, readJsonBody } from "../http-utils.mjs";

export const createTuningHandler =
  ({ store, tuningRunner, launchJobs }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/tuning")
      return json(response, 200, { jobs: (await store.load()).tuningJobs ?? [], active: tuningRunner.current() });
    if (request.method === "POST" && url.pathname === "/api/tuning")
      return json(response, 202, await tuningRunner.start(await readJsonBody(request)));
    const tuningAction = url.pathname.match(/^\/api\/tuning\/([^/]+)\/(cancel|apply)$/);
    if (request.method === "POST" && tuningAction) {
      const id = decodeURIComponent(tuningAction[1]);
      if (tuningAction[2] === "cancel") {
        tuningRunner.cancel(id);
        return json(response, 200, { ok: true });
      }
      const { index } = await readJsonBody(request);
      const job = (await store.load()).tuningJobs?.find((item) => item.id === id);
      const result = Number.isInteger(index) ? job?.results.find((item) => item.index === index) : null;
      if (!result || result.status !== "completed")
        throw Object.assign(new Error("Choose a successfully measured configuration"), { status: 400 });
      return json(response, 202, await launchJobs.start(result.config));
    }
    return false;
  };
