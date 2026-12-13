import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { desktopReleases, loginItem, verifyRelease } from "../agent/desktop-update.mjs";

const github = "https://github.com/fncyyy/orbit-local-ai-hub/releases/";
const feed = github + "latest/download/";
const assets = "https://release-assets.githubusercontent.com/github-production-release-asset/1414496573/";

async function disposable(t) {
  const home = await mkdtemp(join(tmpdir(), "Orbit update "));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

test("GitHub update checks fetch only the signed manifest and pin the subsequent archive to its tag", async (t) => {
  const profile = await disposable(t);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const archive = Buffer.from("signed update bytes");
  const manifest = { format: 1, version: "0.3.0", bytes: archive.length, sha256: createHash("sha256").update(archive).digest("hex") };
  const signature = sign(null, Buffer.from(JSON.stringify(manifest)), privateKey).toString("base64");
  const envelope = { manifest, signature };
  const release = github + "download/v0.3.0/";
  const responses = new Map([
    [feed + "Orbit-update.json", () => Response.redirect(release + "Orbit-update.json")],
    [release + "Orbit-update.json", () => Response.redirect(assets + "aaaa-bbbb?fixture=manifest")],
    [assets + "aaaa-bbbb?fixture=manifest", () => Response.json(envelope)],
    [release + "Orbit-0.3.0.tar.gz", () => Response.redirect(assets + "bbbb-cccc?fixture=payload")],
    [assets + "bbbb-cccc?fixture=payload", () => new Response(archive)],
  ]);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: url.href, redirect: options.redirect, credentials: options.credentials });
    return responses.get(url.href)();
  });
  const releases = desktopReleases(profile, { publicKey, feed, version: "0.2.0" });
  assert.deepEqual(await releases.check(), envelope);
  assert.deepEqual(await releases.load(), {});
  assert.deepEqual(
    calls.map(({ url }) => url),
    [...responses.keys()].slice(0, 3),
  );
  assert.equal(await desktopReleases(profile, { publicKey, feed, version: "0.3.0" }).stage(false), null);
  await assert.rejects(releases.stage(false, "0.2.5"), { status: 409 });
  assert.equal(calls.length, 9);
  const payload = assets + "bbbb-cccc?fixture=payload";
  responses.set(payload, () => new Response(Buffer.alloc(archive.length)));
  await assert.rejects(releases.stage(false), /damaged/);
  assert.deepEqual(await releases.load(), {});
  responses.set(payload, () => new Response(archive));
  assert.equal(await releases.stage(false, "0.3.0"), "0.3.0");
  assert.ok(calls.every(({ redirect, credentials }) => redirect === "manual" && credentials === "omit"));
  assert.deepEqual((await releases.load()).staged, envelope);
  assert.deepEqual(await readFile(join(profile, "updates", manifest.sha256)), archive);
});

test("update redirects cannot leave the Orbit release chain or expose private download URLs", async (t) => {
  const profile = await disposable(t);
  const { publicKey } = generateKeyPairSync("ed25519");
  const releases = desktopReleases(profile, { publicKey, feed, version: "0.2.0" });
  const release = github + "download/v0.3.0/Orbit-update.json";
  const routes = new Map();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: url.href, redirect: options.redirect });
    return routes.get(url.href)();
  });
  for (const bad of [
    release.replace("https:", "http:"),
    release.replace("github.com", "github.com.example.com"),
    release.replace("fncyyy", "other"),
    release.replace("Orbit-update.json", "other.json"),
    release.replace("v0.3.0", "latest"),
    release + "?secret=fixture",
    assets + "aaaa-bbbb",
  ]) {
    routes.set(feed + "Orbit-update.json", () => Response.redirect(bad));
    await assert.rejects(releases.check(), /unexpected release redirect/);
  }
  routes.set(feed + "Orbit-update.json", () => Response.redirect(release));
  for (const bad of [assets.replace("1414496573", "100") + "aaaa", assets.replace("https://", "https://source@") + "aaaa", release]) {
    routes.set(release, () => Response.redirect(bad));
    await assert.rejects(releases.check(), /unexpected release redirect/);
  }
  const privateURL = assets + "aaaa-bbbb?secret=fixture";
  routes.set(release, () => Response.redirect(privateURL));
  routes.set(privateURL, () => Response.redirect(assets + "cccc"));
  await assert.rejects(releases.check(), /unexpected release redirect/);
  routes.set(privateURL, () => {
    throw new Error(privateURL);
  });
  await assert.rejects(releases.check(), {
    status: 502,
    message: /^Could not download the Orbit update\. Check your internet connection and try again\.$/,
  });
  routes.set(privateURL, () => new Response("x".repeat(16385)));
  await assert.rejects(releases.check(), /exceeds/);
  routes.set(privateURL, () => new Response("<html>"));
  await assert.rejects(releases.check(), /manifest could not be read/);
  routes.set(privateURL, () => new Response(null, { status: 404 }));
  await assert.rejects(releases.check(), /missing a signed update/);
  assert.ok(calls.every(({ url }) => routes.has(url)));

  const custom = "https://publisher.example.com/files/";
  routes.set(custom + "Orbit-update.json", () => Response.redirect(release));
  await assert.rejects(desktopReleases(profile, { publicKey, feed: custom, version: "0.2.0" }).check(), /HTTP 302/);
  assert.deepEqual(calls.at(-1), { url: custom + "Orbit-update.json", redirect: "error" });
});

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
  // The runtime's fetch still handles its own loopback health probes. Feed
  // requests read the same isolated fixture as the offline installer.
  const runtime = `
    import { existsSync } from "node:fs";
    import { readFile } from "node:fs/promises";
    // Other desktop suites bind 9475 and its fallback range concurrently.
    // Ask the OS for a free first port, then exercise the launcher's port reuse.
    if (!existsSync("orbit.config.json")) process.env.ORBIT_PORT = "0";
    const request = globalThis.fetch;
    globalThis.fetch = async (url, opts) => String(url).startsWith("https://publisher.example.com/")
      ? new Response(await readFile("updates/inbox/" + url.pathname.slice(1)))
      : request(url, opts);
    await import(${JSON.stringify(pathToFileURL(resolve("scripts/desktop/runtime.mjs")).href)});
  `;
  await writeFile(join(root, "scripts/desktop/runtime.mjs"), runtime);
  await writeFile(join(root, "package.json"), JSON.stringify({ version: "1.0.0" }));
  await writeFile(join(root, "desktop-release.json"), JSON.stringify({ publicKey: trusted, feed: "https://publisher.example.com/" }));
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
  async function desktop(action, value, expectedVersion, status = 200) {
    const response = await fetch(
      url + "/api/desktop",
      action ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, value, expectedVersion }) } : {},
    );
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  const initial = await desktop();
  assert.equal(initial.background, true);
  assert.equal(initial.hostname, hostname());
  assert.equal(initial.platform, process.platform);
  assert.equal(initial.arch, process.arch);
  assert.equal((await desktop("login", true)).login, true);
  assert.equal((await desktop("login", false)).login, false);
  assert.equal((await desktop("background", false)).background, false);
  await publish("1.1.0", runtime);
  assert.equal((await desktop("check")).available, "1.1.0");
  assert.equal((await desktop()).available, "1.1.0");
  assert.equal((await desktop()).staged, null);
  assert.equal((await desktop("stage", undefined, "1.1.0")).staged, "1.1.0");
  await desktop("apply", undefined, "1.2.0", 409);
  assert.equal((await desktop()).queued, null);
  assert.equal((await desktop("apply", undefined, "1.1.0")).queued, "apply");
  assert.equal(await ready(), url);
  assert.equal((await desktop()).version, "1.1.0");
  assert.equal((await desktop()).previous, "1.0.0");
  assert.equal((await desktop("check")).available, null);
  assert.match((await desktop("stage")).message, /up to date/);
  await desktop("rollback", undefined, "1.0.1", 409);
  await desktop("rollback", undefined, "1.0.0");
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
  assert.equal((await desktop()).staged, null);
  assert.equal(await readFile(config, "utf8"), original);
  child.stdin.end();
  assert.deepEqual(await exit, [0, null]);
});
