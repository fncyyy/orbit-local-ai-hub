// A failed checkpoint must never prevent an attempt to restore the previous model.
// The caller owns the scheduler lease until the final state has been persisted.
export async function restoreBaseline(job, lease, save, restore) {
  const outcome = job.status;
  job.status = "restoring";
  try {
    await save(job);
  } catch (error) {
    job.persistenceError = error.message;
  }
  try {
    if (lease) await lease.runCleanup(restore);
    else await restore();
    job.restored = true;
    job.status = outcome;
  } catch (error) {
    job.restored = false;
    job.restoreError = error.message;
    job.status = "restore_failed";
  }
  if (lease || Object.hasOwn(job, "waitingForForeground")) job.waitingForForeground = false;
  job.finishedAt = new Date().toISOString();
}

export function jobHistory(store, key) {
  return (job) =>
    store.update((state) => {
      const previous = (state[key] ?? []).filter((item) => item.id !== job.id);
      state[key] = [structuredClone(job), ...previous.slice(0, 49)];
    });
}
