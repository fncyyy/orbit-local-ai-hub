import { spawn } from "node:child_process";
import { access, lstat, readFile, statfs } from "node:fs/promises";
import { availableParallelism, freemem } from "node:os";
import { join } from "node:path";

// Verify the exported CUDA kernels, not the CLI's broader list of cache formats.
// A complete matrix has every ordered pair for each supported vector head size.
export function flashMatrix(symbols) {
  const pairs = new Map();
  const types = new Set();
  for (const [, head, k, v] of symbols.matchAll(/ggml_cuda_flash_attn_ext_vec_case<(\d+), \(ggml_type\)(\d+), \(ggml_type\)(\d+)>/g)) {
    if (!pairs.has(head)) pairs.set(head, new Set());
    pairs.get(head).add(k + "-" + v);
    types.add(k);
    types.add(v);
  }
  // f16, q4_0, q4_1, q5_0, q5_1, q8_0 and bf16 are the original CUDA types.
  if (!["1", "2", "3", "6", "7", "8", "30"].every((type) => types.has(type))) return 0;
  if (!["64", "128", "256"].every((head) => pairs.has(head))) return 0;
  return [...pairs.values()].every((set) => set.size === types.size ** 2) ? types.size ** 2 : 0;
}

// Kill the entire build (including Ninja and nvcc children) on cancellation.
// Do not forward the user's credentials, Git configuration or CMake overrides.
function command(program, args, { cwd, signal, env, progress }) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const abort = () => {
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    let stdout = "";
    let stderr = "";
    let progressError;
    child.stdout.on("data", (chunk) => {
      stdout = (stdout + chunk).slice(-2_000_000);
      const step = chunk.toString().match(/\[(\d+)\/(\d+)\]/);
      if (step && progress) {
        Promise.resolve()
          .then(() => progress(Number(step[1]), Number(step[2])))
          .catch((error) => {
            progressError = error;
            abort();
          });
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-1000);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else if (progressError) reject(progressError);
      else if (code) reject(new Error(`${program} failed (${code}): ${stderr || stdout.slice(-500)}`));
      else if (code !== 0) reject(new Error("CUDA build terminated"));
      else resolve(stdout.trim());
    });
  });
}

export async function inspectCudaLibrary(path, signal) {
  if (!(await lstat(path)).isFile()) throw new Error("Missing CUDA library");
  const symbols = await command("/usr/bin/nm", ["-D", "--defined-only", "--demangle", path], { signal, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } });
  return flashMatrix(symbols);
}

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const GiB = 1024 ** 3;
const ccclCommit = "5fb1013e3c6f72877a2ebd30f54fe5158d64eec4";

export async function buildCudaFlash({ staging, version, commit, signal, onProgress }) {
  if (!/^b[1-9]\d{0,8}$/.test(version) || !/^[0-9a-f]{40}$/.test(commit)) throw new Error("Missing release commit");
  const disk = await statfs(staging);
  if (disk.bavail * disk.bsize < 4 * GiB) return { reason: "space" };
  const env = {
    PATH: "/usr/local/cuda/bin:/usr/local/bin:/usr/bin:/bin",
    HOME: staging,
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https",
  };
  const exec = (program, args, progress) => command(program, args, { cwd: staging, signal, env, progress });
  let toolkit;
  try {
    toolkit = (await exec("nvcc", ["--version"])).match(/release (\d+\.\d+)/)?.[1];
    await Promise.all(["git", "ninja", "cmake", "g++", "nm"].map((tool) => exec(tool, ["--version"])));
  } catch {
    signal.throwIfAborted();
    return { reason: "tools" };
  }
  if (!toolkit || Number(toolkit) < 12) return { reason: "tools" };
  // Recent Ubuntu releases can default to GCC newer than nvcc supports.
  if (Number(toolkit) < 13 && (await exists("/usr/bin/g++-13")) && (await exists("/usr/bin/gcc-13"))) {
    env.CC = "/usr/bin/gcc-13";
    env.CXX = env.CUDAHOSTCXX = "/usr/bin/g++-13";
  }
  const download = async (repo, tag, sha, folder) => {
    await exec("git", [
      "clone",
      "--quiet",
      "--depth=1",
      "--single-branch",
      "--branch",
      tag,
      "--no-checkout",
      "https://github.com/" + repo + ".git",
      folder,
    ]);
    if ((await exec("git", ["-C", folder, "rev-parse", "HEAD"])) !== sha) throw new Error("CUDA source revision mismatch");
    await exec("git", ["-C", folder, "checkout", "--quiet", "--detach", sha]);
  };
  await onProgress({ message: "Fetching verified sources for NVIDIA Flash Attention", bytes: 0, totalBytes: 0 });
  await download("ggml-org/llama.cpp", version, commit, "src");
  const args = [
    "-S",
    "src",
    "-B",
    "build",
    "-G",
    "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_INSTALL_RPATH=$ORIGIN",
    "-DCMAKE_BUILD_WITH_INSTALL_RPATH=ON",
    "-DGGML_BACKEND_DL=ON",
    "-DGGML_NATIVE=OFF",
    "-DGGML_CUDA=ON",
    "-DGGML_CUDA_NCCL=OFF",
    "-DCMAKE_CUDA_ARCHITECTURES=native",
    "-DGGML_CUDA_FA=ON",
    "-DGGML_CUDA_FA_QUANTS=all",
    "-DFETCHCONTENT_FULLY_DISCONNECTED=ON",
    "-DLLAMA_BUILD_UI=OFF",
    "-DLLAMA_BUILD_TESTS=OFF",
    "-DLLAMA_BUILD_EXAMPLES=OFF",
    "-DLLAMA_BUILD_TOOLS=OFF",
    "-DLLAMA_BUILD_APP=OFF",
  ];
  if (Number(toolkit) < 13.5) {
    await download("NVIDIA/cccl", "v3.4.3", ccclCommit, "cccl");
    args.push("-DGGML_CUDA_CCCL_VERSION=v3.4.3", "-DFETCHCONTENT_SOURCE_DIR_CCCL=" + join(staging, "cccl"));
  }
  const configured = await exec("cmake", args);
  const combinations = configured.match(/FlashAttention K-V type combinations: ([^\r\n]+)/)?.[1].split(";");
  const cache = await readFile(join(staging, "build/CMakeCache.txt"), "utf8");
  if (!combinations?.length || !/^GGML_CUDA_FA_QUANTS:STRING=all$/m.test(cache) || !/^GGML_CUDA_FA:BOOL=ON$/m.test(cache))
    throw new Error("Full CUDA Flash Attention was not configured");
  const memory = await readFile("/proc/meminfo", "utf8").catch(() => "");
  const available = Number(memory.match(/^MemAvailable:\s+(\d+)/m)?.[1]) * 1024 || freemem();
  if (available < 3 * GiB) return { reason: "memory" };
  const jobs = Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2), Math.floor((available - GiB) / (2 * GiB))));
  const report = (step, total) =>
    onProgress({
      message: `Compiling NVIDIA Flash Attention${total ? " · " + step + " of " + total : " · this can take several minutes"}`,
      bytes: 0,
      totalBytes: 0,
    });
  await report();
  await exec("nice", ["-n", "10", "cmake", "--build", "build", "--target", "ggml-cuda", "--parallel", String(jobs)], report);
  const path = join(staging, "build/bin/libggml-cuda.so");
  const pairs = await inspectCudaLibrary(path, signal);
  if (!pairs || pairs !== new Set(combinations).size) throw new Error("Incomplete Flash Attention kernel matrix");
  return { path, pairs };
}
