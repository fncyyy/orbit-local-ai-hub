import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createLlamaLaunchConfig } from "../agent/inference-launch.mjs";
import { createLaunchJobs } from "../agent/launch-jobs.mjs";
import { selectEngineBuild } from "../agent/managed-engine.mjs";
import { automaticLaunch } from "../agent/starter-models.mjs";
import { fallbackGpuTelemetry } from "../agent/telemetry.mjs";
import { resolveManagedArguments } from "../agent/launch-preflight.mjs";
import { migrateLaunchPreset, upgradePresets } from "../agent/launch-presets.mjs";

const model = {
  path: "/tmp/selected.gguf",
  sizeBytes: 2 * 1024 ** 3,
  metadata: { architecture: "llama", contextLength: 32768, blockCount: 32, headCount: 32, headCountKv: 4, keyLength: 64, valueLength: 64 },
};
const system = { memory: { totalBytes: 32 * 1024 ** 3 }, cpu: { cores: 8 } };
const automatic = automaticLaunch({ model, system, backend: "Metal" });
const engine = { executable: "/engine/llama-server", workingDirectory: "/engine" };
const config = createLlamaLaunchConfig(automatic, engine, 4000);
const previous = createLlamaLaunchConfig({ ...automatic, modelPath: "/tmp/previous.gguf" }, engine, 4000);

test("managed launches use verified lightweight settings after a GPU allocation failure", async () => {
  const state = {};
  const attempts = [];
  let checked;
  const jobs = createLaunchJobs({
    store: { update: async (fn) => fn(state) },
    prepare: async () => ({ config, previous, service: { localEngine: {}, port: 4000 } }),
    restart: async (prepared) => attempts.push(prepared.config),
    waitHealthy: async () => {
      if (attempts.length === 1) throw new Error("VK_ERROR_OUT_OF_DEVICE_MEMORY");
      return { healthy: true };
    },
    preflight: async (next) => {
      assert.equal(next.gpuLayers, 0);
      assert.ok(next.context < config.context);
    },
    verify: async (prepared) => {
      checked = prepared.config;
    },
    rollback: async () => assert.fail("no rollback required"),
  });
  await jobs.start(config);
  for (let i = 0; i < 50 && jobs.current(); i++) await setImmediate();
  assert.equal(state.launchJobs[0].status, "ready");
  assert.equal(attempts.length, 2);
  assert.equal(checked, attempts[1]);
  assert.equal(state.lastWorkingLaunch.config, checked);
});

test("a healthy service without a valid chat reply rolls back and never replaces last working settings", async () => {
  const state = { lastWorkingLaunch: { config: previous } };
  let reverted;
  const jobs = createLaunchJobs({
    store: { update: async (fn) => fn(state) },
    prepare: async () => ({ config, previous, wasRunning: true, service: { localEngine: {}, port: 4000 } }),
    restart: async () => {},
    waitHealthy: async () => ({ healthy: true }),
    verify: async () => {
      throw new Error("No reply");
    },
    rollback: async (prepared) => {
      reverted = prepared.previous;
    },
  });
  await jobs.start(config);
  for (let i = 0; i < 50 && jobs.current(); i++) await setImmediate();
  assert.equal(state.launchJobs[0].status, "failed");
  assert.equal(state.launchJobs[0].rolledBack, true);
  assert.equal(reverted, previous);
  assert.equal(state.lastWorkingLaunch.config, previous);
});

test("AMD sysfs metrics and Vulkan backend use measured available memory and conservative fallback", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "orbit-gpu-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const device = join(root, "card1", "device");
  await mkdir(device, { recursive: true });
  assert.equal(await fallbackGpuTelemetry(root), null);
  await writeFile(join(device, "vendor"), "0x1002\n");
  const unavailable = await fallbackGpuTelemetry(root);
  assert.equal(unavailable[0].memoryUsedMiB, null);
  assert.equal(automaticLaunch({ model, system: { ...system, gpu: unavailable }, backend: "Vulkan" }).gpuLayers, 0);
  await writeFile(join(device, "mem_info_vram_total"), String(8 * 1024 ** 3));
  await writeFile(join(device, "mem_info_vram_used"), String(1024 ** 3));
  const gpu = await fallbackGpuTelemetry(root);
  assert.equal(gpu[0].memoryTotalMiB, 8192);
  assert.equal(automaticLaunch({ model, system: { ...system, gpu }, backend: "Vulkan" }).gpuLayers, -1);
  const assets = ["ubuntu-x64", "ubuntu-vulkan-x64"].map((target) => ({ name: `llama-b13590-bin-${target}.tar.gz` }));
  const list = [{ tag_name: "b13590", assets }];
  const platform = { platform: "linux", arch: "x64" };
  assert.equal(selectEngineBuild(list, { ...platform, amd: true }).backend, "Vulkan");
  assert.equal(selectEngineBuild(list, platform).backend, "CPU");
});

test("launch preferences respect model context and available memory", () => {
  const choose = (preference) => automaticLaunch({ model, system, backend: "CPU", preference }).context;
  assert.ok(choose("context") > choose("balanced"));
  assert.ok(choose("speed") < choose("balanced"));
  assert.ok(choose("context") <= model.metadata.contextLength);
});

test("resolve generated flags without changing user-supplied extras or saved intent", () => {
  const args = ["--flash-attn", "on", "--no-mmap", "--metrics", "--parallel", "1", "--user-setting"];
  const result = resolveManagedArguments({ args, parallel: 1, extraArgs: ["--user-setting"] }, "--load-mode TYPE\n--parallel N");
  assert.deepEqual(result.args, ["--load-mode", "none", "--parallel", "1", "--user-setting"]);
  assert.deepEqual(result.skipped, ["--flash-attn", "--metrics"]);
  assert.equal(args[0], "--flash-attn");
});

test("compatible preset migration preserves quoted paths, unknowns and conflicting intent", () => {
  const input = { extra: "--flash-attn off --no-mmap --parallel 2 --mmproj '/models/vision one.gguf'" };
  const bad = { parallel: 1, context: 128, extra: "-np 3 --outdated" };
  const state = { presets: [{ settings: input }, { settings: bad }] };
  upgradePresets(state);
  assert.deepEqual(state.presets[0].settings, { extra: "--mmproj '/models/vision one.gguf'", memoryMap: false, parallel: 2, flashAttention: false });
  assert.equal(state.presets[1].settings, bad);
  const review = migrateLaunchPreset(bad, "--parallel N");
  assert.equal(review.issues.length, 3);
  assert.match(review.issues.join(" "), /context.*conflicts.*outdated/);
});
