import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writePrivateJson } from "../../agent/private-json.mjs";

const root = resolve(import.meta.dirname, "../..");
const profile = process.cwd();
const host = "127.0.0.1";
process.umask(0o077);
process.on("disconnect", () => process.kill(process.pid, "SIGTERM"));
async function launch() {
  process.env.NODE_ENV = "production";
  const { startProdServer } = await import("vinext/server/prod-server");
  const ui = await startProdServer({ port: 0, host, outDir: join(root, "dist"), silent: true });
  const uiTarget = `http://${host}:${ui.port}`;
  const config = join(profile, "orbit.config.json");
  try {
    await writeFile(config, JSON.stringify({ uiTarget, services: [], modelDirectories: [] }), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  Object.assign(process.env, {
    ORBIT_CONFIG: config,
    ORBIT_STATE: join(profile, "orbit-state.json"),
    ORBIT_UI_TARGET: uiTarget,
    ORBIT_DESKTOP: "1",
    ORBIT_HOST: host,
  });
  if (process.env.ORBIT_MIGRATE === "1") {
    const saved = JSON.parse(await readFile(config));
    if (!Array.isArray(saved.services) || !Array.isArray(saved.modelDirectories))
      await writePrivateJson(config, { ...saved, services: saved.services ?? [], modelDirectories: saved.modelDirectories ?? [] });
  }
  const { server } = await import("../../agent/server.mjs");
  // Retry the actual bind, so two simultaneous launches cannot race a port probe.
  for (let port = Number(process.env.ORBIT_PORT); !server.listening;) {
    try {
      await once(server, "listening");
    } catch (error) {
      if (error.code !== "EADDRINUSE" || !port) throw error;
      port = port < 9479 ? port + 1 : 0;
      server.listen(port, host);
    }
  }
  const url = `http://${host}:${server.address().port}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`The dashboard returned HTTP ${response.status}.`);
  const health = await fetch(url + "/api/health", { signal: AbortSignal.timeout(10000) });
  if (!health.ok || !(await health.json()).ok) throw new Error("Orbit failed its health check.");
  process.send({ action: "ready", url });
}
launch().catch(async (error) => {
  console.error(error);
  await writeFile(join(profile, "desktop-error.log"), String(error.stack ?? error), { mode: 0o600 }).catch(() => {});
  if (process.listenerCount("SIGTERM")) process.kill(process.pid, "SIGTERM");
  else process.exit(1);
});
