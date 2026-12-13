import { readFile } from "node:fs/promises";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

// A sibling set identifies one physical core, including across sockets. Count
// only CPUs the OS lets this process use, even in a restricted Linux cpuset.
export async function detectPhysicalCores({
  platform = process.platform,
  logical = os.cpus().length,
  available = os.availableParallelism(),
  read = (path) => readFile(path, "utf8"),
  sysctl = async () => (await exec("/usr/sbin/sysctl", ["-n", "hw.physicalcpu"], { timeout: 3000 })).stdout,
} = {}) {
  const capacity = Math.max(1, Math.min(logical, available));
  try {
    if (platform === "darwin") {
      const n = Number(await sysctl());
      if (Number.isInteger(n) && n > 0) return Math.min(n, capacity);
    } else if (platform === "linux") {
      const list = (await read("/proc/self/status")).match(/^Cpus_allowed_list:\s*([0-9,-]+)/m)?.[1];
      const cpus = [];
      for (const range of list?.split(",") ?? []) {
        const [start, end = start] = range.split("-").map(Number);
        for (let i = start; i <= end; i++) cpus.push(i);
      }
      const groups = await Promise.all(
        cpus.map(async (cpu) => (await read(`/sys/devices/system/cpu/cpu${cpu}/topology/thread_siblings_list`)).trim()),
      );
      if (groups.length && groups.every(Boolean)) return Math.min(new Set(groups).size, capacity);
    }
  } catch {
    /* OS topology may be hidden in a container. */
  }
  return Math.min(capacity, Math.max(1, Math.floor(logical / 2)));
}
