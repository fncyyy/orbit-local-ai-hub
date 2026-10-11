import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createStore } from "../agent/store.mjs";
import { sqlitePath } from "../agent/sqlite-database.mjs";
import { createTelemetryHistory, compactHistory, downsampleHistory, MINUTE, RETENTION } from "../agent/telemetry-history.mjs";
import { createSettingsRestore } from "../agent/settings-restore.mjs";
import { exportBackup } from "../agent/config-backup.mjs";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "orbit-sqlite-"));
  const databases = [];
  class TrackedDatabase extends DatabaseSync {
    constructor(path) { super(path); databases.push(this); }
  }
  t.after(async () => {
    for (const db of databases) { try { db.close(); } catch { /* Initialization may have closed it. */ } }
    await rm(directory, { recursive: true, force: true });
  });
  const path = join(directory, "state.json");
  const options = { loadSqlite: async () => ({ DatabaseSync: TrackedDatabase }) };
  return { directory, path, options, store: createStore(path, options), databases };
}

const auditSql = `
  CREATE TABLE writes (kind TEXT, collection TEXT, id TEXT, jsonChanged INTEGER);
  CREATE TRIGGER item_insert AFTER INSERT ON state_items BEGIN INSERT INTO writes VALUES ('insert', NEW.collection, NEW.id, 1); END;
  CREATE TRIGGER item_update AFTER UPDATE ON state_items BEGIN INSERT INTO writes VALUES ('update', NEW.collection, NEW.id, OLD.json != NEW.json); END;
  CREATE TRIGGER item_delete AFTER DELETE ON state_items BEGIN INSERT INTO writes VALUES ('delete', OLD.collection, OLD.id, 0); END;
  CREATE TRIGGER field_insert AFTER INSERT ON state_fields BEGIN INSERT INTO writes VALUES ('field', NEW.key, NULL, 1); END;
  CREATE TRIGGER field_update AFTER UPDATE ON state_fields BEGIN INSERT INTO writes VALUES ('field', NEW.key, NULL, 1); END;
  CREATE TRIGGER field_delete AFTER DELETE ON state_fields BEGIN INSERT INTO writes VALUES ('delete-field', OLD.key, NULL, 0); END;
`;

test("imports every collection and scalar, verifies round-trip, archives JSON, and ignores a later stale JSON", async (t) => {
  const { path, directory, options, store, databases } = await fixture(t);
  const defaults = await createStore(join(directory, "defaults.json"), options).load();
  const source = { ...defaults, benchmarkSuites: [], presets: [{ id: "p", settings: { context: 8192 } }],
    benchmarkRuns: [{ id: "run", answers: [{ response: "private" }] }], experiments: [{ id: "new" }, { id: "old" }],
    launchJobs: [{ id: "launch" }], downloadJobs: [{ id: "download" }], tuningJobs: [{ id: "tune" }], checkRuns: [{ id: "check" }], checkPacks: [],
    healthEvents: [{ id: "event" }], healthSnapshot: { services: [], disks: [] }, activeInferenceServiceId: "llama-cpp",
    anonymous: [null, "value", { id: 7 }, { id: "same", n: 1 }, { id: "same", n: 2 }, { id: "position:0" }], empty: [], flag: false };
  await writeFile(path, JSON.stringify(source));
  assert.deepEqual(await store.load(), source);
  assert.equal(store.path, path);
  await assert.rejects(stat(path), { code: "ENOENT" });
  const archive = (await readdir(directory)).find((name) => /^state\.migrated-.*\.json$/.test(name));
  assert.ok(archive); assert.deepEqual(JSON.parse(await readFile(join(directory, archive), "utf8")), source);
  const clone = await store.load(); clone.presets[0].settings.context = 1; clone.anonymous.pop();
  assert.deepEqual(await store.load(), source, "load must not expose cache references");
  await store.update((state) => { state.experiments.reverse(); state.anonymous.unshift({ anonymous: true }); state.activeInferenceServiceId = null; });
  const committed = await store.load();
  databases.at(-1).close();
  await writeFile(path, "invalid stale JSON");
  const warnings = [];
  const restart = createStore(path, { ...options, logger: { warn: (message) => warnings.push(message) } });
  assert.deepEqual(await restart.load(), committed);
  assert.equal(warnings.length, 1); assert.match(warnings[0], /ignoring.*SQLite is authoritative/);
  assert.equal(await readFile(path, "utf8"), "invalid stale JSON");
});

test("failed import verification rolls back and leaves the JSON intact for a successful retry", async (t) => {
  const { path, directory, options } = await fixture(t);
  const source = JSON.stringify({ version: 5, presets: [{ id: "safe" }], benchmarkSuites: [] });
  await writeFile(path, source);
  class BrokenReader extends DatabaseSync {
    prepare(sql) {
      if (sql === "SELECT key, json FROM state_fields") return { all: () => [{ key: "version", json: "999" }] };
      return super.prepare(sql);
    }
  }
  const broken = createStore(path, { loadSqlite: async () => ({ DatabaseSync: BrokenReader }) });
  await assert.rejects(broken.load(), /Unable to initialize SQLite.*round-trip verification failed/);
  assert.equal(await readFile(path, "utf8"), source);
  assert.equal((await readdir(directory)).some((name) => name.includes("migrated")), false);
  const db = new DatabaseSync(sqlitePath(path));
  try { assert.equal(db.prepare("SELECT count(*) AS n FROM state_items").get().n, 0); assert.equal(db.prepare("SELECT count(*) AS n FROM persistence_meta").get().n, 0); }
  finally { db.close(); }
  assert.equal((await createStore(path, options).load()).presets[0].id, "safe");
});

test("malformed JSON fails clearly without renaming or overwriting the source", async (t) => {
  const { store, path } = await fixture(t);
  await writeFile(path, "{invalid");
  await assert.rejects(store.load(), /Unable to initialize SQLite/);
  assert.equal(await readFile(path, "utf8"), "{invalid");
});

test("rename failure retains JSON and a pending import retries without duplicating rows", async (t) => {
  const { path, options, store, databases } = await fixture(t);
  await writeFile(path, JSON.stringify({ version: 5, benchmarkSuites: [], presets: [{ id: "p" }] }));
  // Make the chosen archive destination a directory so rename fails after
  // the verified import commits, independently of permissions/root runners.
  class RenameFailure extends DatabaseSync {
    prepare(sql) {
      const statement = super.prepare(sql);
      if (sql.startsWith("INSERT OR REPLACE INTO persistence_meta")) return { run(key, json) {
        const result = statement.run(key, json);
        if (json !== '"ready"') mkdirSync(JSON.parse(json).archive);
        return result;
      } };
      return statement;
    }
  }
  await assert.rejects(createStore(path, { loadSqlite: async () => ({ DatabaseSync: RenameFailure }) }).load(), /Unable to initialize SQLite/);
  assert.ok(await readFile(path, "utf8"));
  const db = new DatabaseSync(sqlitePath(path));
  const { archive } = JSON.parse(db.prepare("SELECT json FROM persistence_meta WHERE key = 'state'").get().json); db.close();
  await rm(archive, { recursive: true });
  assert.equal((await store.load()).presets.length, 1);
  databases.at(-1).close();
  assert.equal((await createStore(path, options).load()).presets.length, 1);
});

test("only inserted, changed, deleted or reordered rows are written; no-op writes nothing", async (t) => {
  const { store, databases } = await fixture(t);
  await store.update((state) => {
    state.benchmarkSuites = [];
    state.benchmarkRuns = [{ id: "big", answer: "answer".repeat(100000) }];
    state.experiments = [{ id: "first", value: 1 }, { id: "second", value: 2 }];
  });
  const db = databases[0]; db.exec(auditSql);
  await store.update((state) => { state.healthObservedAt = "now"; state.healthEvents = [{ id: "event" }]; });
  assert.deepEqual(db.prepare("SELECT collection FROM writes ORDER BY collection").all().map((row) => row.collection), ["healthEvents", "healthObservedAt"]);
  db.exec("DELETE FROM writes");
  await store.update(() => {});
  assert.equal(db.prepare("SELECT count(*) AS n FROM writes").get().n, 0);
  await store.update((state) => { state.experiments.reverse(); });
  assert.deepEqual(db.prepare("SELECT kind, jsonChanged FROM writes").all().map((row) => ({ ...row })), [{ kind: "update", jsonChanged: 0 }, { kind: "update", jsonChanged: 0 }]);
  db.exec("DELETE FROM writes");
  await store.update((state) => { state.experiments[0].value = 3; state.experiments.pop(); state.experiments.unshift({ id: "new", value: 4 }); delete state.healthObservedAt; });
  const writes = db.prepare("SELECT kind, collection FROM writes").all().map((row) => [row.kind, row.collection]);
  assert.deepEqual(writes.sort(), [["delete", "experiments"], ["delete-field", "healthObservedAt"], ["insert", "experiments"], ["update", "experiments"]].sort());
  assert.deepEqual((await store.load()).experiments.map((item) => item.id), ["new", "second"]);
});

test("mutator and database exceptions preserve cache/disk; updates serialize and recover after failure", async (t) => {
  const { store, path, options, databases } = await fixture(t);
  await store.update((state) => { state.counter = 0; state.experiments = []; });
  const before = await store.load();
  await assert.rejects(store.update((state) => { state.counter = 99; throw new Error("mutator failed"); }), /mutator failed/);
  assert.deepEqual(await store.load(), before);
  assert.deepEqual(await createStore(path, options).load(), before);
  const db = databases[0];
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON state_items WHEN NEW.collection = 'experiments' BEGIN SELECT RAISE(ABORT, 'injected write failure'); END");
  await assert.rejects(store.update((state) => { state.counter = 9; state.experiments.push({ id: "fail" }); }), /injected write failure/);
  assert.deepEqual(await store.load(), before);
  assert.deepEqual(await createStore(path, options).load(), before);
  db.exec("DROP TRIGGER fail");
  let release; let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const first = store.update(async (state) => { entered(); await gate; state.counter++; return "first"; });
  await started;
  const second = store.update((state) => { state.counter++; return "second"; });
  assert.equal((await store.load()).counter, 0, "uncommitted mutation remains invisible");
  release(); assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);
  let retained;
  await store.update((state) => { retained = state; state.counter++; });
  retained.counter = -1;
  assert.equal((await store.load()).counter, 3);
  assert.deepEqual(await createStore(path, options).load(), await store.load());
});

test("creates nested directories and private database, WAL and SHM with the required pragmas", async (t) => {
  const { directory, options, databases } = await fixture(t);
  const path = join(directory, "nested", "archive.json");
  await createStore(path, options).update((state) => { state.presets.push({ id: "p" }); });
  for (const suffix of ["", "-wal", "-shm"]) assert.equal((await stat(`${sqlitePath(path)}${suffix}`)).mode & 0o777, 0o600);
  const db = databases[0];
  assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
  assert.equal(db.prepare("PRAGMA synchronous").get().synchronous, 1);
  assert.equal(db.prepare("PRAGMA busy_timeout").get().timeout, 5000);
  for (const suffix of ["", "-wal", "-shm"]) await chmod(`${sqlitePath(path)}${suffix}`, 0o644);
  await createStore(path, options).load();
  for (const suffix of ["", "-wal", "-shm"]) assert.equal((await stat(`${sqlitePath(path)}${suffix}`)).mode & 0o777, 0o600);
});

test("JSON fallback retains reread/atomic rewrite behavior and emits one warning for state and history", async (t) => {
  const { directory, path } = await fixture(t);
  const warnings = [];
  const loadSqlite = async () => { throw new Error("missing node:sqlite"); };
  const logger = { warn: (message) => warnings.push(message) };
  const store = createStore(path, { loadSqlite, logger });
  await store.update((state) => { state.presets.push({ id: "json" }); });
  const saved = JSON.parse(await readFile(path, "utf8")); assert.equal(saved.presets[0].id, "json");
  saved.flag = "external"; await writeFile(path, JSON.stringify(saved));
  await store.update((state) => { state.counter = 1; });
  assert.equal((await store.load()).flag, "external");
  const historyPath = join(directory, "history.json");
  const history = createTelemetryHistory({ path: historyPath, now: () => MINUTE, sample: async () => ({ cpuPercent: 1 }), loadSqlite, logger });
  await history.observe(); await history.history();
  assert.equal(JSON.parse(await readFile(historyPath, "utf8")).points.length, 1);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(historyPath)).mode & 0o777, 0o600);
  await assert.rejects(stat(sqlitePath(path)), { code: "ENOENT" });
  assert.equal(warnings.length, 1); assert.match(warnings[0], /node:sqlite.*whole-file JSON.*22\.13/);
});

test("SQLite telemetry matches JSON retention, restart gaps, failures and every downsample range in the shared database", async (t) => {
  const { directory, path, options, store, databases } = await fixture(t);
  await store.update((state) => { state.presets = [{ id: "preserved" }]; });
  let now = 20000 * MINUTE;
  const points = Array.from({ length: 10100 }, (_, index) => ({ at: now - (10099 - index) * MINUTE, gap: index % 91 === 0, values: { cpuPercent: index % 100 } }));
  points.push({ at: now, gap: false, values: { cpuPercent: 33 } }, { at: now + MINUTE, values: { cpuPercent: 90 } });
  const historyPath = join(directory, "telemetry-history.json");
  const fallbackPath = join(directory, "fallback.json");
  await writeFile(historyPath, JSON.stringify({ version: 1, points }));
  await writeFile(fallbackPath, JSON.stringify({ version: 1, points }));
  const common = { now: () => now, sample: async () => ({ cpuPercent: 40 }) };
  const sqliteOptions = { path: historyPath, databasePath: sqlitePath(path), ...common, ...options };
  const jsonOptions = { path: fallbackPath, ...common, loadSqlite: async () => { throw new Error("missing"); } };
  let sqlite = createTelemetryHistory(sqliteOptions); let json = createTelemetryHistory(jsonOptions);
  for (const advance of [0, MINUTE, 4 * MINUTE, RETENTION + MINUTE]) {
    now += advance;
    await Promise.all([sqlite.observe(), json.observe()]);
    for (const range of ["1h", "6h", "24h", "7d"]) assert.deepEqual(await sqlite.history(range), await json.history(range));
    if (advance === MINUTE) { sqlite = createTelemetryHistory(sqliteOptions); json = createTelemetryHistory(jsonOptions); }
  }
  const failedSample = async () => { throw new Error("no GPU"); };
  now += MINUTE;
  sqlite = createTelemetryHistory({ ...sqliteOptions, sample: failedSample }); json = createTelemetryHistory({ ...jsonOptions, sample: failedSample });
  await Promise.all([sqlite.observe(), json.observe()]);
  assert.deepEqual(await sqlite.history(), await json.history());
  const db = databases[0];
  assert.equal(db.prepare("SELECT count(*) AS n FROM telemetry_samples").get().n, 2);
  assert.equal((await store.load()).presets[0].id, "preserved");
  await assert.rejects(stat(historyPath), { code: "ENOENT" });
  assert.equal((await readdir(directory)).filter((name) => name.startsWith("telemetry-history.migrated-")).length, 1);
  const archived = (await readdir(directory)).find((name) => name.startsWith("telemetry-history.migrated-"));
  assert.deepEqual(JSON.parse(await readFile(join(directory, archived), "utf8")).points, points);
  assert.deepEqual(await createTelemetryHistory(sqliteOptions).history("7d"), await json.history("7d"));
});

test("telemetry writes only the observed minute and expired rows, preserving same-minute restart gaps", async (t) => {
  const { directory, path, options, databases } = await fixture(t);
  let now = 20000 * MINUTE;
  const points = compactHistory([{ at: now - RETENTION + MINUTE, values: { cpuPercent: 2 } }, { at: now, values: { cpuPercent: 5 } }], now);
  const historyPath = join(directory, "telemetry-history.json"); await writeFile(historyPath, JSON.stringify({ points }));
  const config = { path: historyPath, databasePath: sqlitePath(path), now: () => now, sample: async () => ({ cpuPercent: 9 }), ...options };
  const history = createTelemetryHistory(config);
  assert.deepEqual(await history.history(), downsampleHistory(points, "1h", now));
  const db = databases[0];
  db.exec(`CREATE TABLE sample_writes (kind TEXT, at INTEGER);
    CREATE TRIGGER sample_insert AFTER INSERT ON telemetry_samples BEGIN INSERT INTO sample_writes VALUES ('insert', NEW.at); END;
    CREATE TRIGGER sample_update AFTER UPDATE ON telemetry_samples BEGIN INSERT INTO sample_writes VALUES ('update', NEW.at); END;
    CREATE TRIGGER sample_delete AFTER DELETE ON telemetry_samples BEGIN INSERT INTO sample_writes VALUES ('delete', OLD.at); END;`);
  await history.observe(); await history.observe();
  assert.equal(db.prepare("SELECT count(*) AS n FROM sample_writes").get().n, 1);
  assert.equal((await history.history()).points.at(-1).gap, true);
  now += MINUTE; await history.observe();
  assert.deepEqual(db.prepare("SELECT kind FROM sample_writes").all().map((row) => row.kind), ["update", "insert", "delete"]);
  assert.equal((await history.history()).points.at(-1).gap, false);
});

test("telemetry import verification failure preserves JSON and rolls back samples", async (t) => {
  const { directory, path, options, store } = await fixture(t);
  await store.update((state) => { state.presets = [{ id: "safe" }]; });
  const historyPath = join(directory, "telemetry-history.json");
  const source = JSON.stringify({ points: [{ at: MINUTE, values: { cpuPercent: 5 } }] });
  await writeFile(historyPath, source);
  class BrokenTelemetryReader extends DatabaseSync {
    prepare(sql) {
      if (sql === "SELECT json FROM telemetry_samples ORDER BY at") return { all: () => [] };
      return super.prepare(sql);
    }
  }
  const config = { path: historyPath, databasePath: sqlitePath(path), now: () => MINUTE, sample: async () => ({ cpuPercent: 7 }) };
  await assert.rejects(createTelemetryHistory({ ...config, loadSqlite: async () => ({ DatabaseSync: BrokenTelemetryReader }) }).history(), /round-trip verification failed/);
  assert.equal(await readFile(historyPath, "utf8"), source);
  assert.deepEqual((await store.load()).presets, [{ id: "safe" }]);
  const db = new DatabaseSync(sqlitePath(path));
  try { assert.equal(db.prepare("SELECT count(*) AS n FROM telemetry_samples").get().n, 0); }
  finally { db.close(); }
  assert.equal((await createTelemetryHistory({ ...config, ...options }).history()).points.at(-1).values.cpuPercent.avg, 5);
});

test("telemetry discards a sample made future-dated by a clock change exactly like JSON", async (t) => {
  const { directory, options } = await fixture(t);
  const outputs = [];
  for (const sqlite of [true, false]) {
    let now = 20000 * MINUTE;
    const path = join(directory, `${sqlite ? "sqlite" : "json"}-clock.json`);
    const history = createTelemetryHistory({ path, now: () => now, sample: async () => { now -= 2 * MINUTE; return { cpuPercent: 5 }; },
      ...(sqlite ? options : { loadSqlite: async () => { throw new Error("missing"); } }) });
    await history.observe();
    outputs.push(await history.history());
  }
  assert.deepEqual(outputs[0], outputs[1]);
  assert.equal(outputs[0].points.at(-1).values.cpuPercent.count, 0);
});

test("SQLite settings restore preserves archives and journal recovery/export boundaries", async (t) => {
  const { store, options, path } = await fixture(t);
  await store.update((state) => { state.benchmarkRuns = [{ id: "run", answer: "saved" }]; state.judgeJobs = [{ id: "judge" }]; });
  let config = { modelDirectories: [], recording: {} }; let intent = null;
  const backup = exportBackup(config, await store.load()).backup;
  backup.presets = [{ id: "restored" }];
  const restore = createSettingsRestore({ store, getConfig: () => config, persistConfig: async (next) => { config = next; },
    journal: { read: async () => intent, write: async (next) => { intent = next; }, clear: async () => { intent = null; } } });
  await restore.apply(backup);
  assert.equal(intent, null); assert.equal(restore.busy(), false);
  intent = { backup: { ...backup, presets: [{ id: "recovered" }] } };
  await restore.recover();
  const saved = await createStore(path, options).load();
  assert.equal(saved.presets[0].id, "recovered"); assert.deepEqual(saved.benchmarkRuns, [{ id: "run", answer: "saved" }]); assert.deepEqual(saved.judgeJobs, [{ id: "judge" }]);
  assert.equal(intent, null);
  assert.deepEqual(Object.keys(exportBackup(config, { ...saved, presets: [] }).backup).sort(), ["benchmarkSuites", "format", "modelDirectories", "presets", "recording", "version"]);
});
