import { httpError } from "./http-error.mjs";
import { json, readJsonBody } from "./http-utils.mjs";
import { localRequest } from "./model-folders.mjs";

export function createSourceUpdate({ busy, active, channel = process, initial = process.env.ORBIT_SOURCE_UPDATE, interval = 1000 }) {
  let state = initial && channel.connected ? JSON.parse(initial) : null;
  let timer;
  let approve;
  const ready =
    state?.phase === "restarting"
      ? new Promise((resolve) => {
          approve = resolve;
        })
      : Promise.resolve();
  if (state)
    channel.on("message", (message) => {
      if (message?.type !== "source-status") return;
      state = message.status;
      if (state.phase === "updated") approve?.();
    });

  async function waitForIdle(queue) {
    if (state !== queue) return;
    try {
      const blocked = await busy();
      if (state !== queue) return;
      if (blocked || active()) {
        timer = setTimeout(() => void waitForIdle(queue), interval);
        return;
      }
      state = { ...queue, phase: "restarting" };
      channel.send({ type: "source-install" });
    } catch {
      if (state === queue) state = { ...state, phase: "error", message: "Couldn’t confirm Orbit is idle. Check again." };
    }
  }

  return {
    ready,
    draining: () => state?.phase === "restarting",
    async handle(request, response, viaServe) {
      const local = !viaServe && localRequest(request);
      if (request.method === "GET")
        return json(
          response,
          200,
          !state
            ? { enabled: false }
            : local
              ? { enabled: true, ...state }
              : { enabled: true, phase: "disabled", message: "Open Orbit on the host computer to update it." },
        );
      if (!state || !local || state.phase === "disabled") throw httpError(403, "Use the local Orbit source launcher to update.");
      if (request.method !== "POST") throw httpError(405, "Use GET or POST for updates.");
      const body = await readJsonBody(request);
      if (!body || Object.keys(body).length !== 1 || !["check", "apply", "cancel"].includes(body.action))
        throw httpError(400, "Choose check, apply or cancel.");
      if (body.action === "check" && !["waiting", "checking", "restarting"].includes(state.phase)) {
        state = { phase: "checking", current: state.current };
        channel.send({ type: "source-check" });
      } else if (body.action === "apply" && state.phase === "available") {
        state = { ...state, phase: "waiting" };
        // Finish the HTTP response before the supervisor can take down the UI.
        const queue = state;
        timer = setTimeout(() => void waitForIdle(queue), interval);
      } else if (body.action === "cancel" && state.phase === "waiting") {
        clearTimeout(timer);
        state = { ...state, phase: "available" };
      } else throw httpError(409, "The update status changed. Refresh and try again.");
      return json(response, 200, { enabled: true, ...state });
    },
  };
}
