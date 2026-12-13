import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createStore } from "../agent/store.mjs";
import { createModelDownloads } from "../agent/model-downloads.mjs";
import { gguf, modelGguf } from "./gguf-fixture.mjs";

const data = modelGguf();
const etag = '"strong"';
const headers = { etag, "content-length": String(data.length) };
const partial = () =>
  new Response(data.subarray(5), {
    status: 206,
    headers: { etag, "content-range": `bytes 5-${data.length - 1}/${data.length}`, "content-length": String(data.length - 5) },
  });
async function setup(t, fetchFile, retryDelayMs = 1) {
  const root = await mkdtemp(join(tmpdir(), "orbit-retry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = createStore(join(root, "state.json"));
  const downloads = createModelDownloads({ store, requireRoot: async () => root, fetchFile, retryDelayMs });
  const body = { root, filename: "model.gguf", url: "https://huggingface.co/example/model.gguf" };
  const until = async (predicate) => {
    for (let i = 0; i < 400; i++) {
      const job = (await store.load()).downloadJobs?.[0];
      if (job && predicate(job)) return job;
      await wait(5);
    }
    throw new Error("Timed out waiting for download");
  };
  return { store, root, downloads, body, until };
}
test("a truncated response automatically resumes from the actual byte count", async (t) => {
  const requests = [];
  const h = await setup(t, (_url, params) => {
    requests.push(params);
    return requests.length === 1 ? new Response(data.subarray(0, 5), { headers }) : partial();
  });
  await h.downloads.add(h.body);
  const job = await h.until((j) => j.status === "completed");
  assert.equal(job.resumed, true);
  assert.equal(job.retries, 1);
  assert.deepEqual(requests, [{}, { Range: "bytes=5-", "If-Range": etag }]);
  assert.deepEqual(await readFile(join(h.root, h.body.filename)), data);
});
test("startup automatically resumes a persisted active job with a strong validator", async (t) => {
  let seen;
  const h = await setup(t, (_url, params) => {
    seen = params;
    return partial();
  });
  const id = "recovery-1";
  await writeFile(join(h.root, `.orbit-download-${id}.part`), data.subarray(0, 5));
  await h.store.update((state) => {
    state.downloadJobs = [{ ...h.body, id, status: "downloading", etag, totalBytes: data.length }];
  });
  await h.downloads.recover();
  const job = await h.until((j) => j.status === "completed");
  assert.equal(job.resumed, true);
  assert.deepEqual(seen, { Range: "bytes=5-", "If-Range": etag });
});
test("a mismatched range is discarded and retried once without the stale prefix", async (t) => {
  const requests = [];
  const h = await setup(t, (_url, params) => {
    requests.push(params);
    if (requests.length === 1) {
      const stale = partial();
      stale.headers.set("etag", '"other"');
      return stale;
    }
    return new Response(data, { headers });
  });
  const id = "stale-prefix";
  await writeFile(join(h.root, `.orbit-download-${id}.part`), "stale");
  await h.store.update((state) => {
    state.downloadJobs = [{ ...h.body, id, status: "downloading", etag, totalBytes: data.length }];
  });
  await h.downloads.recover();
  const job = await h.until((j) => j.status === "completed");
  assert.equal(job.resumed, false);
  assert.deepEqual(requests, [{ Range: "bytes=5-", "If-Range": etag }, {}]);
  assert.deepEqual(await readFile(join(h.root, h.body.filename)), data);
});
test("an unsolicited partial response cannot be published", async (t) => {
  const h = await setup(t, () => partial());
  await h.downloads.add(h.body);
  const job = await h.until((j) => j.status === "failed");
  assert.match(job.error, /unsafe partial/);
  await assert.rejects(readFile(join(h.root, h.body.filename)), { code: "ENOENT" });
});
test("an empty resume response keeps the original prefix intact for a retry", async (t) => {
  const h = await setup(t, () => new Response(null, { status: 204 }));
  const id = "empty-response";
  const path = join(h.root, `.orbit-download-${id}.part`);
  await writeFile(path, data.subarray(0, 5));
  await h.store.update((state) => {
    state.downloadJobs = [{ ...h.body, id, status: "downloading", etag, totalBytes: data.length }];
  });
  await h.downloads.recover();
  const job = await h.until((j) => j.status === "failed");
  assert.match(job.error, /did not return a model/);
  assert.deepEqual(await readFile(path), data.subarray(0, 5));
});
test("incomplete weights and vocabularies are not marked as completed models", async (t) => {
  for (const [payload, reason] of [[data.subarray(0, -1), /Truncated GGUF weights/], [gguf(), /no model weights/]]) {
    const h = await setup(t, () => new Response(payload));
    await h.downloads.add(h.body);
    const job = await h.until((j) => j.status === "failed");
    assert.match(job.error, reason);
    await assert.rejects(readFile(join(h.root, h.body.filename)), { code: "ENOENT" });
  }
});
test("transient failures use a bounded retry count, permanent failures stop immediately", async (t) => {
  for (const [status, expected] of [
    [503, 4],
    [404, 1],
  ]) {
    let calls = 0;
    const h = await setup(t, () => {
      calls++;
      return new Response(null, { status });
    });
    await h.downloads.add(h.body);
    const job = await h.until((j) => j.status === "failed");
    assert.equal(calls, expected);
    assert.match(job.error, new RegExp(String(status)));
  }
});
test("cancel interrupts retry backoff and explicit cleanup keeps a model installed separately", async (t) => {
  const h = await setup(t, () => new Response(data.subarray(0, 5), { headers }), 10000);
  const { id } = await h.downloads.add(h.body);
  await h.until((j) => j.retryAt);
  await assert.rejects(h.downloads.discard(id), { status: 409 });
  await h.downloads.cancel(id);
  await h.until((j) => j.status === "cancelled");
  assert.ok((await readdir(h.root)).some((name) => name.endsWith(".part")));
  const model = join(h.root, h.body.filename);
  await writeFile(model, "separate GGUF");
  await h.downloads.discard(id);
  assert.equal((await h.store.load()).downloadJobs.length, 0);
  assert.ok(!(await readdir(h.root)).some((name) => name.endsWith(".part")));
  assert.equal(await readFile(model, "utf8"), "separate GGUF");
});
test("progress reports byte rate and ETA while receiving a file", async (t) => {
  let finish;
  const stream = new ReadableStream({
    start(controller) {
      setTimeout(() => controller.enqueue(data.subarray(0, 5)), 1100);
      finish = () => {
        controller.enqueue(data.subarray(5));
        controller.close();
      };
    },
  });
  const h = await setup(t, () => new Response(stream, { headers }));
  await h.downloads.add(h.body);
  const job = await h.until((j) => j.bytesPerSecond);
  assert.ok(job.etaSeconds > 0);
  finish();
  await h.until((j) => j.status === "completed");
});
test("restart during verification rechecks the supplied digest without another transfer", async (t) => {
  const h = await setup(t, () => assert.fail("Unexpected transfer"));
  const id = "recovery-verify";
  const { createHash } = await import("node:crypto");
  const expectedSha256 = createHash("sha256").update(data).digest("hex");
  await writeFile(join(h.root, `.orbit-download-${id}.part`), data);
  await h.store.update((state) => {
    state.downloadJobs = [{ ...h.body, id, status: "verifying", bytes: data.length, totalBytes: data.length, expectedSha256 }];
  });
  await h.downloads.recover();
  const job = await h.until((j) => j.status === "completed");
  assert.ok(job.checksumVerified);
  assert.deepEqual(await readFile(join(h.root, h.body.filename)), data);
});
test("resuming a cancelled checksum check verifies locally without re-downloading", async (t) => {
  const h = await setup(t, () => assert.fail("Unexpected transfer"));
  const id = "cancelled-verify";
  const { createHash } = await import("node:crypto");
  const expectedSha256 = createHash("sha256").update(data).digest("hex");
  await writeFile(join(h.root, `.orbit-download-${id}.part`), data);
  await h.store.update((state) => {
    state.downloadJobs = [{ ...h.body, id, status: "cancelled", verifyPending: true, bytes: data.length, totalBytes: data.length, expectedSha256 }];
  });
  await h.downloads.resume(id);
  const job = await h.until((j) => ["completed", "failed"].includes(j.status));
  assert.equal(job.status, "completed", job.error);
  assert.ok(job.checksumVerified);
  assert.deepEqual(await readFile(join(h.root, h.body.filename)), data);
});
