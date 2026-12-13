import { httpError } from "../http-error.mjs";
import { json, readJsonBody } from "../http-utils.mjs";
import { createHash, randomUUID } from "node:crypto";
import { exportBackup, validateBackup, backupPreview } from "../config-backup.mjs";
import { clientIdentity } from "../auth.mjs";
import { recordingSettings } from "../benchmark-runner.mjs";
import { browseModelFolders, validateModelDirectories } from "../model-folders.mjs";
import { importModel } from "../model-import.mjs";
import os from "node:os";

export const createObservationHandler =
  ({ telemetryHistory, notifications, energyMeter }) =>
  async (request, response, url) => {
    if (url.pathname === "/api/telemetry/energy") {
      if (request.method === "GET") return json(response, 200, energyMeter.summary());
      if (request.method === "PATCH") return json(response, 200, await energyMeter.setPrice((await readJsonBody(request)).price));
    }
    if (request.method === "GET" && url.pathname === "/api/telemetry/history")
      return json(response, 200, await telemetryHistory.history(url.searchParams.get("range") ?? "1h"));
    if (request.method === "GET" && url.pathname === "/api/settings/notifications") return json(response, 200, await notifications.publicState());
    if (request.method === "PATCH" && url.pathname === "/api/settings/notifications")
      return json(response, 200, await notifications.configure(await readJsonBody(request)));
    if (request.method === "POST" && url.pathname === "/api/settings/notifications/test") return json(response, 202, await notifications.test());
    return false;
  };

export const createBackupHandler =
  ({ getConfig, store, restorePreviews, busy, settingsRestore, migration }) =>
  async (request, response, url) => {
    const settingsRevision = (state) =>
      createHash("sha256")
        .update(
          JSON.stringify({
            directories: getConfig().modelDirectories,
            installations: getConfig().services?.map((s) => [s.id, s.launcher?.configPath]),
            recording: getConfig().recording,
            presets: state.presets,
            suites: state.benchmarkSuites,
          }),
        )
        .digest("hex");
    if (request.method === "GET" && url.pathname === "/api/settings/backup") {
      const result = exportBackup(getConfig(), await store.load());
      return json(response, 200, migration ? await migration.export(result) : result);
    }
    if (request.method === "POST" && url.pathname === "/api/settings/restore-preview") {
      const input = await readJsonBody(request);
      const { backup, warnings } = validateBackup(input);
      const plan = await migration?.plan(request, input.installation, backup, warnings);
      const state = await store.load();
      const token = randomUUID();
      for (const [key, preview] of restorePreviews) if (preview.expiresAt < Date.now()) restorePreviews.delete(key);
      if (restorePreviews.size >= 10) restorePreviews.delete(restorePreviews.keys().next().value);
      restorePreviews.set(token, { backup, plan, revision: settingsRevision(state), expiresAt: Date.now() + 600000 });
      return json(response, 200, { token, warnings, installation: plan?.summary, ...backupPreview(backup, getConfig(), state) });
    }
    if (request.method === "POST" && url.pathname === "/api/settings/restore") {
      const { token, rebuild, automatic } = await readJsonBody(request);
      const preview = restorePreviews.get(token);
      if (!preview || preview.expiresAt < Date.now()) throw httpError(409, "Restore preview expired. Preview the backup again.");
      if (busy("gateway", "queued", "checks", "gpu", "launchPending", "launchJob", "benchmark", "tuning", "shootout", "judge"))
        throw httpError(409, "Wait for active inference work before restoring settings");
      if (preview.revision !== settingsRevision(await store.load()))
        throw httpError(409, "Settings changed since this preview. Preview the backup again.");
      if (rebuild === true && !preview.plan?.options) throw httpError(409, "This preview does not have a restorable engine.");
      await settingsRestore.apply(preview.backup);
      restorePreviews.delete(token);
      if (rebuild === true) {
        try {
          const job = await migration.rebuild(preview.plan, automatic !== false);
          return json(response, 202, { ok: true, jobId: job.id });
        } catch (error) {
          throw httpError(409, "Settings restored. The engine could not start. " + error.message);
        }
      }
      return json(response, 200, { ok: true });
    }
    return false;
  };

export const createHostHandler =
  ({ systemSample, serviceSample, runtimeSample, store }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/dashboard") {
      const [system, services, inference] = await Promise.all([
        systemSample(),
        serviceSample(),
        runtimeSample()
          .then((runtime) => ({ runtime, runtimeError: null }))
          .catch((error) => ({ runtime: null, runtimeError: error.message })),
      ]);
      return json(response, 200, {
        system: { ...system, identity: clientIdentity(request) },
        services,
        ...inference,
        sampledAt: new Date().toISOString(),
      });
    }
    if (request.method === "GET" && url.pathname === "/api/health")
      return json(response, 200, { ok: true, hostname: os.hostname(), version: "0.1.0" });
    if (request.method === "GET" && url.pathname === "/api/system") {
      return json(response, 200, { ...(await systemSample()), identity: clientIdentity(request) });
    }
    if (request.method === "GET" && url.pathname === "/api/health-history") {
      const state = await store.load();
      const launches = (state.launchJobs ?? [])
        .filter((job) => ["ready", "failed", "interrupted"].includes(job.status))
        .map((job) => ({
          id: job.id,
          at: job.finishedAt ?? job.createdAt,
          kind: job.status === "ready" ? "recovery" : "warning",
          title: `Model launch: ${job.status}`,
          detail: job.error ?? job.modelPath,
          recovered: job.status === "ready",
        }));
      return json(response, 200, {
        observedAt: state.healthObservedAt ?? null,
        events: [...(state.healthEvents ?? []), ...launches].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500),
      });
    }
    if (request.method === "GET" && url.pathname === "/api/state") return json(response, 200, await store.load());
    return false;
  };

export const createRecordingHandler =
  ({ getConfig, persistConfig }) =>
  async (request, response, url) => {
    if (url.pathname === "/api/config/recording") {
      if (request.method === "GET") return json(response, 200, recordingSettings(getConfig().recording));
      if (request.method === "PATCH") {
        const body = await readJsonBody(request);
        for (const key of ["telemetry", "capturePrompts", "captureBackend"])
          if (typeof body[key] !== "boolean") throw httpError(400, `${key} must be a boolean`);
        await persistConfig({ ...getConfig(), recording: recordingSettings(body) });
        return json(response, 200, getConfig().recording);
      }
    }
    return false;
  };

export const createConfigHandler =
  ({ persistConfig, getConfig, reloadConfig }) =>
  async (request, response, url) => {
    const folders = () => getConfig().modelDirectories ?? [];
    if (request.method === "GET" && url.pathname === "/api/config/model-folders")
      return json(response, 200, await browseModelFolders({ request, configured: folders(), path: url.searchParams.get("path") }));
    if (request.method === "POST" && url.pathname === "/api/config/model-folders") {
      const { path, name } = await readJsonBody(request);
      return json(response, 201, await browseModelFolders({ request, configured: folders(), path, create: name ?? "" }));
    }
    if (request.method === "POST" && url.pathname === "/api/models/import")
      return json(
        response,
        201,
        await importModel(request, { configured: folders(), root: url.searchParams.get("root"), filename: url.searchParams.get("filename") }),
      );
    if (request.method === "PATCH" && url.pathname === "/api/config/model-directories") {
      const body = await readJsonBody(request);
      const configured = folders();
      const directories = await validateModelDirectories(body.add ? [...configured, body.add] : body.directories, { request, configured });
      await persistConfig({ ...getConfig(), modelDirectories: directories });
      return json(response, 200, { directories: getConfig().modelDirectories });
    }
    if (request.method === "POST" && url.pathname === "/api/config/reload") {
      await reloadConfig();
      return json(response, 200, { ok: true });
    }
    return false;
  };
