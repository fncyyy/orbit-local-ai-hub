import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

const script = resolve("scripts/desktop/launch.mjs");
test("desktop boots an isolated production UI, reuses its profile and stops with its host", { timeout: 30000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "Orbit desktop "));
  const profile = join(home, process.platform === "darwin" ? "Library/Application Support/Orbit" : "orbit");
  const config = join(profile, "orbit.config.json");
  t.after(() => rm(home, { recursive: true, force: true }));
  const occupied = createServer();
  try {
    occupied.listen(9475, "127.0.0.1");
    await once(occupied, "listening");
    t.after(() => occupied.close());
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
  }

  function run(...args) {
    const child = spawn(process.execPath, [script, "--no-browser", ...args], {
      cwd: home,
      env: {
        ...process.env,
        HOME: home,
        XDG_DATA_HOME: home,
        ORBIT_HOST: "192.0.2.1",
        ORBIT_PORT: "9475",
        ORBIT_CONFIG: join(home, "unrelated.json"),
        ORBIT_STATE: join(home, "unrelated-state.json"),
        ORBIT_REQUIRE_TAILSCALE_IDENTITY: "true",
      },
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const exited = once(child, "exit");
    t.after(() => {
      if (child.exitCode === null && !child.signalCode) child.kill();
    });
    async function ready() {
      for await (const line of createInterface({ input: child.stdout })) {
        const match = line.match(/^Orbit desktop ready at (http:\/\/127\.0\.0\.1:\d+)$/);
        if (match) return match[1];
      }
      assert.fail(`Desktop failed to start: ${stderr}`);
    }
    return { ready, exited, child };
  }

  const first = run("--managed");
  const url = await first.ready();
  assert.notEqual(new URL(url).port, "9475");
  assert.equal((await (await fetch(url + "/api/health")).json()).ok, true);
  assert.match(await (await fetch(url)).text(), /<title>Orbit/);
  const initial = JSON.parse(await readFile(config));
  assert.deepEqual(initial.services, []);
  assert.deepEqual(initial.modelDirectories, []);
  assert.match(initial.uiTarget, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal((await stat(config)).mode & 0o777, 0o600);
  assert.deepEqual(await run().exited, [0, null]);
  first.child.stdin.end();
  assert.deepEqual(await first.exited, [0, null]);
  await assert.rejects(stat(join(profile, "desktop.sock")), { code: "ENOENT" });

  const existing = JSON.stringify({ ...initial, uiTarget: "http://127.0.0.1:1", custom: true });
  await writeFile(config, existing);
  const second = run();
  assert.match(await (await fetch(await second.ready())).text(), /<title>Orbit/);
  assert.equal(await readFile(config, "utf8"), existing);
  assert.deepEqual(await run("--stop").exited, [0, null]);
  assert.deepEqual(await second.exited, [0, null]);
  await writeFile(config, "{invalid");
  assert.deepEqual(await run().exited, [1, null]);
  assert.equal(await readFile(config, "utf8"), "{invalid");
  assert.match(await readFile(join(profile, "desktop-error.log"), "utf8"), /orbit\.config\.json/);
  await assert.rejects(stat(join(home, "unrelated.json")), { code: "ENOENT" });
  await assert.rejects(stat(join(home, "unrelated-state.sqlite")), { code: "ENOENT" });
});
