import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createStore } from "../agent/store.mjs";
import { createModelDownloads, downloadUrl } from "../agent/model-downloads.mjs";
import { modelGguf } from "./gguf-fixture.mjs";

const bytes = modelGguf();
async function setup(fetchFile) {
  const root = await mkdtemp(join(tmpdir(), "orbit-download-test-"));
  const store = createStore(join(root, "state.json"));
  const downloads = createModelDownloads({ store, requireRoot: async () => root, checkSpace: async () => {}, fetchFile });
  const add = (extra = {}) => downloads.add({ url: "https://huggingface.co/model/resolve/main/model.gguf", root, filename: "model.gguf", ...extra });
  const done = async (id) => {
    for (let i = 0; i < 200; i++) {
      const job = (await store.load()).downloadJobs?.find((item) => item.id === id);
      if (job && ["completed", "failed", "cancelled"].includes(job.status)) return job;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("Download did not settle");
  };
  return { root, store, downloads, add, done };
}
const response = () => new Response(bytes, { headers: { "content-length": String(bytes.length), etag: '"stable"' } });
test("downloads verify checksum and publish without overwriting existing models", async () => {
  const h = await setup(response);
  const first = await h.add({ sha256: createHash("sha256").update(bytes).digest("hex") });
  assert.equal((await h.done(first.id)).checksumVerified, true);
  assert.deepEqual(await readFile(join(h.root, "model.gguf")), bytes);
  const second = await h.add();
  assert.match((await h.done(second.id)).error, /already exists/);
});
test("checksum mismatch and non-GGUF responses are not published", async () => {
  const h = await setup(response);
  const job = await h.add({ sha256: "0".repeat(64) });
  assert.match((await h.done(job.id)).error, /mismatch/);
  await assert.rejects(readFile(join(h.root, "model.gguf")), { code: "ENOENT" });
  const bad = await setup(() => new Response("not a model"));
  assert.match((await bad.done((await bad.add()).id)).error, /not a GGUF/);
});
test("interrupted download resumes with a matching strong ETag and valid byte range", async () => {
  let seen;
  const h = await setup((_url, headers) => { seen = headers; return new Response(bytes.subarray(8), { status: 206, headers: { etag: '"stable"', "content-range": `bytes 8-${bytes.length - 1}/${bytes.length}`, "content-length": String(bytes.length - 8) } }); });
  const id = "test-resume";
  await writeFile(join(h.root, `.orbit-download-${id}.part`), bytes.subarray(0, 8));
  await h.store.update((state) => { state.downloadJobs = [{ id, root: h.root, url: "https://huggingface.co/model/file", filename: "model.gguf", status: "interrupted", etag: '"stable"' }]; });
  await h.downloads.resume(id);
  const job = await h.done(id);
  assert.equal(job.status, "completed", job.error); assert.equal(job.resumed, true);
  assert.equal(seen.Range, "bytes=8-"); assert.deepEqual(await readFile(join(h.root, "model.gguf")), bytes);
});
test("URL validation rejects credentials, insecure transports, and unrelated/private destinations", () => {
  for (const url of ["http://huggingface.co/file", "https://127.0.0.1/file", "https://huggingface.co.evil.test/file", "https://user:pass@huggingface.co/file"]) assert.throws(() => downloadUrl(url));
  assert.equal(downloadUrl("https://cdn-lfs.hf.co/file"), "https://cdn-lfs.hf.co/file");
});
test("active transfers cancel and retain a retryable job", async () => {
  let fetching;
  const started = new Promise((resolve) => { fetching = resolve; });
  const h = await setup((_url, _headers, signal) => new Promise((_resolve, reject) => { fetching(); signal.addEventListener("abort", () => reject(signal.reason), { once: true }); }));
  const job = await h.add(); await started;
  await h.downloads.cancel(job.id);
  assert.equal((await h.done(job.id)).status, "cancelled");
});
test("retry restarts a complete but checksum-rejected partial instead of requesting an invalid range", async () => {
  const seen = [];
  const h = await setup((_url, headers) => { seen.push(headers); return response(); });
  const job = await h.add({ sha256: "0".repeat(64) });
  await h.done(job.id);
  await h.downloads.resume(job.id); await h.done(job.id);
  assert.equal(seen.length, 2); assert.equal(seen[1].Range, undefined);
});

test("resume cannot queue a second transfer to an already reserved destination", async () => {
  const h = await setup(response);
  await h.store.update((state) => { state.downloadJobs = [
    { id: "old", root: h.root, filename: "model.gguf", status: "cancelled" },
    { id: "new", root: h.root, filename: "model.gguf", status: "downloading" },
  ]; });
  await assert.rejects(h.downloads.resume("old"), /already queued/);
  assert.equal((await h.store.load()).downloadJobs[0].status, "cancelled");
});
