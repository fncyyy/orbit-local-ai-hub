// Sampling is shared by all connected dashboards, including overlapping requests.
export function optionalMeasurement(read) {
  try {
    const value = read();
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function gpuMeasurement(value) {
  return typeof value === "string" && value.trim() ? optionalMeasurement(() => Number(value)) : null;
}

export function cachedSampler(sample, ttlMs, now = Date.now) {
  let value;
  let expires = 0;
  let pending;
  return async () => {
    if (value !== undefined && now() < expires) return value;
    if (!pending)
      pending = Promise.resolve()
        .then(sample)
        .then((next) => {
          value = next;
          expires = now() + ttlMs;
          return next;
        })
        .finally(() => {
          pending = undefined;
        });
    return pending;
  };
}

export function createCpuSampler() {
  let previous;
  return (cpus) => {
    const current = cpus.reduce(
      (sum, cpu) => ({
        idle: sum.idle + cpu.times.idle,
        total: sum.total + Object.values(cpu.times).reduce((a, b) => a + b, 0),
      }),
      { idle: 0, total: 0 },
    );
    const delta = previous ? current.total - previous.total : 0;
    const busy = delta > 0 ? Math.max(0, Math.min(100, 100 * (1 - (current.idle - previous.idle) / delta))) : null;
    previous = current;
    return busy == null ? null : Math.round(busy);
  };
}
