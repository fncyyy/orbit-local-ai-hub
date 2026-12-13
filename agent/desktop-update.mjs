import { execFile } from "node:child_process";
import { createHash, verify } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { httpError } from "./http-error.mjs";
import { readPrivateJson, writePrivateJson } from "./private-json.mjs";

const run = promisify(execFile);
const packageLimit = 64 * 1024 * 1024;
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

async function obtain(source, name, limit) {
  if (isAbsolute(source)) {
    const path = join(source, name);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile() || info.size > limit) throw invalid(`Place ${name} in the Orbit updates folder and try again.`);
    return readFile(path);
  }
  const url = new URL(name, source);
  if (url.protocol !== "https:" || url.username || url.password) throw invalid("An HTTPS release feed is required.");
  const response = await fetch(url, { signal: AbortSignal.timeout(90000), redirect: "error", cache: "no-store" });
  if (!response.ok) throw httpError(502, `The Orbit release server returned HTTP ${response.status}.`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit) throw invalid("The release file exceeds its stated size.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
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
  async function stage(local) {
    const state = await load();
    const source = local ? inbox : feed;
    if (!source || !publicKey) throw invalid("This Orbit build has no configured update feed.");
    const envelope = JSON.parse(await obtain(source, "Orbit-update.json", 16384));
    const manifest = verifyRelease(envelope, publicKey);
    if (score(manifest.version) <= score(releaseVersion(state.active))) return false;
    const bytes = await obtain(source, `Orbit-${manifest.version}.tar.gz`, manifest.bytes);
    verifyRelease(envelope, publicKey, bytes);
    await mkdir(updates, { recursive: true, mode: 0o700 });
    const archive = join(updates, manifest.sha256);
    await writeFile(archive + ".part", bytes, { mode: 0o600 });
    await rename(archive + ".part", archive);
    await save({ ...state, staged: envelope, result: null });
    return true;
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
      state.result = "The update failed its startup checks. Orbit restored your previous version and settings.";
    }
    await save(state);
  }
  return { load, reconcileInstaller, stage, extract, trial, finish, inbox, releaseVersion };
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
  let queued = null,
    pending = false,
    closeAt = 0,
    checking = false;
  const preferences = () => readPrivateJson(preference, { background: true });
  async function status() {
    if (!enabled) return { enabled: false };
    const state = await releases.load();
    return {
      enabled,
      login: await login.enabled(),
      background: (await preferences()).background,
      version: process.env.ORBIT_APP_VERSION,
      feed: !!JSON.parse(process.env.ORBIT_RELEASE).feed,
      staged: state.staged?.manifest.version ?? null,
      previous: state.previous === undefined ? null : releases.releaseVersion(state.previous),
      result: state.result ?? null,
      queued,
      pending,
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
      if (await busy()) return;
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
      if (action === "login" && typeof value === "boolean") await login.set(value);
      else if (action === "background" && typeof value === "boolean") await writePrivateJson(preference, { background: value });
      else if (action === "folder") {
        await mkdir(releases.inbox, { recursive: true, mode: 0o700 });
        await run(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [releases.inbox], { timeout: 10000 });
      } else if (action === "stage" || action === "local") {
        if (queued) throw invalid("Cancel the scheduled restart first.");
        message = (await releases.stage(action === "local")) ? "Signature and download verified." : "Orbit is up to date.";
      } else if (action === "apply" || action === "rollback") {
        const state = await releases.load();
        if (action === "apply" ? !state.staged : state.previous === undefined) throw invalid("No matching version is available.");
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
