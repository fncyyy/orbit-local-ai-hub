// Decides when Orbit's selected inference stack should follow a stack that was started outside Orbit.
//
// A stack is followed once per run, and only when that run is actually serving (healthy). Choosing
// another stack to configure or launch must never be undone by a stack that simply keeps serving,
// crash-loops through systemd restarts, or briefly misses a health check under load.
export function createStackFollower() {
  // The serving run (start time, else pid) last seen per stack; null until the first sample.
  let seenRuns = null;
  const runKey = (item) => String(item.startedAt ?? item.pid ?? "");

  // samples: service samples ({ id, state, healthy, startedAt, pid }) already limited to inference stacks.
  // Returns the stack id to select, or null to keep the current selection.
  return function follow(samples, { selectedId, busy = false }) {
    const serving = samples.filter((item) => item.state === "running" && item.healthy);
    const first = seenRuns === null;
    // At boot, adopt the only serving stack only when nothing usable is selected yet.
    const newlyServing = first ? (selectedId ? [] : serving) : serving.filter((item) => seenRuns.get(item.id) !== runKey(item));
    seenRuns ??= new Map();
    for (const item of serving) seenRuns.set(item.id, runKey(item));
    if (busy || serving.length !== 1 || newlyServing.length !== 1) return null;
    return serving[0].id === selectedId ? null : serving[0].id;
  };
}
