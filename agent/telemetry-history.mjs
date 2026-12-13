import { httpError } from "./http-error.mjs";
import { readPrivateJson, writePrivateJson } from "./private-json.mjs";
import { sqlitePath, sqliteSupport } from "./sqlite-database.mjs";
import { createSqliteTelemetry } from "./sqlite-telemetry.mjs";

export const MINUTE = 60000;
export const RETENTION = 7 * 24 * 60 * MINUTE;
export const HISTORY_RANGES = { "1h": 60 * MINUTE, "6h": 360 * MINUTE, "24h": 1440 * MINUTE, "7d": RETENTION };
export const HISTORY_METRICS = [
  "gpuMemoryUsedMiB",
  "gpuMemoryTotalMiB",
  "gpuTemperatureC",
  "gpuUtilization",
  "gpuPowerW",
  "cpuPercent",
  "memoryPercent",
  "rootDiskPercent",
  "modelDiskPercent",
  "generationTokensPerSecond",
];
const number = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const minute = (at) => Math.floor(at / MINUTE) * MINUTE;
const aggregate = (gpus, key, operation) => {
  const values = gpus.map((gpu) => number(gpu[key]));
  return values.length && values.every((value) => value !== null) ? operation(values) : null;
};
const sum = (values) => values.reduce((total, value) => total + value, 0);

// Only host samplers and an already-observed throughput value enter this module.
export function historyValues(system, disks = [], speed = null) {
  const gpus = Array.isArray(system?.gpu) ? system.gpu : [];
  const diskValues = disks.map((disk) => number(disk?.percent)).filter((value) => value !== null);
  return {
    gpuMemoryUsedMiB: aggregate(gpus, "memoryUsedMiB", sum),
    gpuMemoryTotalMiB: aggregate(gpus, "memoryTotalMiB", sum),
    gpuTemperatureC: aggregate(gpus, "temperatureC", (values) => Math.max(...values)),
    gpuUtilization: aggregate(gpus, "utilization", (values) => sum(values) / values.length),
    gpuPowerW: aggregate(gpus, "powerDrawW", sum),
    cpuPercent: number(system?.cpu?.percent),
    memoryPercent: number(system?.memory?.percent),
    rootDiskPercent: number(system?.disk?.percent),
    modelDiskPercent: diskValues.length === disks.length && disks.length ? Math.max(...diskValues) : null,
    generationTokensPerSecond: number(speed),
  };
}

export function compactHistory(points, now) {
  const byMinute = new Map();
  const oldest = minute(now) - RETENTION + MINUTE;
  for (const point of points) {
    if (!Number.isFinite(point?.at) || point.at < oldest || point.at > now) continue;
    const at = minute(point.at);
    const old = byMinute.get(at);
    byMinute.set(at, {
      at,
      gap: Boolean(point.gap || old?.gap),
      values: Object.fromEntries(HISTORY_METRICS.map((key) => [key, number(point.values?.[key])])),
    });
  }
  return [...byMinute.values()].sort((a, b) => a.at - b.at).slice(-10080);
}

export function downsampleHistory(points, range, now) {
  return bucketHistory(compactHistory(points, now), range, now);
}

// Persisted rows are already ordered, normalized and unique by minute.
// Avoid copying and sorting seven days of readings for every dashboard refresh.
function bucketHistory(points, range, now) {
  if (!Object.hasOwn(HISTORY_RANGES, range)) throw httpError(400, "Range must be 1h, 6h, 24h or 7d");
  const end = minute(now) + MINUTE;
  const start = end - HISTORY_RANGES[range];
  const bucketMinutes = Math.ceil(HISTORY_RANGES[range] / MINUTE / 360);
  const buckets = Array.from({ length: Math.ceil((end - start) / (bucketMinutes * MINUTE)) }, (_, index) => ({
    at: start + index * bucketMinutes * MINUTE,
    rows: [],
  }));
  for (const point of points)
    if (point.at >= start && point.at < end) buckets[Math.floor((point.at - start) / (bucketMinutes * MINUTE))].rows.push(point);
  return {
    range,
    start,
    end,
    bucketMinutes,
    points: buckets.map(({ at, rows }) => {
      const expected = Math.min(bucketMinutes, (end - at) / MINUTE);
      const gap = rows.length < expected || rows.some((row) => row.gap);
      const values = Object.fromEntries(
        HISTORY_METRICS.map((key) => {
          const values = rows.map((row) => row.values[key]).filter((value) => value !== null);
          return [
            key,
            {
              min: values.length ? Math.min(...values) : null,
              avg: values.length ? sum(values) / values.length : null,
              max: values.length ? Math.max(...values) : null,
              count: values.length,
              complete: !gap && values.length === expected,
            },
          ];
        }),
      );
      return { at, gap, values };
    }),
  };
}

export function createTelemetryHistory({
  path,
  sample,
  now = Date.now,
  onSample = () => {},
  databasePath = sqlitePath(path),
  loadSqlite,
  logger = console,
}) {
  let points;
  let sqlite;
  let busy = false;
  let first = true;
  let loading;
  const load = () =>
    (loading ??= (async () => {
      const DatabaseSync = await sqliteSupport(loadSqlite, logger);
      if (DatabaseSync) {
        sqlite = await createSqliteTelemetry({
          path: databasePath,
          jsonPath: path,
          DatabaseSync,
          compact: compactHistory,
          now,
          retention: RETENTION,
          interval: MINUTE,
          minute,
          logger,
        });
        points = sqlite.points;
      } else {
        const saved = await readPrivateJson(path, { points: [] });
        points = compactHistory(saved.points ?? [], now());
      }
    })().catch((error) => {
      loading = undefined;
      throw error;
    }));
  return {
    async observe() {
      if (busy) return;
      busy = true;
      try {
        await load();
        const at = minute(now());
        if (!first && points.at(-1)?.at === at) return;
        let values;
        try {
          values = await sample();
        } catch {
          values = {};
        }
        // A restart breaks continuity even when it occurs within one minute.
        const point = { at, gap: first && points.length > 0, values };
        const observedAt = now();
        let [row] = compactHistory([point], observedAt);
        let next;
        if (row && (!points.length || points.at(-1).at < at)) {
          const oldest = minute(observedAt) - RETENTION + MINUTE;
          let start = 0;
          while (start < points.length && points[start].at < oldest) start++;
          next = points.slice(start);
          next.push(row);
        } else {
          // A restart in the same minute or a clock adjustment can replace or invalidate samples.
          next = compactHistory([...points, point], observedAt);
          row = next.find((item) => item.at === at);
        }
        if (sqlite) sqlite.save(row, observedAt);
        else await writePrivateJson(path, { version: 1, points: next });
        points = next;
        if (row) {
          first = false;
          onSample(point);
        }
      } finally {
        busy = false;
      }
    },
    async powerSamples() {
      await load();
      return points;
    },
    async history(range = "1h") {
      await load();
      return bucketHistory(points, range, now());
    },
  };
}
