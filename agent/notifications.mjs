import { httpError } from "./http-error.mjs";
import { readPrivateJson, writePrivateJson } from "./private-json.mjs";

export const ALERT_EVENTS = Object.freeze({
  serviceCrash: "Service crash",
  restartLoop: "Service restart loop",
  unexpectedStop: "Unexpected service stop",
  launchFailure: "Model launch failed",
  modelSwitchFailure: "Model switch failed or rolled back",
  diskThreshold: "Disk usage crossed 90%",
  gpuTemperature: "GPU temperature sustained above threshold",
  jobFinished: "Background job finished",
  jobFailed: "Background job failed",
});
const defaults = { ntfyUrl: "", ntfyToken: "", webhookUrl: "", events: [], gpuTemperatureC: 83, gpuMinutes: 3, recent: {}, lastDelivery: null };
const fail = (message) => {
  throw httpError(400, message);
};
const controls = (value) => [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
export function notificationUrl(value) {
  if (value === "") return "";
  if (typeof value !== "string" || value.length > 2048 || /\s/.test(value) || controls(value))
    fail("Notification URL must be an HTTP or HTTPS URL without whitespace");
  let url;
  try {
    url = new URL(value);
  } catch {
    fail("Notification URL must be an HTTP or HTTPS URL");
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash)
    fail("Notification URL must use HTTP or HTTPS, without embedded credentials or fragments");
  return url.toString();
}
function tokenDestination(value) {
  if (!value) return false;
  const url = new URL(value);
  return url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}
function settings(input, before, loading = false) {
  const next = { ...before };
  for (const key of ["ntfyUrl", "webhookUrl"]) if (Object.hasOwn(input, key)) next[key] = notificationUrl(input[key]);
  // A masked credential belongs to the original destination only.
  if (next.ntfyUrl !== before.ntfyUrl) next.ntfyToken = "";
  if (Object.hasOwn(input, "ntfyToken")) {
    if (typeof input.ntfyToken !== "string" || input.ntfyToken.length > 4096 || /\s/.test(input.ntfyToken) || controls(input.ntfyToken))
      fail("Access token must be at most 4096 characters without whitespace");
    next.ntfyToken = input.ntfyToken;
  }
  if (!loading && next.ntfyToken && !tokenDestination(next.ntfyUrl)) fail("An ntfy access token needs an HTTPS or localhost topic URL.");
  if (Object.hasOwn(input, "events")) {
    if (
      !Array.isArray(input.events) ||
      input.events.length > Object.keys(ALERT_EVENTS).length ||
      input.events.some((event) => !Object.hasOwn(ALERT_EVENTS, event))
    )
      fail("Choose valid notification events");
    next.events = [...new Set(input.events)];
  }
  for (const [key, min, max] of [
    ["gpuTemperatureC", 30, 110],
    ["gpuMinutes", 1, 60],
  ])
    if (Object.hasOwn(input, key)) {
      if (!Number.isInteger(input[key]) || input[key] < min || input[key] > max) fail(`${key} must be an integer between ${min} and ${max}`);
      next[key] = input[key];
    }
  return next;
}
const publicSettings = (state) => ({
  ntfyUrl: state.ntfyUrl ? "••••••" : "",
  ntfyToken: state.ntfyToken ? "••••••" : "",
  webhookUrl: state.webhookUrl ? "••••••" : "",
  events: state.events,
  gpuTemperatureC: state.gpuTemperatureC,
  gpuMinutes: state.gpuMinutes,
  lastDelivery: state.lastDelivery,
});
const metadata = (event, now) => ({
  source: "Orbit",
  event: event.type,
  title: event.type === "test" ? "Orbit notification test" : ALERT_EVENTS[event.type],
  at: new Date(now).toISOString(),
  ...(["serviceCrash", "restartLoop", "unexpectedStop", "modelSwitchFailure"].includes(event.type) && /^[a-zA-Z0-9_.@-]{1,80}$/.test(event.key)
    ? { serviceId: event.key }
    : {}),
  ...(event.type === "diskThreshold" && typeof event.key === "string" && event.key.startsWith("/") ? { mount: event.key.slice(0, 160) } : {}),
  ...(event.kind && /^[a-z]+:[a-zA-Z0-9-]{1,80}$/.test(event.key) ? { jobId: event.key.split(":")[1] } : {}),
  // Deliberately exclude source titles, error strings, logs, prompts and answers.
  ...(Object.hasOwn(event, "kind") && ["launch", "download", "benchmark", "shootout", "tuning", "check", "judge"].includes(event.kind)
    ? { jobKind: event.kind }
    : {}),
  ...(Object.hasOwn(event, "status") &&
  ["completed", "completed_with_errors", "failed", "restore_failed", "interrupted", "rolled_back"].includes(event.status)
    ? { status: event.status }
    : {}),
});

// Phone-readable lines; the payload already excludes prompts, answers and logs.
const ntfyMessage = (payload) =>
  [
    payload.serviceId && `Service: ${payload.serviceId}`,
    payload.mount && `Filesystem: ${payload.mount}`,
    payload.jobKind && `Job: ${payload.jobKind}${payload.jobId ? ` ${payload.jobId.slice(0, 8)}` : ""}`,
    payload.status && `Status: ${payload.status.replaceAll("_", " ")}`,
    `At: ${payload.at}`,
  ]
    .filter(Boolean)
    .join("\n");
export function createNotifications({ path, now = Date.now, fetchImpl = fetch, retryMs = 1000, timeoutMs = 10000 }) {
  let state;
  let mutation = Promise.resolve();
  let draining;
  let closed = false;
  let hotSince = null;
  let lastSample = null;
  const queue = [];
  const ready = readPrivateJson(path, defaults).then((saved) => {
    state = settings(saved, { ...defaults, recent: saved.recent ?? {}, lastDelivery: saved.lastDelivery ?? null }, true);
  });
  const persist = (change) => {
    const operation = mutation.then(async () => {
      change();
      await writePrivateJson(path, state);
    });
    mutation = operation.catch(() => {});
    return operation;
  };
  async function deliver(item) {
    const destinations = [
      ["ntfy", item.config.ntfyUrl],
      ["webhook", item.config.webhookUrl],
    ].filter(([, url]) => url);
    const results = await Promise.all(
      destinations.map(async ([destination, url]) => {
        // Keep older profiles loadable, but never transmit an existing token over plain HTTP.
        if (destination === "ntfy" && item.config.ntfyToken && !tokenDestination(url))
          return { destination, status: "failed", error: "Update the ntfy topic to HTTPS before sending a token." };
        let error;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await fetchImpl(url, {
              method: "POST",
              redirect: "error",
              signal: AbortSignal.timeout(timeoutMs),
              headers: {
                "content-type": destination === "ntfy" ? "text/plain; charset=utf-8" : "application/json",
                ...(destination === "ntfy"
                  ? { title: `Orbit: ${item.payload.title}`, tags: item.payload.status && item.payload.status !== "completed" ? "warning" : "robot" }
                  : {}),
                ...(destination === "ntfy" && item.config.ntfyToken ? { authorization: `Bearer ${item.config.ntfyToken}` } : {}),
              },
              body: destination === "ntfy" ? ntfyMessage(item.payload) : JSON.stringify(item.payload),
            });
            await response.body?.cancel();
            if (response.ok) return { destination, status: "delivered", error: null };
            error = `HTTP ${response.status}`;
            if (response.status < 500 && response.status !== 429) break;
          } catch {
            error = "Connection failed or timed out";
          }
          if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, retryMs));
        }
        return { destination, status: "failed", error };
      }),
    );
    await persist(() => {
      state.lastDelivery = {
        at: new Date(now()).toISOString(),
        event: item.payload.event,
        status: results.every((result) => result.status === "delivered") ? "delivered" : "failed",
        results,
      };
    });
  }
  function kick() {
    if (draining || closed) return;
    draining = (async () => {
      while (queue.length && !closed) {
        const item = queue.shift();
        try {
          await persist(() => {});
          await deliver(item);
        } catch {
          console.error("Notification status could not be saved");
        }
      }
    })().finally(() => {
      draining = null;
      if (queue.length && !closed) kick();
    });
  }
  function notify(event) {
    if (closed || !state || (!Object.hasOwn(ALERT_EVENTS, event.type) && event.type !== "test")) return false;
    if ((event.type !== "test" && !state.events.includes(event.type)) || (!state.ntfyUrl && !state.webhookUrl) || queue.length >= 100) return false;
    const at = now();
    const key = `${event.type}:${String(event.key ?? event.type).slice(0, 160)}`;
    // Real events dedupe for 15 minutes; tests only guard against double clicks.
    if (state.recent[key] !== undefined && at - state.recent[key] < (event.type === "test" ? 10000 : 15 * 60000)) return false;
    state.recent = Object.fromEntries(
      Object.entries(state.recent)
        .filter(([, time]) => at - time < 15 * 60000)
        .slice(-511),
    );
    state.recent[key] = at;
    queue.push({ config: { ntfyUrl: state.ntfyUrl, ntfyToken: state.ntfyToken, webhookUrl: state.webhookUrl }, payload: metadata(event, at) });
    kick();
    return true;
  }
  return {
    ready: () => ready,
    notify,
    async publicState() {
      await ready;
      return structuredClone(publicSettings(state));
    },
    async configure(input) {
      await ready;
      await persist(() => {
        state = settings(input, state);
        hotSince = null;
        lastSample = null;
      });
      return publicSettings(state);
    },
    async test() {
      await ready;
      if (!state.ntfyUrl && !state.webhookUrl) fail("Save an ntfy topic or webhook first");
      return { queued: notify({ type: "test", key: "test" }) };
    },
    observeTelemetry(point) {
      const temperature = point.values.gpuTemperatureC;
      if (point.gap || lastSample === null || point.at - lastSample > 90000) hotSince = null;
      lastSample = point.at;
      if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature <= state.gpuTemperatureC) {
        hotSince = null;
        return;
      }
      hotSince ??= point.at;
      if (point.at - hotSince >= state.gpuMinutes * 60000) notify({ type: "gpuTemperature", key: "gpuTemperature" });
    },
    async flush() {
      await ready;
      while (draining) await draining;
      await mutation;
    },
    close() {
      closed = true;
      queue.length = 0;
    },
  };
}
