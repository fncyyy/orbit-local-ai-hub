import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, rename, rm, statfs, unlink } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { fallbackGpuTelemetry } from "./telemetry.mjs";
import { readPrivateJson, writePrivateJson } from "./private-json.mjs";
import { buildCudaFlash, inspectCudaLibrary } from "./cuda-flash.mjs";

const run = promisify(execFile);
const releases = "https://api.github.com/repos/ggml-org/llama.cpp/releases";
const download = "https://github.com/ggml-org/llama.cpp/releases/download";
const isBuildTag = (version) => typeof version === "string" && /^b[1-9]\d{0,8}$/.test(version);
const MiB = 1024 ** 2;

async function github(url, signal) {
  for (let redirects = 0; redirects < 5; redirects++) {
    const target = new URL(url);
    if (
      ![
        "https://github.com",
        "https://api.github.com",
        "https://release-assets.githubusercontent.com",
        "https://objects.githubusercontent.com",
      ].includes(target.origin) ||
      target.username ||
      target.password
    )
      throw new Error("Unexpected llama.cpp download host");
    const response = await fetch(target, { signal, redirect: "manual", headers: { "User-Agent": "Orbit-llama-installer" } });
    if (response.status === 200) return response.body;
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !response.headers.get("location"))
      throw new Error(`GitHub returned HTTP ${response.status} for llama.cpp. Try again later.`);
    url = new URL(response.headers.get("location"), target);
  }
  throw new Error("Too many llama.cpp download redirects");
}

async function releaseList(version, signal) {
  // /latest can point to a stable marker with only nightly-tag.txt. Binaries live on the numbered builds.
  const body = await github(
    version ? `${releases}/tags/${version}` : `${releases}?per_page=5`,
    AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  );
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > 4 * MiB) throw new Error("Unexpectedly large llama.cpp release metadata");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString());
  return version ? [data].filter((release) => release.tag_name === version) : data;
}

async function cudaVersion(signal) {
  if (process.platform !== "linux") return null;
  try {
    const { stdout } = await run("nvidia-smi", [], { timeout: 5000, signal });
    return stdout.match(/CUDA Version:\s*(\d+\.\d+)/i)?.[1];
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

export function selectEngineBuild(list, { platform, arch, cuda, amd }) {
  if (!["darwin", "linux"].includes(platform) || !["arm64", "x64"].includes(arch))
    throw new Error("Automatic llama.cpp installation supports macOS and Ubuntu on arm64 and x64.");
  const os = platform === "darwin" ? "macos" : "ubuntu";
  for (const { tag_name: version, target_commitish: commit, assets, draft } of list) {
    if (draft || !isBuildTag(version) || !Array.isArray(assets)) continue;
    const prefix = `llama-${version}-bin-${os}`;
    const asset = (name) => assets.find((item) => item.name === name);
    const base = asset(`${prefix}-${arch}.tar.gz`);
    if (!base) continue;
    if (os === "ubuntu" && cuda) {
      const byVersion = new Intl.Collator("en", { numeric: true }).compare;
      const versions = assets
        .map(({ name }) => name.match(/-cuda-(\d+\.\d+)-/)?.[1])
        .filter((runtime) => runtime && byVersion(runtime, cuda) <= 0)
        .sort(byVersion)
        .reverse();
      for (const runtime of versions) {
        const name = `${prefix}-cuda-${runtime}-${arch}.tar.gz`;
        const pair = [asset(name), asset(`cudart-${name}`)];
        if (pair.every(Boolean)) return { version, backend: "CUDA", assets: pair, commit };
      }
    }
    if (os === "ubuntu" && amd) {
      // The Vulkan build uses the installed driver and has a CPU backend if no Vulkan device is usable.
      const vulkan = asset(`${prefix}-vulkan-${arch}.tar.gz`);
      if (vulkan) return { version, backend: "Vulkan", assets: [vulkan] };
    }
    return { version, backend: os === "macos" ? "Metal" : "CPU", assets: [base] };
  }
  throw new Error("No matching official llama.cpp build is available for this computer.");
}

async function getBuild(version, signal) {
  const [list, cuda] = await Promise.all([releaseList(version, signal), cudaVersion(signal)]);
  const amd = process.platform === "linux" && !cuda && !!(await fallbackGpuTelemetry());
  return selectEngineBuild(list, { platform: process.platform, arch: process.arch, cuda, amd });
}

async function downloadArchive(path, asset, version, progress, signal) {
  const idle = new AbortController();
  signal = AbortSignal.any([signal, idle.signal]);
  const timeout = setTimeout(() => idle.abort(new Error("llama.cpp download stalled. Please try again.")), 60000);
  const hash = createHash("sha256");
  let bytes = 0;
  let last = 0;
  async function* checked() {
    const body = await github(`${download}/${version}/${asset.name}`, signal);
    for await (const chunk of body) {
      timeout.refresh();
      signal.throwIfAborted();
      bytes += chunk.length;
      if (bytes > asset.size) throw new Error("llama.cpp download exceeds its published size");
      hash.update(chunk);
      if (Date.now() - last > 250 || bytes === asset.size) {
        last = Date.now();
        await progress(bytes);
      }
      yield chunk;
    }
  }
  try {
    await pipeline(checked(), createWriteStream(path, { mode: 0o600, flags: "wx" }), { signal });
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (bytes !== asset.size || `sha256:${hash.digest("hex")}` !== asset.digest) throw new Error("llama.cpp SHA-256 verification failed");
}

// Both GNU tar (Ubuntu) and bsdtar (macOS) list one flat directory with local library links.
// Validate before extraction and explicitly request only the server, libraries and license.
export function engineMembers(listing, root) {
  const files = [];
  const names = new Set();
  const links = [];
  let expanded = 0;
  for (const line of listing.trimEnd().split("\n")) {
    const entry = line.match(
      /^([dl-])[rwx-]{9}\s+(?:\d+\s+\S+\s+\S+|\S+\/\S+)\s+(\d+)\s+(?:\d{4}-\d\d-\d\d \d\d:\d\d|[A-Za-z]{3}\s+\d+\s+[\d:]+)\s+([\w.-]+)\/([\w.-]*)(?: -> ([\w.-]+))?$/,
    );
    if (!entry || entry[3] !== root) throw new Error("Unexpected llama.cpp archive entry");
    const [, type, size, , name, target] = entry;
    if (type === "d" && !name) continue;
    if (!name || name.startsWith(".") || names.has(name) || type === "d" || (type === "l") !== Boolean(target))
      throw new Error("Invalid llama.cpp archive path");
    names.add(name);
    expanded += Number(size);
    if (expanded > 2048 * MiB || names.size > 512) throw new Error("llama.cpp archive exceeds extraction limit");
    if (target) {
      if (!name.startsWith("lib") || !target.startsWith("lib")) throw new Error("Unsafe llama.cpp library link");
      links.push(target);
    }
    if (/^(?:llama-server|lib[\w.-]+|LICENSE)$/.test(name)) files.push(`${root}/${name}`);
  }
  if (!files.length || links.some((target) => !names.has(target))) throw new Error("Incomplete llama.cpp archive");
  return { files, expanded };
}

async function space(directory, required) {
  const disk = await statfs(directory);
  if (disk.bavail * disk.bsize < required + 256 * MiB) throw new Error("Free up disk space to install llama.cpp.");
}

async function unpack(path, directory, root, signal) {
  const options = { signal, timeout: 120000, maxBuffer: MiB, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } };
  const { stdout } = await run("/usr/bin/tar", ["-tvzf", path], options);
  const { files, expanded } = engineMembers(stdout, root);
  await space(directory, expanded);
  await run("/usr/bin/tar", ["-xzf", path, "--strip-components=1", "--no-same-owner", "--no-same-permissions", "-C", directory, ...files], options);
}

async function validate(directory, version, backend, signal) {
  const executable = join(directory, "llama-server");
  if (!(await lstat(directory)).isDirectory() || !(await lstat(executable)).isFile()) throw new Error("Missing llama.cpp server");
  const probe = async (option) => {
    const { stdout, stderr } = await run(executable, [option], { cwd: directory, timeout: 60000, signal });
    return stdout + stderr;
  };
  const identity = await probe("--version");
  if (!new RegExp(`(?:build |version: )${version.slice(1)}\\b`).test(identity))
    throw new Error("The installed llama.cpp build does not match the requested version");
  if (backend !== "CPU") {
    const devices = await probe("--list-devices");
    const device = { CUDA: /^\s*CUDA\d+:/im, Metal: /^\s*(Metal|MTL)\d+:/im, Vulkan: /^\s*Vulkan\d+:.*(?:AMD|Radeon)/im };
    if (!device[backend]?.test(devices)) backend = "CPU";
  }
  const engine = { executable, workingDirectory: directory, version, backend };
  if (backend === "CUDA") {
    engine.commit = identity.match(/\bcommit ([a-f0-9]{7,40})\b/)?.[1];
    engine.flashPairs = await inspectCudaLibrary(join(directory, "libggml-cuda.so"), signal).catch(() => 0);
    signal.throwIfAborted();
  }
  return engine;
}

// Build only the matching dynamic CUDA backend. Neither an installed engine
// nor the verified download is modified until a separate candidate passes.
export async function expandCuda(engine, { staging, commit, signal, onProgress, compile = buildCudaFlash }) {
  if (engine.backend !== "CUDA" || engine.flashPairs) return engine;
  const limited = (flashReason) => ({ ...engine, flashReason });
  try {
    if (!engine.commit || !/^[0-9a-f]{40}$/.test(commit) || !commit.startsWith(engine.commit)) return limited("source");
    const result = await compile({ staging, version: engine.version, commit, signal, onProgress });
    signal.throwIfAborted();
    if (!result.path) return limited(result.reason);
    await onProgress({ message: "Verifying CUDA kernels and GPU access", bytes: 0, totalBytes: 0 });
    const candidate = join(staging, "candidate");
    await cp(engine.workingDirectory, candidate, { recursive: true, verbatimSymlinks: true, filter: (path) => basename(path) !== "libggml-cuda.so" });
    await rename(result.path, join(candidate, "libggml-cuda.so"));
    const tested = await validate(candidate, engine.version, "CUDA", signal);
    if (tested.backend !== "CUDA" || !tested.flashPairs || tested.flashPairs !== result.pairs) return limited("validation");
    return tested;
  } catch {
    signal.throwIfAborted();
    return limited("build");
  }
}

async function state(directory) {
  const index = await readPrivateJson(join(directory, "managed-engine.json"), null);
  if (!isBuildTag(index?.currentVersion) || !index.builds || typeof index.builds !== "object" || Array.isArray(index.builds))
    return { currentVersion: null, builds: {} };
  return index;
}

export async function checkEngineUpdate({ directory, signal = new AbortController().signal }) {
  const { currentVersion } = await state(directory);
  const { version: latestVersion } = await getBuild(null, signal);
  return { currentVersion, latestVersion, updateAvailable: !currentVersion || Number(currentVersion.slice(1)) < Number(latestVersion.slice(1)) };
}

export async function installEngine({ directory, signal, onProgress = () => {}, update = false, repair = false, version }) {
  if (version != null && !isBuildTag(version)) throw new Error("Invalid llama.cpp build number");
  signal = AbortSignal.any([AbortSignal.timeout(90 * 60 * 1000), ...(signal ? [signal] : [])]);
  signal.throwIfAborted();
  directory = resolve(directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const index = await state(directory);
  const publish = async (engine, folder, backend) => {
    signal.throwIfAborted();
    index.currentVersion = engine.version;
    index.builds[engine.version] = { folder, backend, flashPairs: engine.flashPairs, flashReason: engine.flashReason };
    await writePrivateJson(join(directory, "managed-engine.json"), index);
    return engine;
  };

  let build;
  if (update && !version) {
    await onProgress({ message: "Checking llama.cpp releases", bytes: 0, totalBytes: 0 });
    build = await getBuild(null, signal);
    version = Number(index.currentVersion?.slice(1)) > Number(build.version.slice(1)) ? index.currentVersion : build.version;
  }
  version ??= index.currentVersion;
  const cached = index.builds[version];
  const prefix = `${process.platform}-${process.arch}-`;
  const checkCoverage = (engine) => {
    signal.throwIfAborted();
    if (update && index.builds[index.currentVersion]?.flashPairs && !engine.flashPairs)
      throw new Error("Couldn’t verify all CUDA Flash Attention kernels. Your previous engine was kept.");
  };
  const activate = async (engine, staging, backend) => {
    checkCoverage(engine);
    const folder = `${prefix}${engine.version}-${staging.slice(-6)}`;
    const workingDirectory = join(directory, folder);
    await rename(engine.workingDirectory, workingDirectory);
    try {
      return await publish({ ...engine, workingDirectory, executable: join(workingDirectory, "llama-server") }, folder, backend);
    } catch (error) {
      await rm(workingDirectory, { recursive: true, force: true });
      throw error;
    }
  };
  if (
    cached &&
    ["CPU", "Metal", "CUDA", "Vulkan"].includes(cached.backend) &&
    new RegExp(`^${prefix}${version}-[a-zA-Z0-9]{6}$`).test(cached.folder)
  ) {
    await onProgress({ message: `Checking llama.cpp ${version}`, bytes: 0, totalBytes: 0 });
    const cachedEngine = await validate(join(directory, cached.folder), version, cached.backend, signal).catch(() => null);
    signal.throwIfAborted();
    if (repair && cachedEngine?.backend === "CPU" && cached.backend === "CPU" && (await cudaVersion(signal))) {
      build = await getBuild(version, signal).catch(() => null);
      signal.throwIfAborted();
    }
    if (cachedEngine && !((update || repair) && ["Vulkan", "CUDA"].includes(build?.backend) && cached.backend !== build.backend)) {
      if (cachedEngine.backend === "CUDA" && !cachedEngine.flashPairs) {
        cachedEngine.flashReason = cached.flashReason;
        if (repair || update) {
          const staging = await mkdtemp(join(directory, ".install-"));
          try {
            const commit = build?.version === version ? build.commit : (await releaseList(version, signal).catch(() => []))[0]?.target_commitish;
            signal.throwIfAborted();
            const expanded = await expandCuda(cachedEngine, { staging, commit, signal, onProgress });
            if (expanded.flashPairs) return await activate(expanded, staging, "CUDA");
            cachedEngine.flashReason = expanded.flashReason;
          } finally {
            await rm(staging, { recursive: true, force: true });
          }
        }
      }
      checkCoverage(cachedEngine);
      return index.currentVersion === version ? cachedEngine : publish(cachedEngine, cached.folder, cached.backend);
    }
  }

  await onProgress({ message: "Preparing llama.cpp", bytes: 0, totalBytes: 0 });
  if (!build || build.version !== version) build = await getBuild(version, signal);
  const totalBytes = build.assets.reduce((sum, asset) => sum + asset.size, 0);
  if (
    build.assets.some(({ size, digest }) => !Number.isSafeInteger(size) || size <= 0 || !/^sha256:[a-f0-9]{64}$/.test(digest)) ||
    totalBytes > 1200 * MiB
  )
    throw new Error("Missing or invalid llama.cpp release size or SHA-256 digest");
  await space(directory, totalBytes);
  const staging = await mkdtemp(join(directory, ".install-"));
  const payload = join(staging, "engine");
  try {
    await mkdir(payload, { mode: 0o700 });
    let bytes = 0;
    for (const asset of build.assets) {
      const archive = join(staging, asset.name);
      const runtime = asset.name.startsWith("cudart-");
      const message = runtime ? "Downloading NVIDIA runtime" : `Downloading llama.cpp ${build.version}`;
      await downloadArchive(archive, asset, build.version, (offset) => onProgress({ message, bytes: bytes + offset, totalBytes }), signal);
      bytes += asset.size;
      await onProgress({ message: "Unpacking verified llama.cpp files", bytes, totalBytes });
      await unpack(archive, payload, runtime ? basename(asset.name, ".tar.gz") : `llama-${build.version}`, signal);
      await unlink(archive);
    }
    await onProgress({ message: "Testing llama.cpp", bytes, totalBytes });
    const engine = await validate(payload, build.version, build.backend, signal);
    const expanded = await expandCuda(engine, { staging, commit: build.commit, signal, onProgress });
    return await activate(expanded, staging, build.backend);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
