import { initializeFromJson, openDatabase, protectDatabase, transaction } from "./sqlite-database.mjs";

// Prefix namespaces and duplicate occurrences keep arbitrary/absent ids from
// colliding. Anonymous items use positions, matching their JSON array identity.
export function stateSnapshot(state, previous) {
  const fields = new Map();
  const collections = new Map();
  const committed = {};
  for (const [key, value] of Object.entries(state)) {
    if (Array.isArray(value)) {
      const occurrences = new Map();
      const rows = new Map();
      const items = Array.from(value, (item, position) => {
        const id = typeof item?.id === "string" ? item.id : null;
        const occurrence = occurrences.get(id) ?? 0;
        occurrences.set(id, occurrence + 1);
        const rowKey = JSON.stringify(id === null ? ["position", position] : ["id", id, occurrence]);
        const json = JSON.stringify(item) ?? "null";
        const old = previous?.collections.get(key)?.get(rowKey);
        const saved = old?.json === json ? old.value : JSON.parse(json);
        rows.set(rowKey, { position, json, value: saved });
        return saved;
      });
      Object.defineProperty(committed, key, { value: items, enumerable: true, writable: true, configurable: true });
      collections.set(key, rows);
    } else {
      const json = JSON.stringify(value);
      if (json !== undefined) {
        fields.set(key, json);
        Object.defineProperty(committed, key, {
          value: previous?.fields.get(key) === json ? previous.committed[key] : JSON.parse(json),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
  }
  return { fields, collections, committed };
}

export function readState(db) {
  const state = Object.fromEntries(
    db
      .prepare("SELECT key, json FROM state_fields")
      .all()
      .map(({ key, json }) => [key, JSON.parse(json)]),
  );
  for (const { collection } of db.prepare("SELECT collection FROM state_collections").all()) {
    Object.defineProperty(state, collection, {
      value: db
        .prepare("SELECT json FROM state_items WHERE collection = ? ORDER BY position")
        .all(collection)
        .map(({ json }) => JSON.parse(json)),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return state;
}

function stateWriter(db) {
  const insertCollection = db.prepare("INSERT INTO state_collections (collection) VALUES (?)");
  const deleteCollection = db.prepare("DELETE FROM state_collections WHERE collection = ?");
  const upsertField = db.prepare(
    "INSERT INTO state_fields (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json=excluded.json",
  );
  const deleteField = db.prepare("DELETE FROM state_fields WHERE key = ?");
  const insert = db.prepare("INSERT INTO state_items (collection, id, position, json) VALUES (?, ?, ?, ?)");
  const change = db.prepare("UPDATE state_items SET position = ?, json = ? WHERE collection = ? AND id = ?");
  const reorder = db.prepare("UPDATE state_items SET position = ? WHERE collection = ? AND id = ?");
  const remove = db.prepare("DELETE FROM state_items WHERE collection = ? AND id = ?");
  return (before, after) => {
    for (const key of before.fields.keys()) if (!after.fields.has(key)) deleteField.run(key);
    for (const [key, json] of after.fields) if (before.fields.get(key) !== json) upsertField.run(key, json);
    for (const [collection, rows] of before.collections) {
      const next = after.collections.get(collection);
      for (const id of rows.keys()) if (!next?.has(id)) remove.run(collection, id);
      if (!next) deleteCollection.run(collection);
    }
    for (const [collection, rows] of after.collections) {
      const previous = before.collections.get(collection);
      if (!previous) insertCollection.run(collection);
      for (const [id, row] of rows) {
        const old = previous?.get(id);
        if (!old) insert.run(collection, id, row.position, row.json);
        else if (old.json !== row.json) change.run(row.position, row.json, collection, id);
        else if (old.position !== row.position) reorder.run(row.position, collection, id);
      }
    }
  };
}

export async function createSqliteState({ path, jsonPath, DatabaseSync, normalize, fallback, logger }) {
  const db = await openDatabase(path, DatabaseSync);
  try {
    const write = stateWriter(db);
    await initializeFromJson({
      db,
      path: jsonPath,
      marker: "state",
      normalize,
      fallback,
      logger,
      write: (state) => write(stateSnapshot({}), stateSnapshot(state)),
      read: () => readState(db),
    });
    // Preserve the existing version migrations for databases from older Orbit.
    const disk = stateSnapshot(readState(db));
    let snapshot = stateSnapshot(normalize(disk.committed));
    transaction(db, () => write(disk, snapshot));
    protectDatabase(path);
    return {
      load: () => structuredClone(snapshot.committed),
      save(state) {
        const next = stateSnapshot(normalize(state), snapshot);
        transaction(db, () => {
          write(snapshot, next);
          protectDatabase(path);
        });
        snapshot = next;
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
