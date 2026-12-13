import { httpError } from "./http-error.mjs";
// The private intent journal makes a process crash between config and state
// writes recoverable. Startup completes the same requested restore idempotently.
export function createSettingsRestore({ store, getConfig, persistConfig, journal }) {
  let busy = false;
  async function commit(backup) {
    await store.update(async (state) => {
      await persistConfig({ ...getConfig(), modelDirectories: backup.modelDirectories, recording: backup.recording });
      state.presets = structuredClone(backup.presets);
      state.benchmarkSuites = structuredClone(backup.benchmarkSuites);
    });
  }
  return {
    busy: () => busy,
    async recover() {
      const intent = await journal.read();
      if (!intent) return;
      busy = true;
      try {
        await commit(intent.backup);
        await journal.clear();
      } finally {
        busy = false;
      }
    },
    async apply(backup) {
      if (busy) throw httpError(409, "Another settings restore is in progress");
      busy = true;
      const previousConfig = structuredClone(getConfig());
      let committed = false;
      try {
        await journal.write({ backup });
        await commit(backup);
        committed = true;
        await journal.clear();
      } catch (error) {
        if (!committed) {
          try {
            await persistConfig(previousConfig);
            await journal.clear();
          } catch (rollback) {
            throw new Error(
              `Restore did not finish and recovery is required: ${rollback.message}. Restart Orbit to replay the saved restore intent.`,
            );
          }
        }
        throw error;
      } finally {
        // A retained journal must not silently overwrite subsequent changes on
        // restart. Block writes until recovery finishes or cleanup is retried.
        busy = Boolean(await journal.read());
      }
    },
  };
}
