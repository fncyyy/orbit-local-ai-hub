import assert from "node:assert/strict";
import test from "node:test";
import { inspectLaunchFlags, launchPreflight } from "../agent/launch-preflight.mjs";
import { mkdtemp, writeFile, truncate, rm } from "node:fs/promises";
import { modelGguf, llamaEntries } from "./gguf-fixture.mjs";

const help = `  -m,    --model FNAME    model file
  -fa, --flash-attn [on|off|auto]    flash attention
  -ngl, --n-gpu-layers N    GPU layers
  --host HOST    bind address
  --jinja    enable templates`;
test("preflight recognizes aliases and equals syntax from executable help", () => {
  assert.deepEqual(inspectLaunchFlags(["--model", "/models/a.gguf", "--flash-attn=on", "-ngl", "-1", "--jinja"], help), []);
});
test("preflight rejects duplicate aliases and unknown options", () => {
  const errors = inspectLaunchFlags(["--flash-attn", "on", "-fa", "off", "--made-up=1"], help);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /repeats/);
  assert.match(errors[1], /not advertised/);
});

test("memory and trained-context warnings are advisory, using real launch argv", async (t) => {
  const dir = await mkdtemp("/tmp/orbit-preflight-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modelPath = `${dir}/model.gguf`;
  await writeFile(modelPath, modelGguf()); await truncate(modelPath, 4 * 1024 ** 3);
  const config = { modelPath, executable: process.execPath, workingDirectory: dir, host: "127.0.0.1", context: 512, gpuLayers: 0,
    args: ["--model", modelPath, "-c", "32768", "-ngl", "all", "-ctk", "q8_0", "-ctv=q4_0"], extraArgs: ["-ctk", "q8_0", "-ctv=q4_0"] };
  const dependencies = { requireModel: async (path) => assert.equal(path, modelPath), port: 0,
    run: async () => ({ stdout: `${help}\n  -c, --ctx-size N\n  -ctk, --cache-type-k TYPE\n  -ctv, --cache-type-v TYPE`, stderr: "" }),
    gpuMemory: async () => 1024 ** 3,
  };
  const result = await launchPreflight(config, dependencies);
  assert.equal(result.ok, true); assert.ok(result.checks.every((check) => check.ok));
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0], /32,768.*4,096/);
  assert.match(result.warnings[1], /exceeds measured capacity.*full offload/);
  const noTelemetry = await launchPreflight(config, { ...dependencies, gpuMemory: async () => { throw new Error("not measured"); } });
  assert.equal(noTelemetry.ok, true); assert.equal(noTelemetry.warnings.length, 1);
  await writeFile(modelPath, Buffer.from("GGUF"));
  const noMetadata = await launchPreflight(config, dependencies);
  assert.equal(noMetadata.ok, true); assert.deepEqual(noMetadata.warnings, []);
  await writeFile(modelPath, modelGguf(llamaEntries().map(([key, type, value]) => [key, type, key === "general.architecture" ? "mamba" : value])));
  assert.equal((await launchPreflight(config, dependencies)).warnings.length, 0);
});
