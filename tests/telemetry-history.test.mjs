import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactHistory, createTelemetryHistory, downsampleHistory, historyValues, MINUTE, RETENTION } from "../agent/telemetry-history.mjs";
import { DatabaseSync } from "node:sqlite";
import { sqlitePath } from "../agent/sqlite-database.mjs";
import { mayPollSlots } from "../agent/idle-policy.mjs";
import { cachedSampler, gpuMeasurement, optionalMeasurement } from "../agent/telemetry.mjs";

test("clearing a host sampler immediately detaches both cached and in-flight readings", async () => {
  const calls = Array.from({ length: 4 }, () => Promise.withResolvers());
  let samples = 0;
  const read = cachedSampler(() => calls[samples++].promise, 800, () => 1000);
  const first = read();
  read.clear();
  const second = read();
  calls[0].resolve("first");
  assert.equal(await first, "first");
  const shared = read();
  calls[1].resolve("second");
  assert.equal(await second, "second");
  assert.equal(await shared, "second");
  assert.equal(samples, 2);
  read.clear();
  const slow = read();
  read.clear();
  const fresh = read();
  calls[3].resolve("fresh");
  assert.equal(await fresh, "fresh");
  calls[2].resolve("outdated");
  assert.equal(await slow, "outdated");
  assert.equal(await read(), "fresh");
  assert.equal(samples, 4);
});

test("telemetry keeps actual readings within the current minute and skips malformed or future samples", () => {
  const now = 10 * MINUTE + 13500;
  const points = [null, { at: now - 100, values: { cpuPercent: 0 } }, { at: now + 100, values: { cpuPercent: 99 } }];
  const reading = downsampleHistory(points, "1h", now).points.at(-1);
  assert.equal(reading.at, 10 * MINUTE);
  assert.equal(reading.values.cpuPercent.avg, 0);
});

test("a clock rollback during sampling cannot send future readings to notifications or energy history", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "orbit-history-clock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = 10 * MINUTE;
  const observed = [];
  const history = createTelemetryHistory({
    path: join(directory, "history.json"),
    now: () => now,
    sample: async () => {
      now = 8 * MINUTE;
      return { cpuPercent: 50 };
    },
    onSample: (point) => observed.push(point.at),
  });
  await history.observe();
  assert.deepEqual(observed, []);
  await history.observe();
  assert.deepEqual(observed, [8 * MINUTE]);
});

test("unavailable host measurements remain null instead of failing the entire host sample", () => {
  assert.equal(optionalMeasurement(() => { throw Object.assign(new Error("Sandbox"), { code: "EPERM" }); }), null);
  assert.equal(optionalMeasurement(() => NaN), null);
  assert.equal(optionalMeasurement(() => 0), 0);
});

test("nvidia-smi missing, unsupported and nonnumeric values remain null; real zero stays zero", () => {
  for (const value of [undefined, "", " ", "N/A", "[Not Supported]", "NaN", "Infinity"]) assert.equal(gpuMeasurement(value), null);
  assert.equal(gpuMeasurement("0"), 0); assert.equal(gpuMeasurement(" 83.5 "), 83.5);
});

test("history keeps missing GPU fields null, aggregates available devices, and never invents speed", () => {
  assert.deepEqual(Object.values(historyValues(null)), Array(10).fill(null));
  const values = historyValues({ gpu: [
    { memoryUsedMiB: 1000, memoryTotalMiB: 2000, temperatureC: 70, utilization: 10, powerDrawW: 30 },
    { memoryUsedMiB: 500, memoryTotalMiB: 1000, temperatureC: 80, utilization: 30, powerDrawW: null },
  ], cpu: { percent: 0 }, memory: { percent: 50 }, disk: { percent: 60 } }, [{ percent: 70 }, { percent: 80 }]);
  assert.equal(values.gpuMemoryUsedMiB, 1500); assert.equal(values.gpuMemoryTotalMiB, 3000);
  assert.equal(values.gpuTemperatureC, 80); assert.equal(values.gpuUtilization, 20);
  assert.equal(values.gpuPowerW, null); assert.equal(values.cpuPercent, 0); assert.equal(values.modelDiskPercent, 80);
  assert.equal(values.generationTokensPerSecond, null);
  assert.equal(historyValues({}, [{ percent: 80 }, {}]).modelDiskPercent, null);
});

test("retention compacts to seven days of minutes, normalizes missing values, and bounds the archive", () => {
  const now = 20000 * MINUTE;
  const points = Array.from({ length: 12000 }, (_, index) => ({ at: now - (11999 - index) * MINUTE, values: { cpuPercent: index % 100 } }));
  points.push({ at: now, values: { cpuPercent: 25, memoryPercent: NaN } });
  points.push({ at: now + MINUTE, values: { cpuPercent: 90 } });
  const compacted = compactHistory(points, now);
  assert.equal(compacted.length, 10080); assert.equal(compacted[0].at, now - RETENTION + MINUTE);
  assert.equal(compacted.at(-1).values.cpuPercent, 25); assert.equal(compacted.at(-1).values.memoryPercent, null);
  assert.ok(Buffer.byteLength(JSON.stringify(compacted)) < 5 * 1024 * 1024);
});

test("downsampling returns min/avg/max in at most 360 buckets, preserving partial values and explicit gaps", () => {
  const now = 20000 * MINUTE;
  const points = Array.from({ length: 10080 }, (_, index) => ({ at: now - (10079 - index) * MINUTE, values: { cpuPercent: index % 10, memoryPercent: 50 } }));
  for (const range of ["1h", "6h", "24h", "7d"]) {
    const result = downsampleHistory(points, range, now);
    assert.ok(result.points.length <= 360);
    assert.equal(result.points.at(-1).values.memoryPercent.avg, 50);
    assert.equal(result.points.at(-1).values.memoryPercent.complete, true);
  }
  const result = downsampleHistory(points, "7d", now);
  assert.deepEqual(result.points[0].values.cpuPercent, { min: 0, avg: 118 / 28, max: 9, count: 28, complete: true });
  points.splice(-2, 1);
  const gap = downsampleHistory(points, "24h", now).points.at(-1);
  assert.equal(gap.gap, true); assert.equal(gap.values.memoryPercent.complete, false); assert.equal(gap.values.memoryPercent.avg, 50);
  const empty = downsampleHistory([], "1h", now);
  assert.equal(empty.points.at(-1).values.cpuPercent.avg, null);
  assert.throws(() => downsampleHistory([], "bogus", now), { status: 400 });
});

test("history persists privately, compacts on write, survives restart with a gap, and records failed sampling as null", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "orbit-history-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "history.json"); let now = 20000 * MINUTE; let samples = 0;
  await writeFile(path, JSON.stringify({ points: [{ at: now - RETENTION, values: { cpuPercent: 42 } }, { at: now - MINUTE, values: { cpuPercent: 20 } }] }), { mode: 0o644 });
  const history = createTelemetryHistory({ path, now: () => now, sample: async () => { samples++; return { cpuPercent: 30 }; } });
  await Promise.all([history.observe(), history.observe()]); await history.observe();
  assert.equal(samples, 1); assert.equal((await stat(sqlitePath(path))).mode & 0o777, 0o600);
  let saved = readHistory(path); assert.equal(saved.points.length, 2); assert.equal(saved.points.at(-1).gap, true);
  now += MINUTE; await history.observe();
  assert.equal((await history.history()).points.at(-1).values.cpuPercent.complete, true);
  const restart = createTelemetryHistory({ path, now: () => now, sample: async () => ({ cpuPercent: 40 }) });
  await restart.observe(); assert.equal((await restart.history()).points.at(-1).gap, true);
  now += 4 * MINUTE;
  const failed = createTelemetryHistory({ path, now: () => now, sample: async () => { throw new Error("No GPU"); } });
  await failed.observe();
  const last = (await failed.history()).points.slice(-5);
  assert.equal(last[1].values.cpuPercent.avg, null); assert.equal(last.at(-1).values.cpuPercent.avg, null);
  saved = readHistory(path); assert.equal(saved.points.length, 4);
});

test("background history only uses host samplers while the native model sleeps", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "orbit-idle-history-")); t.after(() => rm(directory, { recursive: true, force: true }));
  let hostSamples = 0; let modelPolls = 0; let now = MINUTE;
  const history = createTelemetryHistory({ path: join(directory, "history.json"), now: () => now, sample: async () => {
    hostSamples++;
    if (mayPollSlots({ props: { is_sleeping: true }, active: false, sleepEnabled: true })) modelPolls++;
    return historyValues({ cpu: { percent: 1 } });
  } });
  await history.observe(); now += MINUTE; await history.observe(); await history.history("7d");
  assert.equal(hostSamples, 2); assert.equal(modelPolls, 0);
  assert.equal((await history.history()).points.at(-1).values.generationTokensPerSecond.avg, null);
});

function readHistory(path) {
  const db = new DatabaseSync(sqlitePath(path));
  try { return { points: db.prepare("SELECT json FROM telemetry_samples ORDER BY at").all().map(({ json }) => JSON.parse(json)) }; }
  finally { db.close(); }
}
