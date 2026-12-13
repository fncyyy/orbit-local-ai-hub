import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Inference applies the selected model and settings instead of only starting the old service", async () => {
  const source = await readFile(new URL("../app/workspace-pages.tsx", import.meta.url), "utf8");

  assert.match(source, /\/api\/inference\/launch-config/);
  assert.match(source, /modelPath:\s*selectedModelPath/);
  assert.match(source, /context,\s*gpuLayers,\s*threads,\s*batch,\s*microBatch/);
  assert.match(source, /applyLaunch/);
  assert.doesNotMatch(source, /useState\("--flash-attn/);
  assert.match(source, /sanitizeAdditionalArguments/);
  assert.match(source, /setExtra\(sanitizeAdditionalArguments\(fields\.extra\)\)/, "preset arguments must be sanitized before entering the editor");
  assert.match(source, /extra:\s*cleanExtra/);
  assert.match(source, /host:\s*launchHost/);
  assert.match(source, /Bind address/);
  assert.match(source, /setLaunchResult/);
  assert.match(source, /launch-result/);
});

test("launch settings follow the active stack instead of a hardcoded llama-cpp service", async () => {
  const server = (await Promise.all(["server.mjs", "routes/inference.mjs", "routes/services.mjs"].map((file) => readFile(new URL(`../agent/${file}`, import.meta.url), "utf8")))).join("\n");
  const page = await readFile(new URL("../app/workspace-pages.tsx", import.meta.url), "utf8");
  const center = await readFile(new URL("../app/command-center.tsx", import.meta.url), "utf8");

  assert.equal((server.match(/serviceById\("llama-cpp"\)/g) ?? []).length, 1, "only the fallback may name llama-cpp");
  assert.doesNotMatch(server, /id === "llama-cpp"/);
  assert.match(server, /\/api\/inference\/stacks/);
  assert.match(server, /\/api\/inference\/active/);
  assert.match(server, /await selectInferenceService\(id\);\s*const \{ value, service \} = await inferenceLaunchState\(\)/, "starting a stack must make it the active one first");
  assert.doesNotMatch(page, /\/api\/services\/llama-cpp\//);
  assert.doesNotMatch(center, /\/api\/services\/llama-cpp\//);
  assert.match(page, /switchStack/);
});

test("stopping an inference stack is a kill switch that skips the busy guard", async () => {
  const server = await readFile(new URL("../agent/routes/services.mjs", import.meta.url), "utf8");
  const guard = server.indexOf('isInferenceId(id) && action === "stop"');
  const busy = server.indexOf('Wait for active inference work to finish"');

  assert.ok(guard !== -1 && busy !== -1 && guard < busy, "stop must be handled before the busy check");
  assert.match(server, /\}\s*else if \(\s*isInferenceId\(id\) &&\s*\(\s*inferenceGateway\.busy\(\)/, "the busy check must only apply to the other actions");
  assert.match(server, /cancel\.call\(runner, typeof running === "object" \? running\.id : running\)/, "running jobs are cancelled so they cannot relaunch the server");
});

test("additional arguments keep raw typing (trailing spaces) and only tidy on blur", async () => {
  const source = await readFile(new URL("../app/workspace-pages.tsx", import.meta.url), "utf8");
  const textarea = source.slice(source.indexOf("<span>Additional arguments</span>"), source.indexOf("rows={3}", source.indexOf("<span>Additional arguments</span>")));
  assert.match(textarea, /value=\{extra\}/, "the editor must show the raw text, not a trimmed copy");
  assert.match(textarea, /onChange=\{\(e\) => setExtra\(e\.target\.value\)\}/, "sanitizing on every keystroke deletes a space typed at the end");
  assert.match(textarea, /onBlur=\{\(\) => setExtra\(cleanExtra\)\}/);
});
