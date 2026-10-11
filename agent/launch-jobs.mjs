import { randomUUID } from "node:crypto";

export const activeLaunchStates = ["preparing", "restarting", "loading"];

export function createLaunchJobs({ store, prepare, restart, waitHealthy, available = () => true, notify = () => {} }) {
  let active = null;
  const save = (job) =>
    store.update((state) => {
      state.launchJobs ??= [];
      state.launchJobs = [structuredClone(job), ...state.launchJobs.filter((item) => item.id !== job.id)].slice(0, 100);
    });
  return {
    current: () => active,
    async start(body) {
      if (active || !available())
        throw Object.assign(new Error("Wait for the active launch or benchmark to finish"), { status: 409 });
      const job = {
        id: randomUUID(),
        status: "preparing",
        createdAt: new Date().toISOString(),
        modelPath: body.modelPath,
      };
      active = job.id;
      let prepared;
      try {
        prepared = await prepare(body);
        job.config = prepared.config;
        job.status = "restarting";
        await save(job);
      } catch (error) {
        active = null;
        try {
          notify({ type: "launchFailure", key: job.id, kind: "launch", status: "failed" });
        } catch {
          /* Preserve the launch error. */
        }
        throw error;
      }
      const execute = async () => {
        try {
          await restart(prepared);
          job.status = "loading";
          await save(job);
          job.service = await waitHealthy(prepared, job.createdAt);
          job.status = "ready";
          await store.update((state) => {
            state.lastWorkingLaunch = { config: prepared.config, verifiedAt: new Date().toISOString(), jobId: job.id };
          });
        } catch (error) {
          job.status = "failed";
          job.error = error.message;
        } finally {
          job.finishedAt = new Date().toISOString();
          try {
            await save(job);
          } finally {
            active = null;
          }
        }
      };
      void execute().catch((error) => console.error("Unable to save launch outcome", error));
      return structuredClone(job);
    },
  };
}
