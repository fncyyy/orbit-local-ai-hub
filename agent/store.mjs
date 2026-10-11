import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { BUILT_IN_BENCHMARK_SUITES } from "./benchmark-suites.mjs";
import { sqlitePath, sqliteSupport } from "./sqlite-database.mjs";
import { createSqliteState } from "./sqlite-state.mjs";

const defaultState = {
  version: 5,
  presets: [],
  experiments: [],
  benchmarkSuites: BUILT_IN_BENCHMARK_SUITES,
  benchmarkRuns: [],
  shootoutJobs: [],
  judgeJobs: [],
};

function normalizedState(value) {
  const incomingVersion = Number(value?.version) || 0;
  let benchmarkSuites = Array.isArray(value?.benchmarkSuites)
    ? value.benchmarkSuites
    : structuredClone(defaultState.benchmarkSuites);
  if (incomingVersion < 2) {
    benchmarkSuites = benchmarkSuites.filter((suite) => suite.id !== "quick-smoke");
    for (const suite of defaultState.benchmarkSuites)
      if (!benchmarkSuites.some((item) => item.id === suite.id)) benchmarkSuites.push(structuredClone(suite));
  }
  if (incomingVersion < 3) {
    const currentBuiltIns = new Map(defaultState.benchmarkSuites.map((suite) => [suite.id, suite]));
    benchmarkSuites = benchmarkSuites.map((suite) =>
      currentBuiltIns.has(suite.id) ? structuredClone(currentBuiltIns.get(suite.id)) : suite,
    );
  }
  return {
    ...structuredClone(defaultState),
    ...(value && typeof value === "object" ? value : {}),
    version: defaultState.version,
    presets: Array.isArray(value?.presets) ? value.presets : [],
    experiments: Array.isArray(value?.experiments) ? value.experiments : [],
    benchmarkSuites,
    benchmarkRuns: Array.isArray(value?.benchmarkRuns) ? value.benchmarkRuns : [],
    shootoutJobs: Array.isArray(value?.shootoutJobs) ? value.shootoutJobs : [],
    judgeJobs: Array.isArray(value?.judgeJobs) ? value.judgeJobs : [],
  };
}

export function createStore(pathname, { loadSqlite, logger = console } = {}) {
  const statePath = resolve(pathname);
  let mutationQueue = Promise.resolve();
  let backend;
  const ready = () =>
    (backend ??= sqliteSupport(loadSqlite, logger).then((DatabaseSync) =>
      DatabaseSync
        ? createSqliteState({
            path: sqlitePath(statePath),
            jsonPath: statePath,
            DatabaseSync,
            normalize: normalizedState,
            fallback: defaultState,
            logger,
          })
        : null,
    ));

  async function load() {
    const sqlite = await ready();
    if (sqlite) return sqlite.load();
    try {
      return normalizedState(JSON.parse(await readFile(statePath, "utf8")));
    } catch (error) {
      if (error?.code === "ENOENT") return structuredClone(defaultState);
      throw new Error(`Unable to read ${statePath}: ${error.message}`);
    }
  }

  async function save(state) {
    const sqlite = await ready();
    if (sqlite) return sqlite.save(state);
    await mkdir(dirname(statePath), { recursive: true });
    const temporary = `${statePath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(normalizedState(state), null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, statePath);
  }

  async function update(mutator) {
    let result;
    const operation = mutationQueue.then(async () => {
      const state = await load();
      result = await mutator(state);
      await save(state);
    });
    mutationQueue = operation.catch(() => undefined);
    await operation;
    return result;
  }

  return { load, update, path: statePath };
}
