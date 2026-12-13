const collections = {
  launchJobs: "launch",
  downloadJobs: "download",
  benchmarkRuns: "benchmark",
  shootoutJobs: "shootout",
  tuningJobs: "tuning",
  checkRuns: "check",
  judgeJobs: "judge",
};
const failures = new Set(["failed", "restore_failed", "interrupted", "completed_with_errors"]);
const terminal = new Set(["completed", ...failures]);
function jobStates(state) {
  return new Map(
    Object.entries(collections).flatMap(([collection, kind]) =>
      (state[collection] ?? []).map((job) => [
        `${kind}:${job.id}`,
        { kind, id: job.id, status: job.status, finishedAt: job.finishedAt, nested: Boolean(job.shootoutId) },
      ]),
    ),
  );
}

// Observe successful durable transitions, not each runner's intermediate saves.
export function withJobNotifications(store, notify) {
  return {
    ...store,
    async update(mutator) {
      let events = [];
      const result = await store.update(async (state) => {
        const before = jobStates(state);
        const result = await mutator(state);
        events = [...jobStates(state)].flatMap(([key, job]) => {
          const old = before.get(key);
          if (
            job.nested ||
            (job.status === old?.status && (old.finishedAt || !job.finishedAt)) ||
            !terminal.has(job.status) ||
            (job.kind !== "download" && !job.finishedAt)
          )
            return [];
          return [
            {
              type: job.kind === "launch" ? "launchFailure" : failures.has(job.status) ? "jobFailed" : "jobFinished",
              key,
              kind: job.kind,
              status: job.status,
            },
          ];
        });
        return result;
      });
      for (const event of events) {
        try {
          notify(event);
        } catch {
          /* Delivery never changes the job outcome. */
        }
      }
      return result;
    },
  };
}

// Intentional lifecycle actions can pass through an observed stopped state.
export function createExpectedStops({ now = Date.now } = {}) {
  const expected = new Map();
  return {
    mark(id) {
      expected.set(id, now() + 10 * 60000);
    },
    finish(id) {
      if (expected.has(id)) expected.set(id, now() + 10000);
    },
    consume(id) {
      const until = expected.get(id);
      expected.delete(id);
      return until !== undefined && until > now();
    },
    clear(id) {
      expected.delete(id);
    },
  };
}
