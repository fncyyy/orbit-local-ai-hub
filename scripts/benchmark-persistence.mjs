// Local disposable benchmark; no backend, services or models are contacted.
// JSON bytes count the replaced files. SQLite bytes count appended WAL frames
// plus one estimated checkpoint write per distinct page. Excludes metadata,
// shared-memory writes, filesystem caching and physical write amplification.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { createStore } from "../agent/store.mjs";
import { sqlitePath } from "../agent/sqlite-database.mjs";

const directory = await mkdtemp(join(tmpdir(), "orbit-persistence-benchmark-"));
const databases = [];
class TrackedDatabase extends DatabaseSync {
  constructor(path) { super(path); databases.push(this); }
}
const logger = { warn: () => {} };
const runs = Array.from({ length: 80 }, (_, index) => ({ id: `run-${index}`, results: [{ response: "x".repeat(256 * 1024) }] }));
const answerBytes = runs.reduce((total, run) => total + Buffer.byteLength(run.results[0].response), 0);
const results = [];
try {
  for (const backend of ["JSON", "SQLite"]) {
    const path = join(directory, `${backend.toLowerCase()}.json`);
    const loadSqlite = backend === "JSON" ? async () => { throw new Error("simulate unavailable SQLite"); } : async () => ({ DatabaseSync: TrackedDatabase });
    const store = createStore(path, { loadSqlite, logger });
    await store.update((state) => { state.benchmarkRuns = runs; state.healthObservedAt = "initial"; });
    const db = databases.at(-1);
    if (backend === "SQLite") db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint=0;");
    let bytesWritten = 0;
    const started = performance.now();
    for (let index = 0; index < 200; index++) {
      await store.update((state) => { state.healthObservedAt = `checkpoint-${index}`; });
      if (backend === "JSON") bytesWritten += (await stat(path)).size;
    }
    const updateMs = performance.now() - started;
    let checkpointMs = 0;
    if (backend === "SQLite") {
      const wal = await readFile(`${sqlitePath(path)}-wal`);
      const pageSize = wal.readUInt32BE(8);
      const pages = new Set();
      for (let offset = 32; offset + 24 + pageSize <= wal.length; offset += 24 + pageSize) pages.add(wal.readUInt32BE(offset));
      bytesWritten = wal.length + pages.size * pageSize;
      const checkpointStarted = performance.now();
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      checkpointMs = performance.now() - checkpointStarted;
    }
    results.push({ backend, updates: 200, answerBytes, updateMs: Math.round(updateMs), checkpointMs: Math.round(checkpointMs), bytesWritten });
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform, measurement: "Logical file writes; SQLite includes estimated checkpoint page writes. Initialization excluded.", results }, null, 2));
} finally {
  for (const db of databases) db.close();
  await rm(directory, { recursive: true, force: true });
}
