import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCudaFlash, flashMatrix } from "../agent/cuda-flash.mjs";
import { expandCuda, installEngine } from "../agent/managed-engine.mjs";

const formats = [1, 2, 3, 6, 7, 8, 30, 43];
const symbol = (head, k, v) =>
  `0000001234 W void ggml_cuda_flash_attn_ext_vec_case<${head}, (ggml_type)${k}, (ggml_type)${v}>(ggml_backend_cuda_context&, ggml_tensor*)`;

test("Flash Attention verification requires every ordered K/V pair at all vector head sizes", () => {
  const full = [64, 128, 256].flatMap((head) => formats.flatMap((k) => formats.map((v) => symbol(head, k, v))));
  assert.equal(flashMatrix(full.join("\n")), 64);
  assert.equal(
    flashMatrix(
      full
        .filter((line) => line !== symbol(128, 8, 3))
        .concat(symbol(128, 3, 8))
        .join("\n"),
    ),
    0,
  );
  assert.equal(flashMatrix(full.filter((line) => !line.includes("<256,")).join("\n")), 0);
  assert.equal(flashMatrix(formats.map((type) => symbol(64, type, type)).join("\n")), 0);
  assert.equal(flashMatrix("FA_QUANTS = all"), 0);
});

const commit = "123456789" + "0".repeat(31);
const signal = new AbortController().signal;
const engine = { backend: "CUDA", version: "b13171", commit: commit.slice(0, 9), flashPairs: 0 };
const defaults = { commit, signal, onProgress: () => {} };

test("updating to a cached release cannot silently drop full CUDA coverage", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "Orbit cached CUDA "));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const folder = `${process.platform}-${process.arch}-b13172-abc123`;
  const index = join(directory, "managed-engine.json");
  const state = { currentVersion: "b13171", builds: { b13171: { backend: "CUDA", flashPairs: 64 }, b13172: { folder, backend: "CPU" } } };
  await writeFile(index, JSON.stringify(state), { mode: 0o600 });
  await mkdir(join(directory, folder));
  await writeFile(join(directory, folder, "llama-server"), '#!/bin/sh\necho "build 13172"\n', { mode: 0o700 });
  await assert.rejects(installEngine({ directory, update: true, version: "b13172" }), /previous engine was kept/);
  assert.deepEqual(JSON.parse(await readFile(index, "utf8")), state);
});

test("only matching CUDA releases missing full coverage may start a compiler", async () => {
  let calls = 0;
  const options = {
    ...defaults,
    compile: async () => {
      calls++;
      return { reason: "tools" };
    },
  };
  for (const backend of ["Metal", "CPU", "Vulkan"]) {
    const other = { ...engine, backend };
    assert.equal(await expandCuda(other, options), other);
  }
  const complete = { ...engine, flashPairs: 64 };
  assert.equal(await expandCuda(complete, options), complete);
  for (const bad of [undefined, "main", "0".repeat(40), commit + "/x"]) {
    assert.equal((await expandCuda(engine, { ...options, commit: bad })).flashReason, "source");
  }
  assert.equal(calls, 0);
  assert.equal((await expandCuda(engine, options)).flashReason, "tools");
  assert.equal(calls, 1);
  await assert.rejects(buildCudaFlash({ ...defaults, version: "../b13171" }), /commit/);
});

test("cancel propagates and a build failure retains the standard binary", async () => {
  const controller = new AbortController();
  const fail = async () => {
    throw new Error("compiler failed");
  };
  const fallback = await expandCuda(engine, { ...defaults, compile: fail });
  assert.equal(fallback.flashReason, "build");
  assert.equal(fallback.flashPairs, 0);
  await assert.rejects(
    expandCuda(engine, {
      ...defaults,
      signal: controller.signal,
      compile: async () => {
        controller.abort();
        return { reason: "tools" };
      },
    }),
    { name: "AbortError" },
  );
});

test("a candidate losing GPU access cannot replace the original library", async (t) => {
  const staging = await mkdtemp(join(tmpdir(), "Orbit CUDA "));
  t.after(() => rm(staging, { recursive: true, force: true }));
  const workingDirectory = join(staging, "engine");
  await mkdir(workingDirectory);
  const old = join(workingDirectory, "libggml-cuda.so");
  await writeFile(old, "good");
  await writeFile(join(workingDirectory, "llama-server"), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "build 13171"; fi\n', { mode: 0o700 });
  const path = join(staging, "new.so");
  await writeFile(path, "bad");
  const result = await expandCuda({ ...engine, workingDirectory }, { ...defaults, staging, compile: async () => ({ path, pairs: 64 }) });
  assert.equal(result.flashReason, "validation");
  assert.equal(result.workingDirectory, workingDirectory);
  assert.equal(await readFile(old, "utf8"), "good");
});
