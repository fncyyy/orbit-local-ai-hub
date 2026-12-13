import { httpError } from "./http-error.mjs";
import { createLlamaLaunchConfig } from "./inference-launch.mjs";
import { outOfMemory } from "./launch-failure.mjs";
import { randomUUID } from "node:crypto";

export const activeLaunchStates = ["preparing", "restarting", "loading"];

export function createLaunchJobs({ store, prepare, restart, waitHealthy, verify, rollback, preflight, available = () => true, notify = () => {} }) {
  let active = null;
  const save = (job) =>
    store.update((state) => {
      state.launchJobs ??= [];
      state.launchJobs = [structuredClone(job), ...state.launchJobs.filter((item) => item.id !== job.id)].slice(0, 100);
    });
  return {
    current: () => active,
    async start(body) {
      if (active || !available()) throw httpError(409, "Wait for the active launch or benchmark to finish");
      const job = { id: randomUUID(), status: "preparing", createdAt: new Date().toISOString(), modelPath: body.modelPath };
      active = job.id;
      let prepared;
      try {
        prepared = await prepare(body);
        job.serviceId = prepared.service?.id;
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
          const attempt = async () => {
            await restart(prepared);
            job.status = "loading";
            await save(job);
            job.service = await waitHealthy(prepared, job.createdAt);
            if (verify) await verify(prepared);
          };
          try {
            await attempt();
          } catch (error) {
            if (!preflight || !prepared.service?.localEngine || !outOfMemory(error.message)) throw error;
            const requested = prepared.config;
            const retry = createLlamaLaunchConfig(
              {
                ...requested,
                context: Math.max(512, Math.floor(requested.context / 2)),
                batch: Math.min(128, requested.batch),
                microBatch: Math.min(64, requested.microBatch),
                gpuLayers: 0,
                flashAttention: false,
              },
              requested,
              prepared.service.port,
            );
            if (retry.args.join("\0") === requested.args.join("\0")) throw error;
            await preflight(retry, prepared.service);
            job.recovery = "GPU memory was full. Retrying with a smaller context on CPU.";
            job.status = "restarting";
            job.config = prepared.config = retry;
            await save(job);
            await attempt();
          }
          job.status = "ready";
          await store.update((state) => {
            state.lastWorkingLaunch = { config: prepared.config, verifiedAt: new Date().toISOString(), jobId: job.id };
          });
        } catch (error) {
          job.status = "failed";
          job.error = error.message;
          if (prepared.previous && rollback) {
            try {
              await rollback(prepared);
              job.error += prepared.wasRunning ? " Restored the previous running model." : " Restored the previous settings.";
              job.rolledBack = true;
            } catch (recovery) {
              job.error += " Could not restore the previous launch. " + recovery.message;
              job.rolledBack = false;
            }
          }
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
