import { chmodSync } from "node:fs";
import { access, mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

let sqliteImport;
let warned = false;
export const loadSqlite = () => (sqliteImport ??= import("node:sqlite"));

export function sqlitePath(jsonPath) {
  const path = resolve(jsonPath);
  return `${path.slice(0, path.length - extname(path).length)}.sqlite`;
}

export async function sqliteSupport(loader = loadSqlite, logger = console) {
  try {
    const { DatabaseSync } = await loader();
    if (typeof DatabaseSync !== "function") throw new Error("DatabaseSync unavailable");
    return DatabaseSync;
  } catch {
    if (!warned) {
      warned = true;
      logger.warn(
        "Orbit: node:sqlite is unavailable; using whole-file JSON persistence. Upgrade to Node.js 22.13 or newer.",
      );
    }
    return null;
  }
}

export function protectDatabase(path) {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      chmodSync(file, 0o600);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export async function openDatabase(path, DatabaseSync) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // SQLite inherits the database's mode for its WAL/shared-memory files. Create
  // it privately before SQLite opens it, including under a permissive umask.
  try {
    const file = await open(path, "wx", 0o600);
    await file.close();
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  protectDatabase(path);
  let db;
  try {
    db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
    db.exec(`
      CREATE TABLE IF NOT EXISTS persistence_meta (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_fields (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state_collections (collection TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS state_items (
        collection TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL, json TEXT NOT NULL,
        PRIMARY KEY (collection, id)
      );
      CREATE INDEX IF NOT EXISTS state_order ON state_items(collection, position);
      CREATE TABLE IF NOT EXISTS telemetry_samples (at INTEGER PRIMARY KEY, json TEXT NOT NULL);
    `);
    protectDatabase(path);
    return db;
  } catch (error) {
    db?.close();
    throw new Error(`Unable to open SQLite database ${path}: ${error.message}`, { cause: error });
  }
}

export function transaction(db, operation) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

async function existingJson(path) {
  try {
    return { value: JSON.parse(await readFile(path, "utf8")) };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// A pending marker makes a crash/rename failure after COMMIT retryable. No
// caller can update imported data until the original JSON has been archived.
export async function initializeFromJson({ db, path, marker, normalize, write, read, fallback, logger = console }) {
  const metadata = db.prepare("SELECT json FROM persistence_meta WHERE key = ?");
  const setMetadata = db.prepare("INSERT OR REPLACE INTO persistence_meta (key, json) VALUES (?, ?)");
  let status = metadata.get(marker)?.json;
  try {
    if (!status) {
      const source = await existingJson(path);
      const state = normalize(source ? source.value : fallback);
      status = source
        ? JSON.stringify({
            archive: `${path.slice(0, path.length - extname(path).length)}.migrated-${new Date().toISOString()}.json`,
          })
        : '"ready"';
      transaction(db, () => {
        write(state);
        if (!isDeepStrictEqual(read(), state)) throw new Error("SQLite import round-trip verification failed");
        setMetadata.run(marker, status);
      });
    }
    if (status !== '"ready"') {
      const { archive } = JSON.parse(status);
      try {
        await rename(path, archive);
      } catch (error) {
        // A crash after rename but before marking ready leaves only the archive.
        if (error.code !== "ENOENT" || !(await existingJson(archive))) throw error;
      }
      setMetadata.run(marker, '"ready"');
    } else {
      // Do not parse a stale JSON file: the database is authoritative.
      try {
        await access(path);
        logger.warn(`Orbit: ignoring ${path}; SQLite is authoritative.`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  } catch (error) {
    throw new Error(
      `Unable to initialize SQLite from ${path}; the original JSON is retained if import or verification failed: ${error.message}`,
      { cause: error },
    );
  }
}
