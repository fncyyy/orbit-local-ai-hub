import test from "node:test";
import assert from "node:assert/strict";
import { detectPhysicalCores } from "../agent/cpu-topology.mjs";
import { simpleSupport } from "../agent/launch-preflight.mjs";
import { simpleOptions } from "../agent/starter-models.mjs";
import { simplePlan } from "../agent/simple-launch.mjs";

test("Linux topology counts physical cores only once, including a partial cpuset", async () => {
  const options = { platform: "linux", available: 16, logical: 16 };
  const read = async (path) => (path === "/proc/self/status" ? "Cpus_allowed_list:\t0-15" : String(Number(path.match(/cpu(\d+)\//)[1]) % 8));
  assert.equal(await detectPhysicalCores({ ...options, read }), 8);
  assert.equal(
    await detectPhysicalCores({ ...options, read: async (path) => (path === "/proc/self/status" ? "Cpus_allowed_list:\t0-2,8-10,15" : read(path)) }),
    4,
  );
  assert.equal(await detectPhysicalCores({ ...options, platform: "darwin", sysctl: async () => "10\n" }), 10);
});
test("only engines offering flash attention and both cache types receive quantized K and V", () => {
  const flags = "-fa, --flash-attn [on|off]\n-ctk, --cache-type-k TYPE q8_0\n-ctv, --cache-type-v TYPE q8_0\n--load-mode MODE";
  const model = { sizeBytes: 1024, trainedContext: 8192 };
  const support = simpleSupport(flags);
  assert.equal(support.q8, true);
  assert.equal(simpleSupport(flags.split("\n").slice(1).join("\n")).q8, false);
  assert.equal(simpleSupport(flags.replace("--cache-type-v", "--other")).q8, false);
  const legacy = simplePlan({ model, support: simpleSupport("--model") });
  assert.deepEqual(legacy.config.extraArgs, []);
  assert.equal(legacy.cacheType, "f16");
  assert.equal(legacy.config.flashAttention, false);
});
test("Simple API rejects invalid custom context, presets, CPU and cache choices", () => {
  for (const bad of [
    { context: 511 },
    { context: 1048577 },
    { context: 2048.5 },
    { context: "4096" },
    { preference: "__proto__" },
    { usage: "all" },
    { cache: "q4" },
  ])
    assert.throws(() => simpleOptions(bad));
  for (const context of [512, 1048576]) assert.equal(simpleOptions({ context }).context, context);
});
