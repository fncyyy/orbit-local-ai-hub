import { randomUUID } from "node:crypto";

export function createHealthHistory({ store, sample, logs, now = () => new Date().toISOString(), notify = () => {}, expectedStops }) {
  let busy = false;
  let previous = null;
  let checkpoint = 0;
  const restarts = new Map();
  const event = (kind, title, detail, extra = {}) => ({ id: randomUUID(), at: now(), kind, title, detail, ...extra });
  return {
    async observe() {
      if (busy) return;
      busy = true;
      try {
        const snapshot = await sample();
        // Loading the store clones every saved conversation, benchmark and log.
        // Only startup needs the persisted baseline. Later samples have it in memory.
        const state = previous ? null : await store.load();
        const baseline = previous ?? state?.healthSnapshot;
        const events = [];
        const alerts = [];
        if (state)
          events.push(
            event(
              "observation",
              "Health monitoring started",
              state.healthObservedAt
                ? `Previous observation: ${state.healthObservedAt}. The gap is not proof of a host crash.`
                : "No earlier observations are available.",
            ),
          );
        for (const service of snapshot.services) {
          const old = baseline?.services.find((item) => item.id === service.id);
          const changed =
            !old || service.state !== old.state || service.healthy !== old.healthy || (service.restartCount ?? 0) > (old.restartCount ?? 0);
          if (!changed) continue;
          const restarted = old && (service.restartCount ?? 0) > (old.restartCount ?? 0);
          const failure = service.state === "failed" || restarted || (old?.healthy && !service.healthy && service.state === "running");
          if (restarted) {
            const at = Date.parse(now());
            const history = (restarts.get(service.id) ?? []).filter((item) => at - item.at < 5 * 60000);
            history.push({ at, count: service.restartCount - (old.restartCount ?? 0) });
            restarts.set(service.id, history);
            alerts.push({ type: history.reduce((sum, item) => sum + item.count, 0) >= 3 ? "restartLoop" : "serviceCrash", key: service.id });
          } else if (failure && old) alerts.push({ type: "serviceCrash", key: service.id });
          if (old?.state === "running" && service.state === "stopped" && !expectedStops?.consume(service.id))
            alerts.push({ type: "unexpectedStop", key: service.id });
          events.push(
            event(
              failure ? "warning" : "service",
              `${service.name}: ${restarted ? "automatic restart observed" : service.healthy ? "healthy" : service.state}`,
              service.detail,
              {
                serviceId: service.id,
                recovered: service.healthy,
                logs: failure
                  ? (await logs(service.id).catch(() => []))
                      .slice(-30)
                      .map((entry) => ({ at: entry.at, message: String(entry.message).slice(0, 2000) }))
                  : [],
              },
            ),
          );
        }
        for (const disk of snapshot.disks) {
          if (!Number.isFinite(disk.percent)) continue;
          const old = baseline?.disks.find((item) => item.mount === disk.mount);
          const low = disk.percent >= 90;
          if (low && (!old || old.percent < 90)) alerts.push({ type: "diskThreshold", key: disk.mount });
          if ((low && !old) || (old && low !== old.percent >= 90))
            events.push(
              event(
                low ? "warning" : "recovery",
                low ? `Low disk space: ${disk.mount}` : `Disk space recovered: ${disk.mount}`,
                `${disk.percent}% used. Warning threshold is 90%.`,
              ),
            );
        }
        if (events.length || Date.now() - checkpoint >= 60000) {
          await store.update((current) => {
            current.healthEvents = [...events.reverse(), ...(current.healthEvents ?? [])].slice(0, 500);
            current.healthSnapshot = snapshot;
            current.healthObservedAt = now();
          });
          checkpoint = Date.now();
          for (const alert of alerts) {
            try {
              notify(alert);
            } catch {
              /* Notification delivery is independent of health recording. */
            }
          }
        }
        previous = snapshot;
      } finally {
        busy = false;
      }
    },
  };
}
