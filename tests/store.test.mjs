import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { sqlitePath } from "../agent/sqlite-database.mjs";
import { createStore } from "../agent/store.mjs";

test("persists Orbit experiments and preserves default suites", async () => {
  const directory = await mkdtemp(join(os.tmpdir(), "orbit-store-"));
  const pathname = join(directory, "orbit-state.json");
  const store = createStore(pathname);

  const initial = await store.load();
  assert.equal(initial.benchmarkSuites.length > 0, true);
  assert.deepEqual(initial.experiments, []);

  await store.update((state) => {
    state.experiments.push({ id: "example", prompt: "hello", response: "world" });
  });

  const persisted = await store.load();
  assert.equal(persisted.experiments[0].id, "example");
  const db = new DatabaseSync(sqlitePath(pathname));
  try { assert.equal(JSON.parse(db.prepare("SELECT json FROM state_fields WHERE key = ?").get("version").json), 5); }
  finally { db.close(); }
});

test("upgrades existing built-in suites to the 4096-token generation profiles without restoring deleted suites", async () => {
  const directory = await mkdtemp(join(os.tmpdir(), "orbit-store-generation-migration-"));
  const pathname = join(directory, "orbit-state.json");
  await writeFile(pathname, JSON.stringify({ version: 2, benchmarkSuites: [{ id: "mmlu-pro-cross-domain-v1", builtIn: true, tests: [{ id: "old" }] }] }));

  const migrated = await createStore(pathname).load();
  assert.equal(migrated.benchmarkSuites.length, 1);
  assert.equal(migrated.benchmarkSuites[0].generation.maxTokens, 4096);
  assert.equal(migrated.benchmarkSuites[0].generation.reasoning, "on");
  assert.equal(migrated.benchmarkSuites[0].tests.length, 6);
});

test("migrates the smoke test once and preserves an intentionally empty suite list", async () => {
  const directory = await mkdtemp(join(os.tmpdir(), "orbit-store-migration-"));
  const pathname = join(directory, "orbit-state.json");
  await writeFile(pathname, JSON.stringify({ version: 1, benchmarkSuites: [{ id: "quick-smoke", tests: [{ id: "easy" }] }] }));
  const store = createStore(pathname);

  const migrated = await store.load();
  assert.deepEqual(migrated.benchmarkSuites.map((suite) => suite.id), ["mmlu-pro-cross-domain-v1", "ifeval-strict-v1"]);

  await store.update((state) => { state.benchmarkSuites = []; });
  assert.deepEqual((await store.load()).benchmarkSuites, []);
});
