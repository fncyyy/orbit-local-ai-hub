import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { browseModelFolders, localRequest, validateModelDirectories } from "../agent/model-folders.mjs";
import { scanModelFolders, validateModelSelection } from "../agent/model-library.mjs";
import { importModel } from "../agent/model-import.mjs";
import { gguf, modelGguf, llamaEntries } from "./gguf-fixture.mjs";

async function setup(t) {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "orbit-library-")));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const root = join(parent, "models");
  await mkdir(root);
  return { parent, root, configured: [root] };
}

test("remote browsing is limited to configured locations and omits private files and links", async (t) => {
  const context = await setup(t);
  const { parent, root } = context;
  await mkdir(join(root, ".hidden"));
  await symlink(parent, join(root, "escape"));
  await writeFile(join(root, "paper.txt"), "text");
  await writeFile(join(root, "model.gguf"), modelGguf());
  const child = await browseModelFolders({ ...context, path: root, create: "Local Models" });
  assert.equal(child.parent, root);
  assert.equal(child.writable, true);
  assert.ok(child.freeBytes > 0);
  const folder = await browseModelFolders(context);
  assert.deepEqual(folder.directories, ["Local Models"]);
  assert.equal(folder.models, 1);
  assert.equal(folder.parent, null);
  assert.deepEqual(await validateModelDirectories([child.path, child.path], context), [child.path]);
  await assert.rejects(browseModelFolders({ ...context, path: join(root, "escape") }), { status: 403 });
  await assert.rejects(browseModelFolders({ ...context, path: root, create: "../elsewhere" }), { status: 400 });
  await assert.rejects(validateModelDirectories([parent], context), { status: 403 });
  await assert.rejects(validateModelDirectories([join(root, "paper.txt")], context), { status: 400 });
  await assert.rejects(validateModelDirectories([join(root, "missing")], context), { status: 400 });
  const old = join(root, "offline");
  assert.deepEqual(await validateModelDirectories([old], { configured: [old] }), [old]);
});
test("local browser detection distinguishes loopback from proxied traffic", () => {
  const request = { socket: { remoteAddress: "127.0.0.1" }, headers: { host: "localhost:5191", "tailscale-user-login": "orbit-local-dev" } };
  assert.ok(localRequest(request));
  assert.equal(localRequest({ ...request, headers: { ...request.headers, "x-forwarded-for": "192.168.10.5" } }), false);
  assert.equal(localRequest({ ...request, headers: { host: "device.example" } }), false);
});
test("streamed imports preserve originals, clean up rejected files and reject invalid destinations", async (t) => {
  const context = await setup(t);
  const { root } = context;
  const bytes = modelGguf();
  const upload = (data, extra = {}, headers = {}) => {
    const stream = Readable.from([data.subarray(0, 40), data.subarray(40)]);
    stream.headers = { "content-type": "application/octet-stream", "content-length": String(data.length), ...headers };
    return importModel(stream, { ...context, filename: "My model.gguf", ...extra });
  };
  const saved = await upload(bytes);
  assert.equal(saved.sizeBytes, bytes.length);
  await assert.rejects(upload(modelGguf([])), { status: 409 });
  await assert.rejects(upload(bytes, { filename: "../bad.gguf" }), { status: 400 });
  await assert.rejects(upload(bytes, { root: context.parent }), { status: 400 });
  await assert.rejects(upload(bytes, {}, { "content-type": "text/plain" }), { status: 415 });
  await assert.rejects(upload(bytes, { filename: "aborted.gguf" }, { "content-length": String(bytes.length + 1) }), { status: 400 });
  await assert.rejects(upload(bytes.subarray(0, -1), { filename: "truncated.gguf" }), /Truncated GGUF weights/);
  await assert.rejects(upload(Buffer.alloc(100), { filename: "empty.gguf" }), { status: 400 });
  await assert.rejects(upload(gguf(), { filename: "vocabulary.gguf" }), /no model weights/);
  assert.deepEqual(await readFile(saved.path), bytes);
  assert.deepEqual(await readdir(root), ["My model.gguf"]);
});
test("imports reject duplicate names before consuming the upload and retain valid metadata-only first shards", async (t) => {
  const context = await setup(t);
  const bytes = gguf([...llamaEntries(), ["split.count", 2, 2]]);
  const filename = "Model-00001-of-00002.gguf";
  const headers = { "content-type": "application/octet-stream", "content-length": String(bytes.length) };
  const stream = Readable.from([bytes]);
  stream.headers = headers;
  await importModel(stream, { ...context, filename });
  const duplicate = { headers, [Symbol.asyncIterator]() { assert.fail("Should not consume duplicate upload"); } };
  await assert.rejects(importModel(duplicate, { ...context, filename }), { status: 409 });
  assert.deepEqual(await readFile(join(context.root, filename)), bytes);
});
test("complete split sets launch from part one only and report missing or substituted parts", async (t) => {
  const { root } = await setup(t);
  const data = modelGguf([...llamaEntries(), ["split.count", 2, 2]]);
  const first = join(root, "example-00001-of-00002.gguf");
  const second = join(root, "example-00002-of-00002.gguf");
  await writeFile(first, data);
  await writeFile(second, data);
  const projector = join(root, "mmproj-example.gguf");
  await writeFile(projector, modelGguf());
  const { models, issues } = await scanModelFolders([root, root]);
  assert.equal(models.length, 2);
  assert.equal(issues.length, 0);
  const model = models.find((item) => item.path === first);
  assert.ok(model.launchable);
  assert.equal(model.sizeBytes, data.length * 2);
  assert.deepEqual(model.shards, [first, second]);
  assert.deepEqual(model.projectors, [projector]);
  assert.equal(models.find((item) => item.path === projector).launchable, false);
  await validateModelSelection(first);
  await assert.rejects(validateModelSelection(second), /first part/);
  await assert.rejects(validateModelSelection(projector), /projector/);
  await validateModelSelection(projector, "--mmproj");
  await unlink(second);
  const partial = await scanModelFolders([root]);
  assert.equal(partial.models.find((item) => item.path === first).launchable, false);
  assert.match(partial.issues[0].reason, /Incomplete split/);
  await assert.rejects(validateModelSelection(first), { status: 400 });
  await symlink(first, second);
  await assert.rejects(validateModelSelection(first), /regular GGUF/);
});
test("missing roots, invalid headers and renamed split files remain visible for repair", async (t) => {
  const { root } = await setup(t);
  await writeFile(join(root, "corrupt.gguf"), "broken");
  await writeFile(join(root, "renamed.gguf"), modelGguf([...llamaEntries(), ["split.count", 2, 2]]));
  const result = await scanModelFolders([root, join(root, "missing")]);
  assert.equal(result.issues.length, 3);
  assert.equal(result.models.length, 2);
  for (const model of result.models) {
    assert.equal(model.launchable, false);
    await assert.rejects(validateModelSelection(model.path), { status: 400 });
  }
});
