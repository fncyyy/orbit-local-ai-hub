import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const home = await mkdtemp(join(tmpdir(), "Orbit smoke "));
const mac = process.platform === "darwin";
const env = { HOME: home, PATH: "/usr/bin:/bin", XDG_DATA_HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
try {
  if (mac) {
    execFileSync("ditto", ["-x", "-k", resolve(`out/desktop/Orbit-macOS-${process.arch}.zip`), home]);
    execFileSync("codesign", ["--verify", "--strict", "--deep", join(home, "Orbit.app")]);
  }
  const node = mac ? join(home, "Orbit.app/Contents/MacOS/node") : "/opt/orbit/node";
  const script = mac ? join(home, "Orbit.app/Contents/Resources/scripts/desktop/launch.mjs") : "/opt/orbit/scripts/desktop/launch.mjs";
  const child = spawn(node, [script, "--no-browser"], { env, cwd: home, stdio: ["ignore", "pipe", "inherit"], timeout: 60000 });
  const exit = once(child, "exit");
  try {
    let url;
    for await (const line of createInterface({ input: child.stdout })) {
      url = line.match(/^Orbit desktop ready at (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
      if (url) break;
    }
    assert.ok(url, "Desktop launcher did not start");
    assert.equal((await (await fetch(url + "/api/desktop")).json()).enabled, true);
    assert.equal((await (await fetch(url + "/api/health")).json()).ok, true);
    assert.match(await (await fetch(url)).text(), /<title>Orbit/);
    execFileSync(node, [script, "--stop"], { env, cwd: home });
    assert.deepEqual(await exit, [0, null]);
    console.log("Packaged dashboard, desktop controls and graceful shutdown passed.");
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exit;
  }
} finally {
  await rm(home, { recursive: true, force: true });
}
