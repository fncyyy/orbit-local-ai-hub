import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createDiscovery } from "../agent/discovery.mjs";
import { scanModelFolders, validateModelSelection } from "../agent/model-library.mjs";
import { gguf, llamaEntries, modelGguf } from "./gguf-fixture.mjs";

const local = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost" } };
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "Orbit discovery ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return async (name, data = modelGguf()) => {
    const file = join(root, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
    return file;
  };
}

test("discovery finds language weights in home folders, exports, drives and configured roots without following links", async (t) => {
  const save = await fixture(t);
  const localModel = await save("home/custom weights/tiny.GGUF");
  const home = dirname(dirname(localModel));
  const drive = await save("mounts/External drive/Qwen/quant/model.gguf");
  const exports = await save("home/.unsloth/studio/exports/new/model.gguf");
  const configured = await save("other/library/existing.gguf");
  const privateFile = await save("home/.private/private.gguf");
  await save("home/Library/data/private.gguf");
  await save("home/llama.cpp/models/ggml-vocab-gemma-4.gguf", gguf());
  await save("home/Downloads/renamed-vocab.gguf", gguf(llamaEntries(), { version: 2 }));
  await save("home/Downloads/short.gguf", modelGguf().subarray(0, -4));
  await save("home/Downloads/fake.gguf", gguf(llamaEntries(), { tensorCount: 123 }));
  await save("home/Downloads/adapter.gguf", modelGguf([...llamaEntries(), ["general.type", 8, "adapter"]]));
  await save("home/Downloads/draft.gguf", modelGguf(llamaEntries(), ["token_embd.weight", "blk.64.attn_norm.weight"]));
  await save("home/Downloads/image.gguf", modelGguf([["general.architecture", 8, "lumina2"]], ["image.weight"]));
  await save("home/Downloads/projector.gguf", modelGguf([["general.architecture", 8, "clip"]]));
  await symlink(dirname(privateFile), join(home, "linked"));
  await symlink(privateFile, join(home, "Downloads/link.gguf"));
  let config = { services: [], modelDirectories: [dirname(configured)] };
  let launch;
  const discovery = createDiscovery({
    home,
    mounts: [join(dirname(home), "mounts")],
    getConfig: () => config,
    getOwnedPids: () => [],
    busy: () => false,
    persistConfig: async (value) => {
      config = value;
    },
    begin: async (value) => {
      launch = value;
      return { id: "started" };
    },
    run: async () => ({ stdout: "" }),
  });
  await assert.rejects(discovery.list({ ...local, headers: { host: "remote" } }), { status: 403 });
  const { models } = await discovery.list(local);
  assert.deepEqual(models.map((m) => m.modelPath).sort(), [localModel, drive, exports, configured].sort());
  assert.deepEqual(config.modelDirectories, [dirname(configured)]);
  const id = models.find((m) => m.modelPath === drive).id;
  assert.deepEqual(await discovery.connect(local, { mode: "manage", id }), { jobId: "started" });
  assert.deepEqual(launch, { action: "install", localModelPath: drive });
  assert.deepEqual(config.modelDirectories, [dirname(configured), dirname(drive)]);
  await writeFile(drive, gguf());
  await assert.rejects(discovery.connect(local, { mode: "manage", id }), { status: 409 });
});

test("vocabulary files disappear from libraries and cannot be launched even with a renamed file", async (t) => {
  const save = await fixture(t);
  const vocab = await save("models/chat.gguf", gguf());
  const real = await save("models/ggml-vocab-unusual-name.gguf");
  const result = await scanModelFolders([dirname(real)]);
  assert.deepEqual(
    result.models.map((m) => m.path),
    [real],
  );
  assert.deepEqual(result.issues, []);
  await assert.rejects(validateModelSelection(vocab), /no model weights/);
  await validateModelSelection(real);
});

test("a split language model may store token embeddings and the first block in different files", async (t) => {
  const save = await fixture(t);
  const entries = [...llamaEntries(), ["split.count", 2, 2]];
  const first = await save("split-00001-of-00002.gguf", modelGguf(entries, ["token_embd.weight"]));
  await save("split-00002-of-00002.gguf", modelGguf([["split.count", 2, 2]], ["blk.0.attn_norm.weight"]));
  await validateModelSelection(first);
  const result = await scanModelFolders([dirname(first)]);
  assert.equal(result.models.length, 1);
  assert.equal(result.models[0].launchable, true);
});
