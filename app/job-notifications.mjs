export const NOTIFICATION_PREFERENCE_KEY = "orbit-job-notifications";

// Activity titles look like "Benchmark: running" while active and
// "Benchmark: completed" once finished; event ids stay stable across states.
const ACTIVE_STATUS =
  /: (preparing|restarting|loading|queued|downloading|verifying|running|launching|benchmarking|measuring|restoring)$/;

export function activeJobTitle(events) {
  const job = events.find((event) => event.kind === "info" && ACTIVE_STATUS.test(event.title));
  return job ? job.title : null;
}

// Returns finished (success/warning) events not seen with this title before.
// The first observation only records a baseline so old history never notifies.
export function finishedSince(seen, events) {
  const next = new Map(seen ?? []);
  const fresh = [];
  for (const event of events) {
    if (seen && next.get(event.id) !== event.title && (event.kind === "success" || event.kind === "warning"))
      fresh.push(event);
    next.set(event.id, event.title);
  }
  return { seen: next, fresh };
}

export function readNotificationPreference(storage) {
  try {
    return storage?.getItem(NOTIFICATION_PREFERENCE_KEY) === "on";
  } catch {
    return false;
  }
}

export function writeNotificationPreference(storage, enabled) {
  try {
    storage?.setItem(NOTIFICATION_PREFERENCE_KEY, enabled ? "on" : "off");
  } catch {
    /* Preference lasts for this visit only. */
  }
}
