import { httpError } from "../http-error.mjs";
import { json, readJsonBody } from "../http-utils.mjs";

export const createTuningHandler =
  ({ store, tuningRunner, launchJobs, inspectTuning, energyMeter }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/tuning/environment") {
      const { signature, baselineId, modelPath, power, cpu, cores, gpu, ramBytes, sizeBytes, trainedContext } = await inspectTuning();
      return json(response, 200, { signature, baselineId, modelPath, power, cpu, cores, gpu, ramBytes, sizeBytes, trainedContext });
    }
    if (request.method === "GET" && url.pathname === "/api/tuning")
      return json(response, 200, {
        jobs: (await store.load()).tuningJobs ?? [],
        active: tuningRunner.current(),
        price: energyMeter?.summary().price ?? null,
      });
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
      if (!result || result.status !== "completed") throw httpError(400, "Choose a successfully measured configuration");
      if (job.profile) {
        if (!job.restored || job.recommendedIndex !== index || index === 0)
          throw httpError(409, "Only a verified, restored recommendation can be applied");
        const current = await inspectTuning();
        if (current.baselineId !== job.machine.baselineId)
          throw httpError(409, "The model, hardware, server build or launch settings changed. Run optimization again.");
      }
      return json(response, 202, await launchJobs.start(result.config));
    }
    return false;
  };
