import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, symlink, truncate, utimes } from "node:fs/promises";
import test from "node:test";
import { performance } from "node:perf_hooks";
import { readGgufMetadata, applyGgufMetadata, GGUF_LIMITS } from "../agent/gguf-metadata.mjs";
import { gguf, llamaEntries, u32, u64 } from "./gguf-fixture.mjs";

async function directory(t) {
  const dir = await mkdtemp("/tmp/orbit-gguf-"); t.after(() => rm(dir, { recursive: true, force: true })); return dir;
}

test("v2/v3 typed metadata overrides filename guesses and defaults head dimensions", async (t) => {
  const dir = await directory(t);
  for (const version of [2, 3]) {
    const path = `${dir}/Wrong-70B-Q8_0.gguf`;
    const entries = [...llamaEntries(), ["llama.expert_count", 10, 8], ["llama.expert_used_count", 2, 2],
      ...[0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12].map((type) => [`ignored.type${type}`, type, 1]),
      ["ignored.float-array", 9, { type: 6, values: [1, 2, 3] }],
    ];
    await writeFile(path, gguf(entries, { version, tensorCount: 291 }));
    const result = await readGgufMetadata(path);
    assert.equal(result.reason, null);
    assert.equal(result.metadata.version, version);
    assert.equal(result.metadata.tensorCount, 291);
    assert.equal(result.metadata.quantization, "Q4_K_M");
    assert.equal(result.metadata.keyLength, 128);
    assert.equal(result.metadata.valueLength, 128);
    assert.equal(result.metadata.chatTemplate, true);
    assert.equal(result.metadata.expertCount, 8);
    const model = applyGgufMetadata({ name: "Wrong", quantization: "Q8_0", parameters: "70B", vision: false }, result);
    assert.equal(model.name, "Real model name"); assert.equal(model.parameters, "8B");
    assert.equal(model.quantization, "Q4_K_M"); assert.equal(model.architecture, "llama");
    assert.equal(model.trainedContext, 4096);
  }
});

test("per-layer KV heads, explicit key/value lengths and projector metadata", async (t) => {
  const dir = await directory(t); const path = `${dir}/model.gguf`;
  const entries = llamaEntries().filter(([key]) => key !== "llama.attention.head_count_kv" && key !== "tokenizer.chat_template");
  entries.push(["llama.attention.head_count_kv", 9, { type: 4, values: [4, 8] }], ["llama.attention.key_length", 4, 64], ["llama.attention.value_length", 4, 96], ["llama.attention.sliding_window", 4, 2048]);
  await writeFile(path, gguf(entries));
  const { metadata } = await readGgufMetadata(path);
  assert.deepEqual(metadata.headCountKv, [4, 8]); assert.equal(metadata.keyLength, 64); assert.equal(metadata.valueLength, 96);
  assert.equal(metadata.slidingWindow, 2048); assert.equal(metadata.chatTemplate, false);
  for (const [filename, architecture] of [["projector.gguf", "clip"], ["mmproj-example.gguf", "llama"]]) {
    const projector = `${dir}/${filename}`; await writeFile(projector, gguf([["general.architecture", 8, architecture]]));
    assert.equal((await readGgufMetadata(projector)).metadata.projector, true);
  }
});

test("120k tokenizer strings stay bounded; 40 sparse multi-GB files read only headers and cache", async (t) => {
  const dir = await directory(t);
  const tokens = Array.from({ length: 120_000 }, (_, index) => `token_${index}`);
  const header = gguf([
    ["tokenizer.ggml.tokens", 9, { type: 8, values: tokens }],
    ["tokenizer.ggml.merges", 9, { type: 8, values: tokens }],
    ["tokenizer.ggml.scores", 9, { type: 6, values: tokens.map(() => 1) }],
    ...llamaEntries(),
  ]);
  const paths = Array.from({ length: 40 }, (_, index) => `${dir}/model-${index}.gguf`);
  await Promise.all(paths.map(async (path) => { await writeFile(path, header); await truncate(path, 4 * 1024 ** 3); }));
  const started = performance.now();
  const results = await Promise.all(paths.map((path) => readGgufMetadata(path)));
  const elapsed = performance.now() - started;
  for (const result of results) {
    assert.equal(result.reason, null); assert.equal(result.metadata.architecture, "llama");
    assert.ok(result.bytesRead < header.length); assert.ok(result.bytesRead <= GGUF_LIMITS.maxBytesRead);
    assert.equal("tokens" in result.metadata, false);
  }
  const cachedAt = performance.now();
  const cached = await Promise.all(paths.map((path) => readGgufMetadata(path)));
  cached.forEach((result, i) => assert.equal(result, results[i]));
  t.diagnostic(`40 × 4 GiB files: cold headers ${elapsed.toFixed(0)} ms; cached ${(performance.now() - cachedAt).toFixed(0)} ms; ${results[0].bytesRead} bytes read/file`);
  // A generous guard for loaded CI; an accidental whole-file scan cannot pass.
  assert.ok(elapsed < 30_000);
});

test("realpath cache is reused and invalidated by size or mtime", async (t) => {
  const dir = await directory(t); const path = `${dir}/a.gguf`; const link = `${dir}/link.gguf`;
  await writeFile(path, gguf()); await symlink(path, link);
  const first = await readGgufMetadata(path); assert.equal(await readGgufMetadata(link), first);
  await utimes(path, new Date(), new Date(Date.now() + 10_000));
  assert.notEqual(await readGgufMetadata(path), first);
  await writeFile(path, gguf([["general.architecture", 8, "clip"]]));
  assert.equal((await readGgufMetadata(path)).metadata.projector, true);
});

test("corrupt, truncated, unknown and big-endian headers fail softly with reasons", async (t) => {
  const dir = await directory(t);
  const bigEndian = Buffer.from(gguf()); bigEndian.writeUInt32BE(3, 4);
  const fixtures = [
    ["magic", Buffer.from("NOPE"), /magic/], ["truncated", gguf().subarray(0, -3), /Truncated/],
    ["short", Buffer.from("GGUF"), /Truncated/], ["unknown", gguf([], { version: 99 }), /version/],
    ["endian", bigEndian, /Big-endian/],
    ["type", Buffer.concat([gguf([]).subarray(0, 16), u64(1), u64(1), Buffer.from("x"), u32(99)]), /type/],
    ["huge-array", gguf([["a", 9, { type: 4, values: [] }]]), null],
  ];
  fixtures.at(-1)[1].writeBigUInt64LE(3_000_000n, fixtures.at(-1)[1].length - 8); fixtures.at(-1)[2] = /array/;
  for (const [name, bytes, reason] of fixtures) {
    const path = `${dir}/${name}.gguf`; await writeFile(path, bytes);
    const result = await readGgufMetadata(path); assert.equal(result.metadata, null); assert.match(result.reason, reason);
  }
  const path = `${dir}/valid.gguf`; await writeFile(path, gguf());
  assert.match((await readGgufMetadata(path, { maxBytesRead: 32 })).reason, /read limit/);
  assert.match((await readGgufMetadata(path, { maxMetadataBytes: 32 })).reason, /traversal limit/);
  const fallback = { quantization: "Q8_0", parameters: "70B" };
  assert.equal(applyGgufMetadata(fallback, { metadata: null, reason: "invalid" }).quantization, "Q8_0");
});
