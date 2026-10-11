import { json, readJsonBody } from "../http-utils.mjs";

export const createServicesListHandler =
  ({ serviceSample }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/services")
      return json(response, 200, { services: await serviceSample(), sampledAt: new Date().toISOString() });
    return false;
  };

export const createServiceHandler =
  ({ createService }) =>
  async (request, response, url) => {
    if (request.method === "POST" && url.pathname === "/api/services")
      return json(response, 201, await createService(await readJsonBody(request)));
    return false;
  };

export const createServiceActionHandler =
  ({
    removeService,
    serviceLogs,
    isInferenceId,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    inferenceGateway,
    getLaunchPending,
    launchJobs,
    selectInferenceService,
    inferenceLaunchState,
    checkService,
    setLaunchPending,
    serviceAction,
  }) =>
  async (request, response, url) => {
    const serviceMatch = url.pathname.match(/^\/api\/services\/([^/]+)(?:\/(start|stop|restart|logs))?$/);
    if (serviceMatch) {
      const id = decodeURIComponent(serviceMatch[1]);
      const action = serviceMatch[2];
      if (request.method === "DELETE" && !action) return json(response, 200, await removeService(id));
      if (request.method === "GET" && action === "logs")
        return json(response, 200, { id, logs: await serviceLogs(id) });
      if (request.method === "POST" && action) {
        // Stop is the kill switch: it must work while a request loops or a job is mid-run, so it cancels
        // Orbit's own jobs (they would otherwise relaunch the server) and lets systemd SIGKILL the process.
        if (isInferenceId(id) && action === "stop") {
          for (const [runner, cancel] of [
            [benchmarkRunner, benchmarkRunner.cancel],
            [tuningRunner, tuningRunner.cancel],
            [shootoutRunner, shootoutRunner.cancel],
            [judgeRunner, judgeRunner.cancel],
          ]) {
            const running = runner.current();
            if (running) cancel.call(runner, typeof running === "object" ? running.id : running);
          }
        } else if (
          isInferenceId(id) &&
          (inferenceGateway.busy() ||
            getLaunchPending() ||
            launchJobs.current() ||
            benchmarkRunner.current() ||
            tuningRunner.current() ||
            shootoutRunner.current() ||
            judgeRunner.current())
        )
          throw Object.assign(new Error("Wait for active inference work to finish"), { status: 409 });
        if (isInferenceId(id) && ["start", "restart"].includes(action)) {
          await selectInferenceService(id);
          const { value, service } = await inferenceLaunchState();
          await launchJobs.start(value);
          return json(response, 202, {
            ...(await checkService(service)),
            detail: "Launch started. Follow health verification and logs in Inference.",
          });
        }
        if (isInferenceId(id)) {
          setLaunchPending(true);
          try {
            return json(response, 200, await serviceAction(id, action));
          } finally {
            setLaunchPending(false);
          }
        }
        return json(response, 200, await serviceAction(id, action));
      }
    }
    return false;
  };
