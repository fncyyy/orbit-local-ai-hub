import assert from "node:assert/strict";
import test from "node:test";
import { launchCapabilities, stripCapabilityArguments } from "../agent/launch-capabilities.mjs";
import { createLlamaLaunchConfig, publicLaunchConfig } from "../agent/inference-launch.mjs";
import { inspectLaunchFlags } from "../agent/launch-preflight.mjs";
import { createGatewayModelLoader, gatewayPresetConfig } from "../agent/gateway-launch.mjs";
import { clientSnippets } from "../app/client-snippets.mjs";
import { applicablePreset, presetDiff } from "../app/preset-diff.mjs";

const current = { executable: "/fixture/llama-server", workingDirectory: "/fixture", host: "0.0.0.0" };
const fields = { modelPath: "/fixture/a.gguf", context: 4096, gpuLayers: 10, threads: 8, batch: 512, microBatch: 128 };

test("slot detection uses explicit launch arguments with conservative fallback and no network probes", () => {
  for (const args of [[], ["--parallel", "-1"], ["--parallel=0"], ["-np", "bad"], ["--parallel"]]) assert.equal(launchCapabilities({ args }).slots, 1);
  for (const args of [["--parallel", "2"], ["-np", "2"], ["--parallel=2"], ["-np=2"]]) assert.equal(launchCapabilities({ args }).slots, 2);
  for (const flag of ["--embedding", "--embeddings"]) assert.equal(launchCapabilities({ args: [flag] }).embeddings, true);
  assert.deepEqual(launchCapabilities({ args: ["--parallel", "2", "--embeddings=false"] }), { slots: 2, embeddings: false });
  assert.deepEqual(stripCapabilityArguments(["--jinja", "-np", "2", "--embeddings", "--parallel=3"]), ["--jinja"]);
});

test("launch form validates 1-8 slots and embeddings, generates flags, and preflight enforces installed support", () => {
  const value = createLlamaLaunchConfig({ ...fields, parallel: 2, embeddings: true }, current, 1234);
  assert.deepEqual(launchCapabilities(value), { slots: 2, embeddings: true });
  assert.match(publicLaunchConfig(value).displayCommand, /--parallel 2 --embedding/);
  assert.equal(createLlamaLaunchConfig(fields, current, 1234).parallel, 1);
  assert.equal(createLlamaLaunchConfig(fields, current, 1234).embeddings, false);
  for (const parallel of [0, 9, 1.5, "invalid"]) assert.throws(() => createLlamaLaunchConfig({ ...fields, parallel }, current, 1234), /Parallel slots/);
  assert.throws(() => createLlamaLaunchConfig({ ...fields, embeddings: "true" }, current, 1234), /boolean/);
  const flags = ["--parallel", "2", "--embedding"];
  assert.deepEqual(inspectLaunchFlags(flags, "  -np, --parallel N\n  --embedding, --embeddings"), []);
  assert.equal(inspectLaunchFlags(flags, "  --model FNAME").length, 2);
  assert.equal(inspectLaunchFlags([...flags, "-np", "3"], "  -np, --parallel N\n  --embedding, --embeddings").length, 1);
  assert.throws(() => createLlamaLaunchConfig({ ...fields, parallel: 2, extra: "-np 3" }, current, 1234), /controlled by the launch form/);
});

test("legacy capability extras survive launch normalization and populate dedicated controls on read", () => {
  const legacy = createLlamaLaunchConfig({ ...fields, extra: "-np 2 --embeddings --jinja" }, current, 1234);
  assert.deepEqual(launchCapabilities(legacy), { slots: 2, embeddings: true });
  assert.deepEqual(legacy.extraArgs, ["--jinja"]);
  const editedLegacy = createLlamaLaunchConfig({ ...fields, args: ["-np", "1"], extra: "-np 2 --embeddings" }, current, 1234);
  assert.deepEqual(launchCapabilities(editedLegacy), { slots: 2, embeddings: true });
  const publicValue = publicLaunchConfig({ ...legacy, parallel: undefined, embeddings: undefined, extraArgs: ["-np", "2", "--embeddings", "--jinja"] });
  assert.equal(publicValue.parallel, 2); assert.equal(publicValue.embeddings, true);
  assert.deepEqual(publicValue.extraArgs, ["--jinja"]);
  assert.deepEqual(applicablePreset({ parallel: 2, embeddings: true }), { parallel: 2, embeddings: true });
  assert.deepEqual(presetDiff({ parallel: 1, embeddings: false }, { parallel: 2, embeddings: true }).map((entry) => entry.key), ["parallel", "embeddings"]);
  assert.match(clientSnippets("http://fixture/v1", "vectors").find((item) => item.id === "embeddings").code, /embeddings.create\(model="vectors", input=/);
});

test("loader trusts process-matched slots only and matches entire launch plus stack for sharing", async () => {
  const config = { ...current, ...fields, args: ["--parallel", "2", "--embedding"] };
  let verified = true;
  let desired = config;
  let stack = "fixture";
  const loader = createGatewayModelLoader({ getLaunchState: async () => ({ service: { id: "fixture" }, value: config }),
    getAlias: async () => ({ serviceId: stack, config: desired }), inspectRuntime: async () => ({ healthy: true, model: { path: config.modelPath, alias: "actual" } }), matchesRunningConfig: async () => verified,
  });
  const item = { alias: "current", signal: new AbortController().signal };
  const prepared = await loader(item);
  assert.equal(prepared.slots, 2); assert.equal(prepared.embeddings, true);
  assert.equal(await loader.canShare({ alias: "same" }, prepared), true);
  desired = { ...config, args: ["--parallel", "1", "--embedding"] };
  assert.equal(await loader.canShare({ alias: "same" }, prepared), false);
  desired = { ...config, modelPath: "/fixture/different.gguf" };
  assert.equal(await loader.canShare({ alias: "same" }, prepared), false);
  desired = config; stack = "other";
  assert.equal(await loader.canShare({ alias: "same" }, prepared), false);
  verified = false;
  const unverified = await loader(item);
  assert.equal(unverified.slots, 1); assert.equal(unverified.embeddings, false);
  assert.equal(await loader.canShare(item, unverified), false);
});


test("legacy presets move capability flags to controls and preserve them when captured as gateway aliases", () => {
  const extra = "--jinja -np 2 --embeddings";
  assert.deepEqual(applicablePreset({ extra }), { parallel: 2, embeddings: true, extra: "--jinja" });
  const baseline = createLlamaLaunchConfig(fields, current, 1234);
  const snapshot = gatewayPresetConfig({ modelPath: fields.modelPath, settings: { extra } }, baseline, 1234);
  assert.deepEqual(launchCapabilities(snapshot), { slots: 2, embeddings: true });
  assert.deepEqual(snapshot.extraArgs, ["--jinja"]);
  assert.throws(() => gatewayPresetConfig({ modelPath: fields.modelPath, settings: { parallel: 3, extra } }, baseline, 1234), /controlled by the launch form/);
});
