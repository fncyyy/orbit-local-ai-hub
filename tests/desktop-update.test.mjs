import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { loginItem, verifyRelease } from "../agent/desktop-update.mjs";

async function disposable(t) {
  const home = await mkdtemp(join(tmpdir(), "Orbit update "));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test("login items are opt-in and never overwrite unrelated user files", async (t) => {
  const home = await disposable(t);
  for (const platform of ["linux", "darwin"]) {
    const login = loginItem({ platform, root: join(home, "A & B/Contents/Resources"), home });
    assert.equal(await login.enabled(), false);
    await login.set(true);
    assert.equal(await login.enabled(), true);
    assert.match(await readFile(login.path, "utf8"), /--background/);
    if (platform === "darwin") assert.match(await readFile(login.path, "utf8"), /A &amp; B/);
    await login.set(false);
    assert.equal(await login.enabled(), false);
    await writeFile(login.path, "different");
    await assert.rejects(login.set(true), /existing login item/);
    await assert.rejects(login.set(false), /existing login item/);
    assert.equal(await readFile(login.path, "utf8"), "different");
  }
});

test("signed desktop update, verified restart, rollback and recovery after failed migration", { timeout: 45000 }, async (t) => {
  const home = await disposable(t);
  const profile = join(home, process.platform === "darwin" ? "Library/Application Support/Orbit" : "orbit");
  const inbox = join(profile, "updates/inbox");
  const root = join(home, "fixture");
  const payload = join(home, "payload");
  const launcher = join(root, "scripts/desktop/launch.mjs");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const trusted = publicKey.export({ format: "pem", type: "spki" });
  await mkdir(inbox, { recursive: true });
  await mkdir(join(payload, "scripts/desktop"), { recursive: true });
  for (const name of ["scripts/desktop/launch.mjs", "agent/desktop-update.mjs", "agent/private-json.mjs", "agent/http-error.mjs"])
    await cp(resolve(name), join(root, name));
  const runtime = `import ${JSON.stringify(pathToFileURL(resolve("scripts/desktop/runtime.mjs")).href)};`;
  await writeFile(join(root, "scripts/desktop/runtime.mjs"), runtime);
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "1.0.0" }));
  await writeFile(join(root, "desktop-release.json"), JSON.stringify({ publicKey: trusted }));
  async function publish(version, source) {
    await writeFile(join(payload, "scripts/desktop/runtime.mjs"), source);
    await writeFile(join(payload, "package.json"), JSON.stringify({ version }));
    const bytes = execFileSync("tar", ["-czf", "-", "-C", payload, "."]);
    const manifest = { format: 1, version, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    const envelope = { manifest, signature: sign(null, Buffer.from(JSON.stringify(manifest)), privateKey).toString("base64") };
    assert.throws(() => verifyRelease(envelope, trusted, bytes.subarray(1)), /damaged/);
    assert.throws(() => verifyRelease({ ...envelope, manifest: { ...manifest, version: "2.0.0" } }, trusted), /not signed/);
    await writeFile(join(inbox, "Orbit-update.json"), JSON.stringify(envelope));
    await writeFile(join(inbox, `Orbit-${version}.tar.gz`), bytes);
  }
  const child = spawn(process.execPath, [launcher, "--no-browser", "--managed"], {
    cwd: home,
    env: { ...process.env, HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: join(home, ".config") },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  t.after(() => {
    if (child.exitCode === null && !child.signalCode) child.kill();
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function ready() {
    for (;;) {
      const line = await lines.next();
      assert.equal(line.done, false, "Desktop exited before ready");
      const match = line.value.match(/^Orbit desktop ready at (http:\/\/127\.0\.0\.1:\d+)$/);
      if (match) return match[1];
    }
  }
  const url = await ready();
  async function desktop(action, value) {
    const response = await fetch(
      url + "/api/desktop",
      action ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, value }) } : {},
    );
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  }
  assert.equal((await desktop()).background, true);
  assert.equal((await desktop("login", true)).login, true);
  assert.equal((await desktop("login", false)).login, false);
  assert.equal((await desktop("background", false)).background, false);
  await publish("1.1.0", runtime);
  assert.equal((await desktop("local")).staged, "1.1.0");
  assert.equal((await desktop("apply")).queued, "apply");
  assert.equal(await ready(), url);
  assert.equal((await desktop()).version, "1.1.0");
  assert.equal((await desktop()).previous, "1.0.0");
  await desktop("rollback");
  assert.equal(await ready(), url);
  assert.equal((await desktop()).version, "1.0.0");
  await publish("1.2.0", `import { writeFileSync } from "node:fs";writeFileSync("orbit.config.json", "{}");process.exit(1)`);
  const config = join(profile, "orbit.config.json");
  const original = await readFile(config, "utf8");
  await desktop("local");
  await desktop("apply");
  assert.equal(await ready(), url);
  assert.equal((await desktop()).version, "1.0.0");
  assert.match((await desktop()).result, /restored/);
  assert.equal(await readFile(config, "utf8"), original);
  child.stdin.end();
  assert.deepEqual(await exit, [0, null]);
});
