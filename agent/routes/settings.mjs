import { json, readJsonBody, requireString } from "../http-utils.mjs";
import { createHash, randomUUID } from "node:crypto";
import { exportBackup, validateBackup, backupPreview } from "../config-backup.mjs";
import { clientIdentity } from "../auth.mjs";
import { recordingSettings } from "../benchmark-runner.mjs";
import { isAbsolute } from "node:path";
import os from "node:os";

export const createObservationHandler =
  ({ telemetryHistory, notifications }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/telemetry/history")
      return json(response, 200, await telemetryHistory.history(url.searchParams.get("range") ?? "1h"));
    if (request.method === "GET" && url.pathname === "/api/settings/notifications")
      return json(response, 200, await notifications.publicState());
    if (request.method === "PATCH" && url.pathname === "/api/settings/notifications")
      return json(response, 200, await notifications.configure(await readJsonBody(request)));
    if (request.method === "POST" && url.pathname === "/api/settings/notifications/test")
      return json(response, 202, await notifications.test());
    return false;
  };

export const createBackupHandler =
  ({
    getConfig,
    store,
    restorePreviews,
    inferenceGateway,
    getLaunchPending,
    launchJobs,
    benchmarkRunner,
    tuningRunner,
    shootoutRunner,
    judgeRunner,
    settingsRestore,
  }) =>
  async (request, response, url) => {
    const settingsRevision = (state) =>
      createHash("sha256")
        .update(
          JSON.stringify({
            directories: getConfig().modelDirectories,
            recording: getConfig().recording,
            presets: state.presets,
            suites: state.benchmarkSuites,
          }),
        )
        .digest("hex");
    if (request.method === "GET" && url.pathname === "/api/settings/backup")
      return json(response, 200, exportBackup(getConfig(), await store.load()));
    if (request.method === "POST" && url.pathname === "/api/settings/restore-preview") {
      const { backup, warnings } = validateBackup(await readJsonBody(request));
      const state = await store.load();
      const token = randomUUID();
      for (const [key, preview] of restorePreviews) if (preview.expiresAt < Date.now()) restorePreviews.delete(key);
      if (restorePreviews.size >= 10) restorePreviews.delete(restorePreviews.keys().next().value);
      restorePreviews.set(token, { backup, revision: settingsRevision(state), expiresAt: Date.now() + 600000 });
      return json(response, 200, { token, warnings, ...backupPreview(backup, getConfig(), state) });
    }
    if (request.method === "POST" && url.pathname === "/api/settings/restore") {
      const { token } = await readJsonBody(request);
      const preview = restorePreviews.get(token);
      if (!preview || preview.expiresAt < Date.now())
        throw Object.assign(new Error("Restore preview expired. Preview the backup again."), { status: 409 });
      if (
        inferenceGateway.busy() ||
        getLaunchPending() ||
        launchJobs.current() ||
        benchmarkRunner.current() ||
        tuningRunner.current() ||
        shootoutRunner.current() ||
        judgeRunner.current()
      )
        throw Object.assign(new Error("Wait for active inference work before restoring settings"), { status: 409 });
      if (preview.revision !== settingsRevision(await store.load()))
        throw Object.assign(new Error("Settings changed since this preview. Preview the backup again."), {
          status: 409,
        });
      await settingsRestore.apply(preview.backup);
      restorePreviews.delete(token);
      return json(response, 200, { ok: true });
    }
    return false;
  };

export const createDashboardHandler =
  ({ systemSample, serviceSample, runtimeSample }) =>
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
          if (typeof body[key] !== "boolean")
            throw Object.assign(new Error(`${key} must be a boolean`), { status: 400 });
        await persistConfig({ ...getConfig(), recording: recordingSettings(body) });
        return json(response, 200, getConfig().recording);
      }
    }
    return false;
  };

export const createHostHandler =
  ({ systemSample }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/health")
      return json(response, 200, { ok: true, hostname: os.hostname(), version: "0.1.0" });
    if (request.method === "GET" && url.pathname === "/api/system") {
      return json(response, 200, { ...(await systemSample()), identity: clientIdentity(request) });
    }
    return false;
  };

export const createHealthHistoryHandler =
  ({ store }) =>
  async (request, response, url) => {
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
    return false;
  };

export const createStateHandler =
  ({ store }) =>
  async (request, response, url) => {
    if (request.method === "GET" && url.pathname === "/api/state") return json(response, 200, await store.load());
    return false;
  };

export const createConfigHandler =
  ({ persistConfig, getConfig, reloadConfig }) =>
  async (request, response, url) => {
    if (request.method === "PATCH" && url.pathname === "/api/config/model-directories") {
      const body = await readJsonBody(request);
      if (!Array.isArray(body.directories) || body.directories.length > 30)
        throw Object.assign(new Error("directories must be an array with at most 30 paths"), { status: 400 });
      const directories = [...new Set(body.directories.map((item) => requireString(item, "Model directory", 4000)))];
      if (directories.some((item) => !isAbsolute(item)))
        throw Object.assign(new Error("Model directories must be absolute paths"), { status: 400 });
      await persistConfig({ ...getConfig(), modelDirectories: directories });
      return json(response, 200, { directories: getConfig().modelDirectories });
    }
    if (request.method === "POST" && url.pathname === "/api/config/reload") {
      await reloadConfig();
      return json(response, 200, { ok: true });
    }
    return false;
  };
