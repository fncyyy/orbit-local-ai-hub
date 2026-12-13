import { execFile } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { httpError } from "./http-error.mjs";
import { readPrivateJson, writePrivateJson } from "./private-json.mjs";

const run = promisify(execFile);
const packageLimit = 64 * 1024 * 1024;
const githubReleases = "https://github.com/fncyyy/orbit-local-ai-hub/releases/";
const githubFeed = githubReleases + "latest/download/";
const invalid = (message) => httpError(400, message);
const appVersion = /^([0-9]{1,6})\.([0-9]{1,6})\.([0-9]{1,6})$/;
const score = (version) => {
  if (!appVersion.test(version)) throw invalid("Unsupported Orbit version.");
  return version.split(".").reduce((n, part) => n * 1000000n + BigInt(part), 0n);
};

export function verifyRelease(envelope, publicKey, payload) {
  const { manifest, signature } = envelope ?? {};
  if (
    !publicKey ||
    typeof signature !== "string" ||
    !manifest ||
    !verify(null, Buffer.from(JSON.stringify(manifest)), publicKey, Buffer.from(signature, "base64"))
  )
    throw invalid("This update was not signed by the publisher of this Orbit installation.");
  const { version, format, bytes, sha256 } = manifest;
  if (
    format !== 1 ||
    typeof version !== "string" ||
    !appVersion.test(version) ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > packageLimit ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    throw invalid("The release manifest is incompatible with this installation.");
  if (payload && (payload.length !== bytes || createHash("sha256").update(payload).digest("hex") !== sha256))
    throw invalid("The update is incomplete or damaged. Download a new copy.");
  return manifest;
}

// Only the built-in GitHub feed may redirect. Its latest manifest goes through
// a versioned release; signed asset URLs are private to this request.
function redirectTarget(url, location) {
  const next = location && URL.parse(location, url);
  if (!next || next.username || next.password || next.hash) return null;
  if (url.href === githubFeed + "Orbit-update.json") {
    const tag = next.pathname.split("/").at(-2);
    if (tag?.startsWith("v") && appVersion.test(tag.slice(1)) && next.href === githubReleases + "download/" + tag + "/Orbit-update.json") return next;
  } else if (
    url.origin === "https://github.com" &&
    next.origin === "https://release-assets.githubusercontent.com" &&
    /^\/github-production-release-asset\/1414496573\/[a-f0-9-]+$/.test(next.pathname)
  )
    return next;
  return null;
}

async function download(source, name, limit, version) {
  const github = source === githubFeed;
  // Pin the archive to the signed version even if another release appears mid-download.
  let url = new URL(name, github && version ? githubReleases + "download/v" + version + "/" : source);
  if (url.protocol !== "https:" || url.username || url.password) throw invalid("An HTTPS release feed is required.");
  const signal = AbortSignal.timeout(90000);
  let response;
  for (;;) {
    response = await fetch(url, { signal, redirect: github ? "manual" : "error", cache: "no-store", credentials: "omit" });
    if (response.ok) break;
    await response.body?.cancel();
    if (github && [301, 302, 303, 307, 308].includes(response.status)) {
      const next = redirectTarget(url, response.headers.get("location"));
      if (!next) throw httpError(502, "Orbit refused an unexpected release redirect. Try checking for updates again later.");
      url = next;
      continue;
    }
    if (github && response.status === 404) throw httpError(502, "The latest GitHub release is missing a signed update file. Try again later.");
    throw httpError(502, `The Orbit release server returned HTTP ${response.status}. Try again later.`);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit) throw invalid("The release file exceeds its stated size.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function obtain(source, name, limit, version) {
  if (isAbsolute(source)) {
    const path = join(source, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile() || info.size > limit) throw invalid(`Place ${name} in the Orbit updates folder and try again.`);
    return readFile(path);
  }
  try {
    return await download(source, name, limit, version);
  } catch (error) {
    if (error.status) throw error;
    throw httpError(502, "Could not download the Orbit update. Check your internet connection and try again.");
  }
}

function confirmVersion(expected, actual) {
  if (expected !== undefined && expected !== actual) throw httpError(409, "The update version changed. Check for updates again.");
}

// Store only signed archives. On every launch the supervisor verifies the bytes again,
// then extracts to a fresh directory, so an interrupted update cannot replace the original app.
export function desktopReleases(profile, { publicKey, feed, version }) {
  const updates = join(profile, "updates");
  const inbox = join(updates, "inbox");
  const path = join(updates, "releases.json");
  const load = () => readPrivateJson(path, {});
  const save = (value) => writePrivateJson(path, value);
  const releaseVersion = (release) => release?.manifest.version ?? version;
  async function reconcileInstaller() {
    const state = await load();
    // A replacement installer supersedes older overlays. Key changes must never
    // activate packages accepted by a previous publisher.
    let changed = false;
    for (const key of ["active", "previous", "staged"]) {
      if (!state[key]) continue;
      try {
        const release = verifyRelease(state[key], publicKey);
        if (score(release.version) > score(version)) continue;
      } catch {
        state.result = "Orbit is running the installed version. A saved update could not be verified.";
      }
      delete state[key];
      changed = true;
    }
    if (!state.active && state.previous === null) delete state.previous;
    if (changed) await save(state);
  }
  async function check(local = false) {
    const state = await load();
    const source = local ? inbox : feed;
    if (!source || !publicKey) throw invalid("This Orbit build has no configured update feed.");
    const bytes = await obtain(source, "Orbit-update.json", 16384);
    let envelope;
    try {
      envelope = JSON.parse(bytes);
    } catch {
      throw invalid("The Orbit update manifest could not be read. Download it again.");
    }
    const manifest = verifyRelease(envelope, publicKey);
    if (score(manifest.version) <= score(releaseVersion(state.active))) return null;
    return envelope;
  }
  async function stage(local, expectedVersion) {
    const envelope = await check(local);
    confirmVersion(expectedVersion, envelope?.manifest.version);
    if (!envelope) return null;
    const { manifest } = envelope;
    const bytes = await obtain(local ? inbox : feed, `Orbit-${manifest.version}.tar.gz`, manifest.bytes, manifest.version);
    verifyRelease(envelope, publicKey, bytes);
    await mkdir(updates, { recursive: true, mode: 0o700 });
    const archive = join(updates, manifest.sha256);
    await writeFile(archive + ".part", bytes, { mode: 0o600 });
    await rename(archive + ".part", archive);
    await save({ ...(await load()), staged: envelope, result: null });
    return manifest.version;
  }
  async function extract(release) {
    const { sha256, version } = verifyRelease(release, publicKey);
    const archive = await obtain(updates, sha256, packageLimit);
    verifyRelease(release, publicKey, archive);
    const directory = await mkdtemp(join(updates, "runtime-"));
    try {
      const file = join(directory, "app.tar.gz");
      await writeFile(file, archive, { mode: 0o600, flag: "wx" });
      await run("/usr/bin/tar", ["-xzf", file, "-C", directory, "--no-same-owner"]);
      await unlink(file);
      if (JSON.parse(await readFile(join(directory, "package.json"))).version !== version) throw invalid("Update version mismatch.");
      return directory;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  // The worker has already stopped. Capture the SQLite file together with its WAL,
  // settings and launcher records. Never copy models or engines into backups.
  async function records(base) {
    const files = [];
    for (const folder of ["", "local-ai"]) {
      const entries = await readdir(join(base, folder), { withFileTypes: true }).catch((error) => {
        if (error.code !== "ENOENT") throw error;
        return [];
      });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const managed = folder
          ? /^launch-.*\.json$/
          : /^(?:orbit\.config|notifications-private|gateway-private|telemetry-history)\.json$|^orbit-state\.(?:.*\.json|json|sqlite(?:-wal|-shm)?)$/;
        if (managed.test(entry.name)) files.push(join(folder, entry.name));
      }
    }
    return files;
  }
  async function snapshot(from, to) {
    await mkdir(join(to, "local-ai"), { recursive: true, mode: 0o700 });
    for (const name of await records(from)) await copyFile(join(from, name), join(to, name));
  }
  async function trial(rollback) {
    const state = await load();
    const candidate = rollback ? state.previous : state.staged;
    if (candidate === undefined) throw invalid("No update is ready.");
    await mkdir(updates, { recursive: true, mode: 0o700 });
    const backup = await mkdtemp(join(updates, "backup-"));
    await snapshot(profile, backup);
    await save({ ...state, trial: { candidate, backup: backup.slice(updates.length + 1), rollback } });
  }
  async function finish(ok) {
    const state = await load();
    if (!state.trial) return;
    const { candidate, backup, rollback } = state.trial;
    delete state.trial;
    if (ok) {
      state.previous = state.active ?? null;
      state.active = candidate;
      if (!rollback) delete state.staged;
      state.result = `Orbit ${releaseVersion(candidate)} passed its startup checks.`;
    } else {
      if (!/^backup-[a-zA-Z0-9]+$/.test(backup)) throw invalid("Invalid recovery folder.");
      const source = join(updates, backup);
      const original = await records(source);
      if (!original.includes("orbit.config.json")) throw invalid("Missing configuration backup. Check the updates folder.");
      await snapshot(profile, await mkdtemp(join(updates, "failed-")));
      for (const name of await records(profile)) if (!original.includes(name)) await unlink(join(profile, name));
      await snapshot(source, profile);
      // Do not keep offering the failed candidate as ready after recovery.
      if (!rollback) delete state.staged;
      state.result = "The update failed its startup checks. Orbit restored your previous version and settings.";
    }
    await save(state);
  }
  return { load, reconcileInstaller, check, stage, extract, trial, finish, inbox, releaseVersion };
}

const marker = "local.orbit.command-center";
export function loginItem({ root, platform, home, xdg }) {
  const mac = platform === "darwin";
  const path = mac
    ? join(home, "Library/LaunchAgents", marker + ".plist")
    : join(xdg && isAbsolute(xdg) ? xdg : join(home, ".config"), "autostart", marker + ".desktop");
  const executable = resolve(root, "../MacOS/Orbit").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const contents = mac
    ? `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${marker}</string>
<key>ProgramArguments</key><array><string>${executable}</string><string>--background</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`
    : `[Desktop Entry]
Type=Application
Name=Orbit
X-Orbit-Owner=${marker}
Exec=/opt/orbit/node /opt/orbit/scripts/desktop/launch.mjs --background
Terminal=false
`;
  async function read() {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return null;
    }
  }
  async function set(enabled) {
    const previous = await read();
    if (previous !== null && previous !== contents)
      throw invalid("An existing login item differs from this installation. Review it in your system settings.");
    if (!enabled && previous) await unlink(path);
    if (enabled && !previous) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, contents, { mode: 0o600, flag: "wx" });
    }
  }
  return { path, set, enabled: async () => (await read()) === contents };
}

export function createDesktopSettings({ statePath, busy = () => false }) {
  const root = process.env.ORBIT_INSTALL_ROOT;
  const enabled = process.env.ORBIT_DESKTOP === "1" && !!root && !!process.send;
  const profile = dirname(statePath);
  const preference = join(profile, "desktop.json");
  const login = enabled && loginItem({ root, platform: process.platform, home: homedir(), xdg: process.env.XDG_CONFIG_HOME });
  const releases = enabled && desktopReleases(profile, JSON.parse(process.env.ORBIT_RELEASE));
  const tabs = new Set();
  let available = null,
    queued = null,
    pending = false,
    closeAt = 0,
    checking = false;
  const preferences = () => readPrivateJson(preference, { background: true });
  async function status() {
    if (!enabled) return { enabled: false };
    const state = await releases.load();
    return {
      enabled,
      hostname: hostname(),
      platform: process.platform,
      arch: process.arch,
      available,
      login: await login.enabled(),
      background: (await preferences()).background,
      version: process.env.ORBIT_APP_VERSION,
      feed: !!JSON.parse(process.env.ORBIT_RELEASE).feed,
      staged: state.staged?.manifest.version ?? null,
      previous: state.previous === undefined ? null : releases.releaseVersion(state.previous),
      result: state.result ?? null,
      queued,
      pending: pending || !!state.trial,
    };
  }
  async function tick() {
    if (checking || pending || (!queued && (!closeAt || Date.now() < closeAt))) return;
    checking = true;
    try {
      if (closeAt && !queued && (await preferences()).background) {
        closeAt = 0;
        return;
      }
      if ((await busy()) || pending) return;
      if (queued) {
        process.send({ action: queued });
        pending = true;
      } else if (closeAt && Date.now() >= closeAt && !tabs.size && !pending) {
        closeAt = 0;
        process.send({ action: "quit" });
      }
    } finally {
      checking = false;
    }
  }
  if (enabled) setInterval(() => void tick().catch((error) => console.error(error.message)), 1000).unref();
  async function change(body) {
    if (!enabled) throw httpError(404, "Desktop controls require the Orbit desktop app.");
    const { action, value } = body ?? {};
    if (action === "tab") {
      if (typeof body.id !== "string" || !/^[\w-]{1,64}$/.test(body.id) || typeof value !== "boolean") throw invalid("Invalid tab.");
      if (value) {
        if (tabs.size < 256) tabs.add(body.id);
        closeAt = 0;
      } else if (tabs.delete(body.id) && tabs.size === 0) closeAt = Date.now() + 15000;
      return { ok: true };
    }
    if (pending) throw httpError(409, "Wait for the current desktop operation.");
    pending = true;
    let message;
    try {
      if ((await releases.load()).trial) throw httpError(409, "Wait for Orbit to finish its startup checks.");
      if (action === "login" && typeof value === "boolean") await login.set(value);
      else if (action === "background" && typeof value === "boolean") await writePrivateJson(preference, { background: value });
      else if (action === "folder") {
        await mkdir(releases.inbox, { recursive: true, mode: 0o700 });
        await run(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [releases.inbox], { timeout: 10000 });
      } else if (action === "check" || action === "stage" || action === "local") {
        if (queued) throw invalid("Cancel the scheduled restart first.");
        available = null;
        if (action === "check") {
          available = (await releases.check())?.manifest.version ?? null;
          message = available ? `Orbit ${available} is available.` : "Orbit is up to date.";
        } else {
          const staged = await releases.stage(action === "local", body.expectedVersion);
          message = staged
            ? `Orbit ${staged} is verified and ready to install.`
            : action === "local"
              ? "This file is not newer than the running version."
              : "Orbit is up to date.";
        }
      } else if (action === "apply" || action === "rollback") {
        const state = await releases.load();
        if (action === "apply" ? !state.staged : state.previous === undefined) throw invalid("No matching version is available.");
        confirmVersion(body.expectedVersion, releases.releaseVersion(action === "apply" ? state.staged : state.previous));
        queued = action;
      } else if (action === "cancel") queued = null;
      else throw invalid("Unknown desktop setting.");
    } finally {
      pending = false;
    }
    return { ...(await status()), message };
  }
  return { status, change };
}
