import { execFile } from "node:child_process";
import { constants, rmSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { readJsonIfExists, writePrivateJson } from "./setup-config.mjs";
import { publicationEnvironment } from "./publication-git.mjs";

const execute = promisify(execFile);
const upstream = "https://github.com/fncyyy/orbit-local-ai-hub.git";
const ref = "refs/orbit/checked-main";
const revision = /^[0-9a-f]{40}$/;
const storage = (root) => join(root, ".git/orbit-update");
const pending = (root) => join(storage(root), "pending.json");
const info = (file) =>
  lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });

async function git(root, ...args) {
  const { stdout } = await execute("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
    cwd: root,
    timeout: 60000,
    env: { ...publicationEnvironment(), GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1" },
  });
  return stdout.trim();
}

class UpdateError extends Error {}
export const updateMessage = (error) =>
  error instanceof UpdateError ? error.message : "Orbit couldn’t verify this installation. Check Git and available disk space, then try again.";

async function checkout(root) {
  if (!(await info(join(root, ".git")))?.isDirectory()) throw new UpdateError("Updates need a Git clone of the official Orbit repository.");
  const origin = await git(root, "remote", "get-url", "origin").catch(() => "");
  if (!/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)fncyyy\/orbit-local-ai-hub(?:\.git)?\/?$/.test(origin))
    throw new UpdateError("Automatic updates are available in the official Orbit repository.");
  if ((await git(root, "branch", "--show-current")) !== "main") throw new UpdateError("Switch back to the main branch to update Orbit.");
  if (await git(root, "status", "--porcelain", "--untracked-files=normal"))
    throw new UpdateError("Local files have changed. Save your changes outside the checkout or stash them before updating.");
  for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "index.lock"])
    if (await info(join(root, ".git", name))) throw new UpdateError("Finish the current Git operation first.");
  return git(root, "rev-parse", "HEAD");
}

export async function registerLauncher(root) {
  if (!(await info(join(root, ".git")))?.isDirectory()) return false;
  await mkdir(storage(root), { recursive: true, mode: 0o700 });
  if (!(await info(storage(root)))?.isDirectory()) throw new Error("Invalid update directory");
  const marker = join(storage(root), String(process.pid));
  await writeFile(marker, "", { mode: 0o600, flag: "a" });
  process.once("exit", () => {
    try {
      rmSync(marker, { force: true });
    } catch {
      /* Stale markers are also cleared at the next check. */
    }
  });
  return true;
}

async function requireSingleLauncher(root) {
  for (const name of await readdir(storage(root))) {
    if (!/^[1-9]\d*$/.test(name) || Number(name) === process.pid) continue;
    try {
      process.kill(Number(name), 0);
    } catch (error) {
      if (error.code === "ESRCH") {
        await unlink(join(storage(root), name)).catch(() => {});
        continue;
      }
    }
    throw new UpdateError("Close other Orbit launchers in this checkout first.");
  }
}

export async function checkSource(root) {
  const current = await checkout(root);
  await requireSingleLauncher(root);
  try {
    // Never use a URL, branch, or commit supplied by the browser.
    if ((await git(root, "ls-remote", "--get-url", upstream)) !== upstream) throw new Error("Git URL rewrite");
    await git(
      root,
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "-c",
      "http.sslVerify=true",
      "-c",
      "http.followRedirects=false",
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--no-recurse-submodules",
      upstream,
      "+refs/heads/main:" + ref,
    );
  } catch {
    throw new UpdateError("Couldn’t reach the official Orbit repository on GitHub. Check your connection and try again.");
  }
  const target = await git(root, "rev-parse", ref);
  await verifyCandidate(root, { current, target });
  return { current, target, phase: current === target ? "current" : "available" };
}

export async function verifyCandidate(root, { current, target }) {
  if (!revision.test(current) || !revision.test(target) || (await checkout(root)) !== current || (await git(root, "rev-parse", ref)) !== target)
    throw new UpdateError("The checkout changed. Check for updates again.");
  await requireSingleLauncher(root);
  await git(root, "merge-base", "--is-ancestor", current, target).catch(() => {
    throw new UpdateError("Your branch has its own changes. Orbit can only update by fast-forwarding main.");
  });
  if (await git(root, "ls-tree", "--name-only", target, "--", "data", "node_modules", "orbit.config.json", ".env", ".npmrc"))
    throw new UpdateError("The update would change private files. Installation stopped.");
}

// Snapshot only profile metadata and database files. Models and engine binaries stay in place.
async function profileFiles(base) {
  const paths = [];
  for (const folder of ["", "local-ai", "local-ai/engines"]) {
    const dir = join(base, folder);
    const stat = await info(dir);
    if (!stat) continue;
    if (!stat.isDirectory()) throw new UpdateError("Automatic backup needs a regular profile directory.");
    for (const file of await readdir(dir, { withFileTypes: true })) {
      if (!/\.(?:json|sqlite(?:-wal|-shm|-journal)?)$/.test(file.name)) continue;
      if (!file.isFile()) throw new UpdateError("Automatic backup can’t follow linked settings files.");
      paths.push(join(folder, file.name));
    }
  }
  return paths;
}

async function copyProfile(from, to, restore = false) {
  const files = await profileFiles(from);
  if (restore) {
    for (const path of await profileFiles(to)) if (!files.includes(path)) await unlink(join(to, path));
  }
  for (const path of files) {
    const dest = join(to, path);
    await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
    const temp = dest + ".orbit-restore-" + process.pid;
    await copyFile(join(from, path), temp, constants.COPYFILE_EXCL);
    await chmod(temp, 0o600);
    await rename(temp, dest);
  }
}

// The journal is written before changing the checkout. Recovery is repeatable if interrupted.
export async function recoverSource(root) {
  const record = await readJsonIfExists(pending(root));
  if (!record) return false;
  await requireSingleLauncher(root);
  const { current, target, backup } = record;
  if (!revision.test(current) || !revision.test(target) || !/^snapshot-[A-Za-z0-9]{6}$/.test(backup)) throw new Error("Invalid Orbit update journal");
  const dir = join(storage(root), backup);
  if (!(await info(dir))?.isDirectory() || !(await info(join(dir, "profile")))?.isDirectory()) throw new Error("Orbit update backup is missing");
  const head = await checkout(root);
  if (head === target) await git(root, "reset", "--keep", current);
  else if (head !== current) throw new Error("Orbit checkout changed during update. Check the backup before restarting.");
  if (await info(join(dir, "dependencies"))) {
    await rm(join(root, "node_modules"), { recursive: true, force: true });
    await rename(join(dir, "dependencies"), join(root, "node_modules"));
  }
  await copyProfile(join(dir, "profile"), join(root, "data/dev"), true);
  await unlink(pending(root));
  return true;
}

async function installDependencies(root) {
  await execute("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--include=dev"], {
    cwd: root,
    timeout: 300000,
    killSignal: "SIGKILL",
    env: publicationEnvironment(),
  });
}

// The launcher stops both children before calling this, and stops a failed trial before recovery.
export async function installSource(root, candidate, trial, install = installDependencies) {
  const { current, target } = candidate;
  await verifyCandidate(root, candidate);
  if (current === target || (await info(pending(root)))) throw new UpdateError("Check for updates again.");
  const deps = await git(root, "diff", "--name-only", current, target, "--", "package.json", "package-lock.json", "vendor");
  const dir = await mkdtemp(join(storage(root), "snapshot-"));
  await mkdir(join(dir, "profile"), { mode: 0o700 });
  try {
    await copyProfile(join(root, "data/dev"), join(dir, "profile"));
    // The backup can take time. Recheck the branch and user edits immediately before changing files.
    await verifyCandidate(root, candidate);
    await writePrivateJson(pending(root), { current, target, backup: basename(dir) });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  await git(root, "merge", "--ff-only", "--no-overwrite-ignore", target);
  if (deps) {
    await rename(join(root, "node_modules"), join(dir, "dependencies"));
    await install(root).catch(() => {
      throw new UpdateError("Couldn’t install the new dependencies.");
    });
  }
  const alive = await trial();
  if ((await checkout(root)) !== target) throw new UpdateError("The checkout changed during startup.");
  if (alive && !alive()) throw new UpdateError("Orbit closed during its startup check.");
  await unlink(pending(root));
  // Retain the latest successful backup, including secrets, under private .git storage.
  await rm(join(dir, "dependencies"), { recursive: true, force: true }).catch(() => {});
  for (const name of await readdir(storage(root)).catch(() => []))
    if (/^snapshot-[A-Za-z0-9]{6}$/.test(name) && name !== basename(dir))
      await rm(join(storage(root), name), { recursive: true, force: true }).catch(() => {});
}

export async function verifyStartup(root, uiPort, backendPort, target, alive) {
  // The supervisor itself stays resident. Also check that a fresh launcher can load next time.
  await execute(process.execPath, ["scripts/dev-local.mjs", "--help"], { cwd: root, timeout: 10000 }).catch(() => {
    throw new UpdateError("The new Orbit launcher couldn’t start.");
  });
  const deadline = Date.now() + 60000;
  while (alive() && Date.now() < deadline) {
    try {
      const options = { signal: AbortSignal.timeout(8000), redirect: "error" };
      const api = await fetch("http://127.0.0.1:" + backendPort + "/api/health", options);
      const ui = "http://127.0.0.1:" + uiPort;
      const status = await fetch(ui + "/api/source-update", options);
      const trial = await status.json();
      const page = await fetch(ui + "/", options);
      if (
        api.ok &&
        (await api.json()).ok === true &&
        status.ok &&
        trial.phase === "restarting" &&
        trial.current === target &&
        page.ok &&
        /<title[^>]*>Orbit/.test(await page.text()) &&
        alive()
      )
        return;
    } catch {
      /* The processes may still be starting. */
    }
    await delay(500);
  }
  throw new UpdateError("The updated dashboard or backend failed its startup check.");
}
