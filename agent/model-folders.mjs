import { constants } from "node:fs";
import { access, mkdir, readdir, realpath, stat, statfs } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { httpError } from "./http-error.mjs";
import { requireString } from "./http-utils.mjs";

export function localRequest(request) {
  const peer = request?.socket?.remoteAddress;
  const headers = request?.headers ?? {};
  return (
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer) &&
    /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(headers.host ?? "") &&
    !headers.forwarded &&
    !headers["x-forwarded-for"] &&
    !headers["x-forwarded-host"] &&
    !headers["x-forwarded-proto"] &&
    (!headers["tailscale-user-login"] || headers["tailscale-user-login"] === "orbit-local-dev") &&
    !headers["tailscale-user-name"]
  );
}

export const mountRoots =
  process.platform === "darwin" ? ["/Volumes", "/mnt", "/media"] : ["/mnt", "/media", join("/run/media", userInfo().username)];
const hiddenLibraries = [".cache/llama.cpp", ".lmstudio/models", ".cache/lm-studio/models", ".unsloth/studio/exports"];

export async function folderRoots({ request, configured = [] }, { home = homedir(), mounts = mountRoots } = {}) {
  // A remote dashboard can only browse within already configured locations.
  const allowed = [...configured];
  if (localRequest(request)) {
    allowed.unshift(home, ...mounts);
    // Match the local discovery locations without exposing other hidden folders.
    for (const suffix of hiddenLibraries) {
      const library = join(home, suffix);
      if ((await realpath(library).catch(() => null)) === library) allowed.push(library);
    }
  }
  const roots = await Promise.all(
    allowed.map(async (path) => {
      try {
        const resolved = await realpath(path);
        if (mounts.includes(path) && resolved !== path && !configured.includes(path)) return null;
        return resolved !== "/" && (await stat(resolved)).isDirectory() ? resolved : null;
      } catch {
        return null;
      }
    }),
  );
  return [...new Set(roots.filter(Boolean))];
}

function inside(path, roots) {
  return roots.some((root) => {
    const child = relative(root, path);
    if (root === homedir() && child.split("/")[0] === "Library") return false;
    return !child.split("/").some((part) => part.startsWith(".")) && !isAbsolute(child);
  });
}

function canSelect(path, configured) {
  return configured.includes(path) || ![homedir(), ...mountRoots].includes(path);
}

async function readableFolder(path, roots) {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) throw httpError(400, "Choose an absolute folder path on the host.");
  const target = await realpath(path).catch(() => null);
  if (!target) throw httpError(400, "Folder missing or inaccessible. Check the path and drive, or create a folder.");
  if (!inside(target, roots)) throw httpError(403, "Choose a folder under one of the available locations on this host.");
  try {
    if (!(await stat(target)).isDirectory()) throw new Error();
    await access(target, constants.R_OK | constants.X_OK);
  } catch {
    throw httpError(400, "Choose a readable directory. Check permissions on the host.");
  }
  return target;
}

export async function validateModelDirectories(directories, { request, configured = [] } = {}, locations) {
  if (!Array.isArray(directories) || directories.length > 30) throw httpError(400, "Choose up to 30 model folders.");
  const roots = await folderRoots({ request, configured }, locations);
  const result = new Set();
  for (const value of directories) {
    const path = requireString(value, "Model directory", 4000);
    if (!isAbsolute(path)) throw httpError(400, "Model directories must be absolute paths");
    // Preserve existing entries, including temporarily disconnected drives.
    if (configured.includes(path)) result.add(path);
    else {
      const target = await readableFolder(path, roots);
      if (!canSelect(target, configured)) throw httpError(400, "Choose a specific model folder instead of an entire home or mount directory.");
      result.add(target);
    }
  }
  return [...result];
}

export async function browseModelFolders({ path, create, ...context }) {
  const roots = await folderRoots(context);
  if (!roots.length) throw httpError(403, "Add a model folder on the host before browsing remotely.");
  let target = await readableFolder(path || roots[0], roots);
  if (create !== undefined) {
    const name = requireString(create, "New folder name", 180);
    if (name.startsWith(".") || /[\\/\p{Cc}]/u.test(name)) throw httpError(400, "Enter one folder name without a path.");
    const child = join(target, name);
    if (!inside(child, roots)) throw httpError(403, "Choose a different folder.");
    await mkdir(child, { mode: 0o700 }).catch((error) => {
      throw httpError(400, error.code === "EEXIST" ? "This folder already exists." : "Cannot create this folder. Check write permissions.");
    });
    target = await readableFolder(child, roots);
  }
  const entries = await readdir(target, { withFileTypes: true });
  const directories = entries
    .filter((entry) => entry.isDirectory() && inside(join(target, entry.name), roots))
    .map((entry) => entry.name)
    .sort();
  const disk = await statfs(target).catch(() => null);
  return {
    roots,
    path: target,
    selectable: canSelect(target, context.configured ?? []),
    parent: inside(dirname(target), roots) ? dirname(target) : null,
    directories: directories.slice(0, 500),
    more: directories.length > 500,
    models: entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".") && /\.gguf$/i.test(entry.name)).length,
    writable: await access(target, constants.W_OK).then(
      () => true,
      () => false,
    ),
    freeBytes: disk ? disk.bavail * disk.bsize : null,
  };
}
