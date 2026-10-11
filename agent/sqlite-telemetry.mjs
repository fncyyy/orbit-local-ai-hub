import { initializeFromJson, openDatabase, protectDatabase, transaction } from "./sqlite-database.mjs";

export async function createSqliteTelemetry({
  path,
  jsonPath,
  DatabaseSync,
  compact,
  now,
  retention,
  interval,
  minute,
  logger,
}) {
  const db = await openDatabase(path, DatabaseSync);
  try {
    const insert = db.prepare(
      "INSERT INTO telemetry_samples (at, json) VALUES (?, ?) ON CONFLICT(at) DO UPDATE SET json=excluded.json",
    );
    const read = () =>
      db
        .prepare("SELECT json FROM telemetry_samples ORDER BY at")
        .all()
        .map(({ json }) => JSON.parse(json));
    await initializeFromJson({
      db,
      path: jsonPath,
      marker: "telemetry",
      normalize: (saved) => compact(saved.points ?? [], now()),
      fallback: { points: [] },
      logger,
      write: (points) => {
        for (const point of points) insert.run(point.at, JSON.stringify(point));
      },
      read,
    });
    const prune = db.prepare("DELETE FROM telemetry_samples WHERE at < ? OR at > ?");
    protectDatabase(path);
    return {
      points: compact(read(), now()),
      save(point, at) {
        transaction(db, () => {
          if (point) insert.run(point.at, JSON.stringify(point));
          prune.run(minute(at) - retention + interval, minute(at));
          protectDatabase(path);
        });
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
